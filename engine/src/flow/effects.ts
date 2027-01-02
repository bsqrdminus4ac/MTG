import { ask, done, fail, isTrue, type Failure, type FlowResult } from "../core/result";
import { assertNever, withEntry, type OfKind } from "../core/util";
import { type Binding, type Bindings } from "../model/bindings";
import { getCardName, snapshotObject } from "../model/characteristics";
import { chooseMany, manaChoice, objectChoice, yesNo, type Continuation, type ReplacementContinuation } from "../model/decisions";
import { isMoveEffect, isPrimitiveEffect, moveEffectDestinations, type Effect, type EffectContext, type PrimitiveEffectProposal } from "../model/effects";
import { evalAmount } from "../model/evaluation/amounts";
import { evalCondition } from "../model/evaluation/conditions";
import { evalObjectPredicate } from "../model/evaluation/evalPredicates";
import { resolveEffectTargets } from "../model/evaluation/references";
import type { GameEvent } from "../model/events";
import { type Frame, type GameState, type Target } from "../model/state";
import { executeInlineOperation, preparePrimitiveEffect } from "../rules/effects";
import { openDecision } from "../rules/pending";
import { updateEntersWith } from "../rules/replacement";
import { beginReplacement } from "./replacement";

export const resumeContinuation = (ctx: EffectContext, bindAs: string): Continuation => {
    switch (ctx.resumeAs) {
        case "mana":
            return { kind: "resolveManaEffect", bindAs };
        case "stack":
            return { kind: "resolveEffect", bindAs };
        case "replacement":
            return { kind: "resolveReplacementEffect", bindAs };
        default:
            assertNever(ctx.resumeAs);
    }
};

const replacementResume = (ctx: EffectContext): ReplacementContinuation => {
    switch (ctx.resumeAs) {
        case "mana":
            return { kind: "resolveManaAbility" };
        case "stack":
            return { kind: "resolveEffect" };
        case "replacement":
            return { kind: "replacementFollowUp" };
        default:
            return assertNever(ctx.resumeAs);
    }
};

export type StepBind = Readonly<{ bindAs: string; value: Binding }>;
export type StepExtras = Readonly<{ bind?: StepBind; enter?: readonly Frame[] }>;
export type StepResult = FlowResult<StepExtras>;

// advances frames until they're empty or an effect asks for a decision
export function runFrames(
    state: GameState,
    ctx: EffectContext,
    frames: readonly Frame[],
    bindings: Bindings,
):
    | { ok: true; waiting: false; state: GameState; events: readonly GameEvent[]; bindings?: Bindings }
    | { ok: true; waiting: true; state: GameState; events: readonly GameEvent[]; frames: readonly Frame[]; bindings?: Bindings }
    | Failure {
    const out: GameEvent[] = [];
    let currentState = state;
    for (;;) {
        const topFrame = frames[frames.length - 1];
        if (!topFrame) return { ok: true, waiting: false, state: currentState, events: out, bindings };
        const effect = topFrame.effects[topFrame.pc];
        if (!effect) {
            frames = frames.slice(0, -1);
            continue;
        }

        if (topFrame.operations && topFrame.operationIndex !== undefined) {
            // We are processing multiple operations for the current frame's effect before we pop it off the list
            if (topFrame.operationIndex >= topFrame.operations.length) {
                // We have finished the operations for this frame, advance to the next one
                bindings = finishOperations(currentState, effect, topFrame.operations, bindings);
                frames = [...frames.slice(0, -1), { ...topFrame, pc: topFrame.pc + 1, operations: undefined, operationIndex: undefined }];
                continue;
            }
            // We are processing potentially multiple movements as the result of a single move effect, batch them together
            if (isMoveEffect(effect) && topFrame.operationIndex === 0) {
                const events = topFrame.operations.flatMap((op) =>
                    op.kind !== "proposed" ? [] : [ctx.appliedReplacements ? { ...op.event, appliedReplacements: [...ctx.appliedReplacements] } : op.event],
                );
                const batch = beginReplacement(currentState, events, replacementResume(ctx), []);
                if (!batch.ok) return batch;
                currentState = batch.state;
                out.push(...batch.events);
                // Mark every operation as submitted, so resuming goes straight to finishOperations
                frames = [...frames.slice(0, -1), { ...topFrame, operationIndex: topFrame.operations.length }];
                if (batch.status === "waiting") return { ok: true, waiting: true, state: currentState, events: out, frames, bindings };
                continue;
            }

            const currentOp = topFrame.operations[topFrame.operationIndex];
            if (!currentOp) return fail("Invalid primitive operation to process");

            if (currentOp.kind === "inline") {
                const result = executeInlineOperation(currentState, ctx, currentOp.operation);
                if (!result.ok) return result;
                out.push(...result.events);
                currentState = result.state;
            } else {
                const event = ctx.appliedReplacements ? { ...currentOp.event, appliedReplacements: [...ctx.appliedReplacements] } : currentOp.event;
                const replacementResult = beginReplacement(currentState, [event], replacementResume(ctx), []);
                if (!replacementResult.ok) return replacementResult;
                currentState = replacementResult.state;
                out.push(...replacementResult.events);
                if (replacementResult.status === "waiting") {
                    frames = [...frames.slice(0, -1), { ...topFrame, operationIndex: topFrame.operationIndex + 1 }];
                    return { ok: true, waiting: true, state: currentState, events: out, frames, bindings };
                }
            }
            frames = [...frames.slice(0, -1), { ...topFrame, operationIndex: topFrame.operationIndex + 1 }];
            continue;
        }

        const result = executeEffect(currentState, { ...ctx, bindings }, effect);
        if (!result.ok) return result;

        if (result.kind === "step") {
            const step = result.result;

            if (!step.ok) return step;
            out.push(...step.events);
            if (step.status === "waiting") return { ok: true, waiting: true, state: step.state, events: out, bindings, frames }; // paused for a decision

            bindings = step.bind ? withEntry(bindings, step.bind.bindAs, step.bind.value) : bindings;
            const advanced = [...frames.slice(0, -1), { ...topFrame, pc: topFrame.pc + 1 }];
            frames = step.enter ? [...advanced, ...[...step.enter].reverse()] : advanced; // If effect resulted in new nested effects to resolve, add those at the end and reverse them since ones at the end should resolve first
            currentState = step.state;
        } else {
            const operatingFrame: Frame = { ...topFrame, operations: result.operations, operationIndex: 0 };
            frames = [...frames.slice(0, -1), operatingFrame];
        }
    }
}

function finishOperations(state: GameState, effect: Effect, operations: readonly PrimitiveEffectProposal[], bindings: Bindings): Bindings {
    if (!isMoveEffect(effect) || !effect.bindAs) return bindings;

    const moved: Target[] = operations.flatMap((op) => {
        if (op.kind !== "proposed" || op.event.kind !== "zoneChange") return [];
        const newId = state.moveResults?.get(op.event.object);
        // Leave out moves that were prevented or redirected to another zone
        if (!newId || state.objects[newId]?.zone !== moveEffectDestinations[effect.kind]) return [];
        return [{ kind: "object", id: newId }];
    });
    const previous = bindings[effect.bindAs];
    return withEntry(bindings, effect.bindAs, Array.isArray(previous) ? [...previous, ...moved] : moved);
}

//#region Effect Execution

export function executeEffect(
    state: GameState,
    ctx: EffectContext,
    effect: Effect,
): { ok: true; kind: "operations"; operations: readonly PrimitiveEffectProposal[] } | { ok: true; kind: "step"; result: StepResult } | Failure {
    if (isPrimitiveEffect(effect)) {
        const proposed = preparePrimitiveEffect(state, ctx, effect);
        if (!proposed.ok) return proposed;
        return { ok: true, kind: "operations", operations: proposed.value };
    }

    switch (effect.kind) {
        case "choose": {
            return { ok: true, kind: "step", result: executeChoiceEffect(state, ctx, effect) };
        }
        case "askYesNo":
            return { ok: true, kind: "step", result: executeYesNoEffect(state, ctx, effect) };
        case "if":
            return { ok: true, kind: "step", result: executeIfEffect(state, ctx, effect) };
        case "forEach":
            return { ok: true, kind: "step", result: executeForEachEffect(state, ctx, effect) };
        case "setBinding":
            return { ok: true, kind: "step", result: done(state, [], { bind: effect }) };
        case "enterWith":
            return { ok: true, kind: "step", result: executeEnterWithEffect(state, ctx, effect) };
        default:
            return assertNever(effect);
    }
}

function executeChoiceEffect(state: GameState, ctx: EffectContext, effect: Extract<Effect, { kind: "choose" }>): StepResult {
    const chooserResult = resolveEffectTargets(state, ctx, effect.chooser);
    if (!chooserResult.ok) return fail(chooserResult.error);
    if (chooserResult.value.length !== 1 || chooserResult.value[0]?.kind !== "player") return fail("Chooser of effects must be a single player");
    const chooser = chooserResult.value[0].id;
    const minAmount = evalAmount(state, ctx, effect.min, true);
    if (!minAmount.ok) return minAmount;
    const maxAmount = evalAmount(state, ctx, effect.max, true);
    if (!maxAmount.ok) return maxAmount;
    if (effect.from.kind === "hand") {
        // Only option for now
        const whoseHandResult = resolveEffectTargets(state, ctx, effect.from.of);
        if (!whoseHandResult.ok) return fail(whoseHandResult.error);
        if (whoseHandResult.value.length !== 1 || whoseHandResult.value[0]?.kind !== "player") return fail("Target of a single hand effect must be a single player");
        const whoseHand = whoseHandResult.value[0].id;

        const options = state.players[whoseHand]?.hand.map((objId) => objectChoice(objId, getCardName(state, objId)));
        if (!options || options.length === 0) return done(state, [], { bind: { bindAs: effect.bindAs, value: [] } }); // Skip decision and bind empty Choice array if no options available

        return ask(
            openDecision(state, (id) =>
                chooseMany({
                    id,
                    options,
                    player: chooser,
                    min: Math.min(options.length, minAmount.value), // Later, if min >= options.length, just add all options to binding without asking
                    max: Math.min(options.length, maxAmount.value),
                    prompt: effect.prompt,
                    then: resumeContinuation(ctx, effect.bindAs),
                }),
            ),
        );
    } else if (effect.from.kind === "manaType") {
        const options = effect.from.allowed.map((manaType) => manaChoice(manaType, `Add {${manaType}}`));
        if (options.length === 0) return done(state, [], { bind: { bindAs: effect.bindAs, value: [] } }); // Skip decision and bind empty Choice array if no options available

        return ask(
            openDecision(state, (id) =>
                chooseMany({
                    id,
                    options,
                    player: chooser,
                    min: Math.min(options.length, minAmount.value),
                    max: Math.min(options.length, maxAmount.value),
                    prompt: effect.prompt,
                    then: resumeContinuation(ctx, effect.bindAs),
                }),
            ),
        );
    } else if (effect.from.kind === "permanents") {
        const filter = effect.from.filter;
        const options = state.battlefield
            .filter((objId) => {
                if (!filter) return true;
                const snapshot = snapshotObject(state, objId);
                return snapshot && isTrue(evalObjectPredicate(state, ctx, snapshot, filter));
            })
            .map((id) => objectChoice(id, getCardName(state, id)));
        return ask(
            openDecision(state, (id) =>
                chooseMany({
                    id,
                    options,
                    player: chooser,
                    min: Math.min(options.length, minAmount.value),
                    max: Math.min(options.length, maxAmount.value),
                    prompt: effect.prompt,
                    then: resumeContinuation(ctx, effect.bindAs),
                }),
            ),
        );
    }
    return assertNever(effect.from);
}

function executeYesNoEffect(state: GameState, ctx: EffectContext, effect: Extract<Effect, { kind: "askYesNo" }>): StepResult {
    const chooserResult = resolveEffectTargets(state, ctx, effect.who);
    if (!chooserResult.ok) return fail(chooserResult.error);
    if (chooserResult.value.length > 1) return fail("Chooser of effects must be a single player");
    if (chooserResult.value.length === 0 || chooserResult.value[0]?.kind !== "player") return done(state, [], { bind: { bindAs: effect.bindAs, value: false } }); // If chooser has become illegal, just bind false rather than failing loudly
    const chooser = chooserResult.value[0].id;

    return ask(
        openDecision(state, (id) =>
            yesNo({
                id,
                player: chooser,
                prompt: effect.prompt,
                then: resumeContinuation(ctx, effect.bindAs),
            }),
        ),
    );
}

function executeIfEffect(state: GameState, ctx: EffectContext, effect: Extract<Effect, { kind: "if" }>): StepResult {
    const result = evalCondition(state, ctx, effect.condition);
    if (!result.ok) return result;
    if (result.value) return done(state, [], { enter: [{ effects: effect.then, pc: 0 }] });
    else return effect.else ? done(state, [], { enter: [{ effects: effect.else, pc: 0 }] }) : done(state, []);
}

function executeForEachEffect(state: GameState, ctx: EffectContext, effect: Extract<Effect, { kind: "forEach" }>): StepResult {
    const over = resolveEffectTargets(state, ctx, effect.over);
    if (!over.ok) return over;

    const frames: Frame[] = over.value.map((item) => ({
        effects: [{ kind: "setBinding", bindAs: effect.as, value: [item] }, ...effect.body],
        pc: 0,
    }));
    return done(state, [], { enter: frames });
}

function executeEnterWithEffect(state: GameState, ctx: EffectContext, effect: OfKind<Effect, "enterWith">): StepResult {
    const replacement = state.replacement;
    const entering = replacement?.entering;
    if (!replacement || !entering) return fail("enterWith can only be used while an object is entering the battlefield");

    // Use the frame's bindings, so amounts chosen during asEnters resolve
    const updated = updateEntersWith(state, { ...entering.event, bindings: ctx.bindings }, effect.changes, ctx);
    if (!updated.ok) return updated;

    return done({ ...state, replacement: { ...replacement, entering: { ...entering, event: updated.value } } }, []);
}

//#endregion
