import { applySequentially, badResult, fail, goodResult, ok, type ApplyResult, type Result } from "../core/result";
import { assertNever } from "../core/util";
import { getCardName } from "../model/characteristics";
import type { ObjectMatch, PlayerMatch } from "../model/continuous";
import type { EffectContext, EffectTarget, PlayerRef, PrimitiveEffect, PrimitiveEffectOperation } from "../model/effects";
import type { ProposedEvent } from "../model/events";
import type { ObjectId, PlayerId } from "../model/ids";
import type { ManaType } from "../model/mana";
import { getRemainingPlayersInTurnOrder, type GameState, type Target } from "../model/state";
import { getChoiceBinding, getObjectIdsFromBinding } from "./bindings";
import { resolveAmount } from "./conditions";
import { addContinuousEffect } from "./continuousEffects";
import { addManaEffect, damageObject, damagePlayer, gainLife, loseLife } from "./primitives";
import { changeZone } from "./zoneChange";

export type PrimitiveEffectProposal = { kind: "inline"; operation: PrimitiveEffectOperation } | { kind: "proposed"; event: ProposedEvent };

export function preparePrimitiveEffect(state: GameState, ctx: EffectContext, effect: PrimitiveEffect): Result<PrimitiveEffectProposal[]> {
    switch (effect.kind) {
        case "damage": {
            const a = resolveAmount(state, ctx, effect.amount);
            if (!a.ok) return a;
            return withTargets(state, ctx, effect.to, (targets) => {
                const proposed: PrimitiveEffectProposal[] = [];
                for (const target of targets) {
                    if (target.kind === "player") proposed.push({ kind: "inline", operation: { kind: "damagePlayer", amount: a.value, to: target.id } });
                    else if (target.kind === "object") proposed.push({ kind: "inline", operation: { kind: "damageObject", amount: a.value, to: target.id } });
                    else return fail("Damage cannot be dealt to spells/abilities on the stack");
                }
                return goodResult(proposed);
            });
        }
        case "draw": {
            const a = resolveAmount(state, ctx, effect.count);
            if (!a.ok) return a;
            return withTargets(state, ctx, effect.who, (targets) => {
                const proposed: PrimitiveEffectProposal[] = [];
                for (const target of targets) {
                    if (target.kind !== "player") return fail("Only players can draw cards");
                    for (let i = 0; i < a.value; i++) proposed.push({ kind: "proposed", event: { kind: "draw", player: target.id } });
                }
                return goodResult(proposed);
            });
        }
        case "gainLife": {
            const a = resolveAmount(state, ctx, effect.amount);
            if (!a.ok) return a;
            return withTargets(state, ctx, effect.who, (targets) => {
                const proposed: PrimitiveEffectProposal[] = [];
                for (const target of targets) {
                    if (target.kind !== "player") return fail("Only players can gain life");
                    proposed.push({ kind: "inline", operation: { kind: "gainLife", who: target.id, amount: a.value } });
                }
                return goodResult(proposed);
            });
        }
        case "loseLife": {
            const a = resolveAmount(state, ctx, effect.amount);
            if (!a.ok) return a;
            return withTargets(state, ctx, effect.who, (targets) => {
                const proposed: PrimitiveEffectProposal[] = [];
                for (const target of targets) {
                    if (target.kind !== "player") return fail("Only players can lose life");
                    proposed.push({ kind: "inline", operation: { kind: "loseLife", who: target.id, amount: a.value } });
                }
                return goodResult(proposed);
            });
        }
        case "destroy": {
            return withTargets(state, ctx, effect.target, (targets) => {
                const proposed: PrimitiveEffectProposal[] = [];
                for (const target of targets) {
                    if (target.kind === "object")
                        proposed.push({
                            kind: "proposed",
                            event: { kind: "zoneChange", object: target.id, from: "battlefield", to: "graveyard", cause: { kind: "destroy", source: ctx.sourceDescription } },
                        });
                    else return fail("Destroying non-permanents has not been implemented yet");
                }
                return goodResult(proposed);
            });
        }
        case "addMana": {
            const a = resolveAmount(state, ctx, effect.amount);
            if (!a.ok) return a;

            let manaTypes: ManaType[] = [];
            if (effect.mana.kind === "bound") {
                const b = getChoiceBinding(ctx.bindings, effect.mana.name);
                if (!b.ok) return b;
                manaTypes = b.value.flatMap((c) => (c.kind === "mana" ? [c.mana] : []));
            } else {
                manaTypes = [effect.mana.type];
            }
            const proposal: PrimitiveEffectProposal = { kind: "inline", operation: { kind: "addMana", mana: manaTypes.map((manaType) => ({ type: manaType, amount: a.value })) } };
            return goodResult([proposal]);
        }
        case "discard": {
            const cards = getObjectIdsFromBinding(ctx.bindings, effect.cards.name);
            if (!cards.ok) return cards;
            return goodResult(
                cards.value.map((card) => ({
                    kind: "proposed",
                    event: {
                        kind: "zoneChange",
                        object: card,
                        from: "hand",
                        to: "graveyard",
                        cause: { kind: "discard", source: `${ctx.controller}'s ${ctx.sourceSnapshot ? ctx.sourceSnapshot.chars.name : getCardName(state, ctx.source)}` },
                    },
                })),
            );
        }
        case "applyContinuousEffect": {
            return goodResult([{ kind: "inline", operation: { kind: "applyContinuousEffect", template: effect.template } }]);
        }
        default:
            return assertNever(effect);
    }
}

export function executeInlineOperation(state: GameState, ctx: EffectContext, operation: PrimitiveEffectOperation): ApplyResult {
    switch (operation.kind) {
        case "changeZone":
            const moveResult = changeZone(state, operation.event);
            if (!moveResult) return ok(state, []); // Potentially want to fail loudly if certain movements fail due to card no longer existing
            return ok(moveResult.state, moveResult.events);
        case "damageObject":
            return damageObject(state, operation.to, ctx.sourceSnapshot, operation.amount, false);
        case "damagePlayer":
            return damagePlayer(state, operation.to, ctx.sourceSnapshot, operation.amount, false);
        case "gainLife":
            return gainLife(state, operation.who, operation.amount);
        case "loseLife":
            return loseLife(state, operation.who, operation.amount);
        case "addMana":
            return applySequentially(
                state,
                operation.mana.map((mana) => (currentState) => addManaEffect(currentState, ctx.controller, mana.type, mana.amount)),
            );
        case "applyContinuousEffect":
            let affects: Readonly<{ kind: "objects"; ids: ObjectId[] }> | ObjectMatch | PlayerMatch;
            if (operation.template.affects.kind === "target") {
                const targets = resolveEffectTargets(state, ctx, operation.template.affects.target);
                if (!targets.ok) return targets;
                affects = { kind: "objects", ids: targets.value.flatMap((t) => (t.kind === "object" ? t.id : [])) };
            } else {
                affects = operation.template.affects;
            }
            return addContinuousEffect(state, ctx, { ...operation.template, affects });
        default:
            return assertNever(operation);
    }
}

export function executeFinalProposedEvent(state: GameState, ctx: EffectContext, event: ProposedEvent): ApplyResult {
    switch (event.kind) {
        case "draw":
            return fail("Draw events should always be replaced with zone change events");
        case "zoneChange":
            return executeInlineOperation(state, ctx, { kind: "changeZone", event });
        default:
            return assertNever(event);
    }
}

//#region Helpers

export function resolvePlayers(state: GameState, ctx: EffectContext, ref: PlayerRef): PlayerId[] {
    if (ref === "controller") return [ctx.controller];
    if (ref === "owner") {
        const owner = state.objects[ctx.source]?.owner;
        return owner ? [owner] : [];
    }
    if (ref === "eachOpponent") return getRemainingPlayersInTurnOrder(state).filter((p) => p !== ctx.controller) as PlayerId[];
    return getRemainingPlayersInTurnOrder(state) as PlayerId[];
}

export function resolveEffectTargets(state: GameState, ctx: EffectContext, t: EffectTarget): Result<Target[]> {
    switch (t.kind) {
        case "target": {
            const targets = ctx.targets[t.spec];
            const legality = ctx.legalTargets[t.spec];
            if (!targets || !legality) return goodResult([]);
            return goodResult(targets.filter((_, i) => legality[i])); // illegal target: the effect does nothing
        }
        case "allTargets":
            return goodResult(
                ctx.targets.flatMap((spec, i) => {
                    const legality = ctx.legalTargets[i];
                    if (!legality) return [];
                    return spec.filter((_, j) => legality[j]);
                }),
            );
        case "self":
            return goodResult([{ kind: "object", id: ctx.source }]);
        case "player":
            return goodResult(resolvePlayers(state, ctx, t.who).map((id) => ({ kind: "player", id })));
        case "bound":
            return targetsFromBinding(ctx, t.name);

        default:
            return assertNever(t);
    }
}

function targetsFromBinding(ctx: EffectContext, name: string): Result<Target[]> {
    const choices = getChoiceBinding(ctx.bindings, name);
    if (!choices.ok) return choices;
    const targets: Target[] = [];
    for (const choice of choices.value) {
        if (choice.kind === "object") targets.push({ kind: "object", id: choice.id });
        else if (choice.kind === "player") targets.push({ kind: "player", id: choice.id });
    }
    return goodResult(targets);
}

function withTargets(state: GameState, ctx: EffectContext, t: EffectTarget, run: (targets: readonly Target[]) => Result<PrimitiveEffectProposal[]>): Result<PrimitiveEffectProposal[]> {
    const targets = resolveEffectTargets(state, ctx, t);
    return targets.ok ? run(targets.value) : badResult(targets.error);
}

//#endregion
