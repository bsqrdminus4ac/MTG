import { applySequentially, ask, done, fail, type ApplyResult, type FlowResult } from "../core/result";
import { assertNever, withEntry } from "../core/util";
import { snapshotObject } from "../model/characteristics";
import { chooseOne, nullChoice, type Choice, type ReplacementContinuation, type ResolvedAnswer } from "../model/decisions";
import type { EffectContext } from "../model/effects";
import type { GameEvent, ProposedEvent } from "../model/events";
import { getRemainingPlayersInTurnOrder, type Binding, type GameState, type ReplacementInProgress } from "../model/state";
import { applyReplacementToEvent, processProposedEvent, type ReplacementStep } from "../rules/applyEvent";
import { proposeZoneChangeForDraw } from "../rules/draw";
import { executeFinalProposedEvent } from "../rules/effects";
import { openDecision } from "../rules/pending";
import { choosingPlayer } from "../rules/replacement";
import { continueCostPayment } from "./costs";
import { runFrames } from "./effects";
import { runManaAbilityResolution } from "./manaAbilities";
import { givePriorityToActivePlayer, grantPriority, resumeStabilization } from "./priority";
import { runResolution } from "./resolution";
import { advanceStep } from "./turn";

type ReplacementResult = FlowResult<{resume: ReplacementContinuation}>;

export function beginReplacement(state: GameState, events: readonly { event: ProposedEvent; ctx: EffectContext }[], resume: ReplacementContinuation, priorEvents: readonly GameEvent[] = []): ReplacementResult {
    let replacement: ReplacementInProgress = state.replacement ?? {
        pending: [],
        ready: [],
        followUps: [],
        currentChoices: [],
        bufferedEvents: [],
        resume,
    };
    replacement = { ...replacement, pending: [...replacement.pending, ...events], bufferedEvents: priorEvents };
    return continueReplacement({ ...state, replacement });
}

export function continueReplacement(state: GameState): ReplacementResult {
    let replacement = state.replacement;
    if (!replacement) return fail("Replacement is not currently in progress");
    if (replacement.pending.length === 0) {
        const result = applySequentially(
            state,
            replacement.ready.map((event) => (currentState) => executeFinalProposedEvent(currentState, event.ctx, event.event)),
        );
        if (!result.ok) return result;
        replacement = {...replacement, bufferedEvents: [...replacement.bufferedEvents, ...result.events]};
        if (replacement.followUps.length > 0) {
            // Run frames on each follow up
            return runReplacementFollowups(result.state, replacement);
        }
        const finalState = { ...result.state, replacement: null };
        return done(finalState, replacement.bufferedEvents, {resume: replacement.resume });
    }
    const [nextEvent, ...pending] = sortEvents(state, replacement.pending);
    if (!nextEvent) return fail("Invalid event to replace");
    const result = processProposedEvent(state, nextEvent.event);
    if (!result.ok) return result;
    let nextState: GameState = { ...state, replacement: { ...replacement, pending } };
    if (result.kind !== "needsChoice") return applyReplacementResult(nextState, nextState.replacement!, nextEvent.event, nextEvent.ctx, result);

    nextState = { ...nextState, replacement: { ...nextState.replacement!, currentChoices: result.options, currentChoiceEvent: nextEvent } };
    nextState = openDecision(nextState, (id) =>
        chooseOne({
            id,
            player: result.player,
            prompt: `Select the replacement effect to apply to this ${nextEvent.event.kind} event`,
            options: result.options.map((mod) => nullChoice(mod.key, `Replacement effect of ${mod.sourceName} (#${mod.source}): ${mod.modification.description}`)),
            then: { kind: "chooseReplacementEffect" },
        }),
    );
    return ask(nextState, []);
}

export function applyReplacementDecision(state: GameState, chosen: readonly Choice[]): ApplyResult {
    if (!state.replacement) return fail("Replacement is not currently in progress");
    if (!state.replacement.currentChoiceEvent || !state.replacement.currentChoices || state.replacement.currentChoices.length === 0) return fail("A replacement decision is not currently in progress");
    const selectedId = chosen[0]?.id;
    if (!selectedId) return fail("Invalid replacement effect chosen");
    const choice = state.replacement.currentChoices.find((mod) => mod.key === selectedId);
    if (!choice) return fail("Invalid replacement effect chosen");
    const currentEvent = state.replacement.currentChoiceEvent;
    let clearedReplacement = { ...state.replacement };
    delete clearedReplacement.currentChoices;
    delete clearedReplacement.currentChoiceEvent;
    let currentState = { ...state, replacement: clearedReplacement };
    const result = applyReplacementToEvent(currentState, currentEvent.event, choice);
    const replacementContinuationResult = applyReplacementResult(currentState, clearedReplacement, currentEvent.event, currentEvent.ctx, result);
    return finishReplacement(replacementContinuationResult);
}

export function handleReplacementResolutionDecision(state: GameState, bindAs: string, answer: ResolvedAnswer): ApplyResult {
        const replacement = state.replacement;
        const currentFollowup = state.replacement?.followUps[0];
        if (!replacement || !currentFollowup) return fail("No replacement effect is resolving");
        let binding: Binding;
        if (answer.kind === "choose") binding = answer.chosen.map((c) => c.value);
        else if (answer.kind === "yesNo") binding = answer.value;
        else return fail("Unsupported answer for a resolution decision");
        const topFrame = currentFollowup.frames[currentFollowup.frames.length - 1];
        if (!topFrame) return fail("No effect frame to bind decision to");
        const advanced = [...currentFollowup.frames.slice(0, -1), { ...topFrame, pc: topFrame.pc + 1 }];
        const newReplacement: ReplacementInProgress = {...replacement, followUps: [{...currentFollowup, frames: advanced, ctx: {...currentFollowup.ctx, bindings: withEntry(currentFollowup.ctx.bindings, bindAs, binding)}}, ...replacement.followUps.slice(1)]};
        const replacementContinuationResult = runReplacementFollowups({...state, replacement: newReplacement}, newReplacement);
       return finishReplacement(replacementContinuationResult);
}

function finishReplacement(result: ReplacementResult): ApplyResult {
    if (!result.ok || result.status === "waiting") return result;
    const resume = result.resume;
    if (!resume) return fail("Unable to determine place to resume after replacement");
    switch(resume.kind) {
        case "resolveEffect": 
            return runResolution(result.state, result.events);
        case "resolveManaAbility":
            return runManaAbilityResolution(result.state);
        case "spellResolved":
        case "spellFizzle":
            return givePriorityToActivePlayer(result.state, result.events);
        case "stateBasedActions":
            return resumeStabilization(result.state, result.events);
        case "playLand":
            return grantPriority(result.state, result.events, resume.player, 0);
        case "discardToHandSize":
            return advanceStep(result.state, result.events);
        case "payCosts":
            return continueCostPayment(result.state, result.events);
        default:
            return assertNever(resume);
    }
}

function applyReplacementResult(
    state: GameState,
    replacement: ReplacementInProgress,
    event: ProposedEvent,
    ctx: EffectContext,
    result: Exclude<ReplacementStep, { kind: "needsChoice" }>
): ReplacementResult {
    if (!result.ok) return result;
    switch (result.kind) {
        case "final": {
            if (result.event.kind === "draw") {
                // Draw events are actually just specific zone changes - after draw-specific replacements are processed, turn it into a pending zone change event and process replacements again
                const zoneChange = proposeZoneChangeForDraw(state, result.event);
                if (zoneChange.success) {
                    const nextState: GameState = { ...state, replacement: { ...replacement, pending: [...replacement.pending, { event: zoneChange.event, ctx }] } };
                    return continueReplacement(nextState);
                } else {
                    return continueReplacement(zoneChange.newState);
                }
            }
            const nextState: GameState = { ...state, replacement: { ...replacement, ready: [...replacement.ready, { event: result.event, ctx }] } };
            return continueReplacement(nextState);
        }
        case "replaced": {
            let updatedReplacement: ReplacementInProgress = { ...replacement, pending: [...replacement.pending, ...result.now.map((e) => ({ event: {...e, appliedReplacements: [...(e.appliedReplacements ?? []), result.replacement.key]}, ctx }))], bufferedEvents: [...replacement.bufferedEvents, result.systemEvent] };
            if (result.then.length > 0) {
                const sourceSnapshot = snapshotObject(state, result.replacement.source)!;
                const ctx: EffectContext = {
                    source: result.replacement.source,
                    controller: result.replacement.controller,
                    sourceDescription: `${sourceSnapshot.chars.name}'s replacement effect`,
                    sourceSnapshot,
                    targets: [],
                    legalTargets: [],
                    bindings: {},
                    resumeAs: "stack", // Shouldn't matter
                };
                updatedReplacement = {
                    ...updatedReplacement,
                    followUps: [...updatedReplacement.followUps, { frames: [{ effects: result.then, pc: 0 }], applied: [...(event.appliedReplacements ?? []), result.replacement.key], ctx }],
                };
            }
            const nextState: GameState = { ...state, replacement: updatedReplacement };
            return continueReplacement(nextState);
        }

        default:
            return assertNever(result);
    }
}

export function sortEvents(state: GameState, events: readonly { event: ProposedEvent; ctx: EffectContext }[]): { event: ProposedEvent; ctx: EffectContext }[] {
    const playerOrder = new Map(getRemainingPlayersInTurnOrder(state).map((player, index) => [player, index]));
    return [...events].sort((a, b) => {
        const aPlayer = choosingPlayer(state, a.event);
        const bPlayer = choosingPlayer(state, b.event);
        const aOrder = aPlayer ? (playerOrder.get(aPlayer) ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
        const bOrder = bPlayer ? (playerOrder.get(bPlayer) ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
        return aOrder - bOrder;
    });
}

export function runReplacementFollowups(state: GameState, replacement: ReplacementInProgress): ReplacementResult {
    let currentFollowup = replacement.followUps[0];
    if (!currentFollowup) return fail("Invalid follow-up to replacement");
    const runFollowupResult = runFrames(state, currentFollowup.ctx, currentFollowup.frames, currentFollowup.ctx.bindings);
    if (!runFollowupResult.ok) return runFollowupResult;
    if (runFollowupResult.waiting) {
        currentFollowup = { ...currentFollowup, frames: runFollowupResult.frames, ctx: { ...currentFollowup.ctx, bindings: runFollowupResult.bindings ?? currentFollowup.ctx.bindings } };
        let currentState: GameState = { ...runFollowupResult.state, replacement: { ...replacement, followUps: [currentFollowup, ...replacement.followUps.slice(1)], bufferedEvents: [...replacement.bufferedEvents, ...runFollowupResult.events] } };
        // const triggerState = detectTriggers(currentState, [...events, ...runFollowupResult.events]);
        // if (!triggerState.ok) return triggerState;
        return ask(currentState, []);
    } else {
        let currentState: GameState = { ...runFollowupResult.state, replacement: { ...replacement, followUps: replacement.followUps.slice(1), bufferedEvents: [...replacement.bufferedEvents, ...runFollowupResult.events] } };
        return continueReplacement(currentState);
    }
}
