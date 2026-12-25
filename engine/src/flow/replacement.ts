import { applySequentially, ask, done, fail, type ApplyResult } from "../core/result";
import { assertNever, pushValue, withEntry } from "../core/util";
import { snapshotObject } from "../model/characteristics";
import type { ReplacementData } from "../model/continuous";
import { chooseOne, nullChoice, yesNo, type Choice, type ReplacementContinuation, type ResolvedAnswer } from "../model/decisions";
import type { EffectContext } from "../model/effects";
import type { GameEvent, ProposedEvent, ZoneChangeCause } from "../model/events";
import { nextID, type ObjectId, type PlayerId, type ReplacementBatchId } from "../model/ids";
import type { ReplacementResult } from "../model/replacement";
import { getRemainingPlayersInTurnOrder, type Binding, type GameState, type ObjectSnapshot, type ReplacementInProgress } from "../model/state";
import type { Zone } from "../model/vocabulary";
import type { EnteringState } from "../model/zones";
import { executeFinalProposedEvent } from "../rules/effects";
import { openDecision } from "../rules/pending";
import { applyReplacementToEvent, choosingPlayer, processProposedEvent, type ReplacementStep } from "../rules/replacement";
import { proposeZoneChange, proposeZoneChangeForDraw } from "../rules/zoneChange";
import { finishCastCommit } from "./casting";
import { continueCostPayment } from "./costs";
import { runFrames } from "./effects";
import { runManaAbilityResolution } from "./manaAbilities";
import { givePriorityToActivePlayer, grantPriority, resumeStabilization } from "./priority";
import { runResolution } from "./resolution";
import { advanceStep } from "./turn";

export function performZoneChange(
    state: GameState,
    proposedMoves: {
        id: ObjectId;
        to: Zone;
        cause: ZoneChangeCause;
        snapshot?: ObjectSnapshot;
        enteringWith?: EnteringState;
    }[],
    resume: ReplacementContinuation,
    priorEvents?: readonly GameEvent[],
    failureMessage?: string,
): ReplacementResult {
    const events: ProposedEvent[] = [];
    for (const proposedMove of proposedMoves) {
        const event = proposeZoneChange(state, proposedMove.id, proposedMove.to, proposedMove.cause, proposedMove.snapshot, proposedMove.enteringWith);
        if (!event) return fail(failureMessage ?? "Unable to perform zone change on missing object");
        events.push(event);
    }

    return beginReplacement(state, events, resume, priorEvents);
}

export function performCardDraw(state: GameState, player: PlayerId, resume: ReplacementContinuation, priorEvents?: readonly GameEvent[]): ReplacementResult {
    return beginReplacement(state, [{ kind: "draw", player }], resume, priorEvents);
}

export function beginReplacement(state: GameState, events: readonly ProposedEvent[], resume: ReplacementContinuation, priorEvents: readonly GameEvent[] = []): ReplacementResult {
    const [nextState, replacementBatchId] = nextID<ReplacementBatchId>(state);
    const replacement: ReplacementInProgress = {
        replacementBatchId,
        pending: [...events],
        ready: [],
        followUps: [],
        currentChoices: [],
        bufferedEvents: priorEvents,
        resume,
        parent: state.replacement,
    };
    return continueReplacement({ ...nextState, replacement });
}

export function continueReplacement(state: GameState): ReplacementResult {
    let replacement = state.replacement;
    if (!replacement) return fail("Replacement is not currently in progress");
    if (replacement.pending.length === 0) {
        const result = applySequentially(
            state,
            replacement.ready.map((event) => (currentState) => executeFinalProposedEvent(currentState, event)),
        );
        if (!result.ok) return result;
        replacement = { ...replacement, ready: [], bufferedEvents: [...replacement.bufferedEvents, ...result.events] };
        if (replacement.followUps.length > 0) {
            // Run frames on each follow up
            return runReplacementFollowups(result.state, replacement);
        }
        const finalState = { ...result.state, replacement: replacement.parent };
        return done(finalState, replacement.bufferedEvents, { resume: replacement.resume });
    }
    const [nextEvent, ...pending] = sortEvents(state, replacement.pending);
    if (!nextEvent) return fail("Invalid event to replace");
    const result = processProposedEvent(state, nextEvent);
    if (!result.ok) return result;
    const nextReplacement = { ...replacement, pending };
    let nextState: GameState = { ...state, replacement: nextReplacement };
    if (result.kind !== "needsChoice" && result.kind !== "optional") return applyReplacementResult(nextState, nextState.replacement!, nextEvent, result);

    if (result.kind === "needsChoice") {
        nextState = { ...nextState, replacement: { ...nextState.replacement!, currentChoices: result.options, currentChoiceEvent: nextEvent } };
        nextState = openDecision(nextState, (id) =>
            chooseOne({
                id,
                player: result.player,
                prompt: `Select the replacement effect to apply to this ${nextEvent.kind} event`,
                options: result.options.map((mod) => nullChoice(mod.key, `Replacement effect of ${mod.sourceName} (#${mod.source}): ${mod.modification.description}`)),
                then: { kind: "chooseReplacementEffect" },
            }),
        );
        return ask(nextState, []);
    } else {
        return askForOptionalReplacement(nextState, nextReplacement, result.replacement.controller, nextEvent, result.replacement);
    }
}

function askForOptionalReplacement(state: GameState, replacement: ReplacementInProgress, player: PlayerId, event: ProposedEvent, data: ReplacementData): ReplacementResult {
    let nextState: GameState = { ...state, replacement: { ...replacement, currentChoices: [data], currentChoiceEvent: event } };
    nextState = openDecision(nextState, (id) =>
        yesNo({
            id,
            player: player,
            prompt: `Apply the following replacement effect to this ${event.kind} event?\n(${data.modification.description})`,
            then: { kind: "optionalReplacementEffect" },
        }),
    );
    return ask(nextState, []);
}

export function applyReplacementDecision(state: GameState, chosen: readonly Choice[]): ApplyResult {
    if (!state.replacement) return fail("Replacement is not currently in progress");
    if (!state.replacement.currentChoiceEvent || !state.replacement.currentChoices || state.replacement.currentChoices.length === 0) return fail("A replacement decision is not currently in progress");

    const selectedId = chosen[0]?.id;
    if (!selectedId) return fail("Invalid replacement effect chosen");
    const replacementToApply = state.replacement.currentChoices.find((mod) => mod.key === selectedId);
    if (!replacementToApply) return fail("Invalid replacement effect chosen");

    const currentEvent = state.replacement.currentChoiceEvent;
    let clearedReplacement = { ...state.replacement };
    delete clearedReplacement.currentChoices;
    delete clearedReplacement.currentChoiceEvent;
    let currentState = { ...state, pending: null, replacement: clearedReplacement };

    if (replacementToApply.modification.isOptional) {
        return askForOptionalReplacement(currentState, clearedReplacement, replacementToApply.controller, currentEvent, replacementToApply);
    } else {
        const result = applyReplacementToEvent(currentState, currentEvent, replacementToApply);
        const replacementContinuationResult = applyReplacementResult(currentState, clearedReplacement, currentEvent, result);
        return finishReplacement(replacementContinuationResult);
    }
}

export function handleOptionalReplacementDecision(state: GameState, answer: boolean): ApplyResult {
    if (!state.replacement) return fail("Replacement is not currently in progress");
    if (!state.replacement.currentChoiceEvent || !state.replacement.currentChoices || state.replacement.currentChoices.length === 0) return fail("A replacement decision is not currently in progress");
    let replacementToApply = state.replacement.currentChoices[0];
    if (!replacementToApply) return fail("Invalid replacement effect chosen");
    const currentEvent = state.replacement.currentChoiceEvent;
    let clearedReplacement = { ...state.replacement };
    delete clearedReplacement.currentChoices;
    delete clearedReplacement.currentChoiceEvent;
    let currentState = { ...state, pending: null, replacement: clearedReplacement };
    if (answer) {
        const result = applyReplacementToEvent(currentState, currentEvent, replacementToApply);
        const replacementContinuationResult = applyReplacementResult(currentState, clearedReplacement, currentEvent, result);
        return finishReplacement(replacementContinuationResult);
    } else {
        const declinedEvent = {
            ...currentEvent,
            appliedReplacements: pushValue(currentEvent.appliedReplacements, replacementToApply.key),
        };
        const resumedReplacement = { ...clearedReplacement, pending: [...clearedReplacement.pending, declinedEvent] };
        return finishReplacement(continueReplacement({ ...currentState, replacement: resumedReplacement }));
    }
}

export function handleReplacementResolutionDecision(state: GameState, bindAs: string, answer: ResolvedAnswer): ApplyResult {
    const replacement = state.replacement;
    if (!replacement) return fail("No replacement effect is resolving");
    let binding: Binding;
    if (answer.kind === "choose") binding = answer.chosen.map((c) => c.value);
    else if (answer.kind === "yesNo") binding = answer.value;
    else return fail("Unsupported answer for a resolution decision");

    const entering = replacement.entering;
    if (entering) {
        const topFrame = entering.frames[entering.frames.length - 1];
        if (!topFrame) return fail("No entering effect frame to bind decision to");
        const advanced = [...entering.frames.slice(0, -1), { ...topFrame, pc: topFrame.pc + 1 }];
        const nextReplacement: ReplacementInProgress = {
            ...replacement,
            entering: {
                ...entering,
                frames: advanced,
                ctx: { ...entering.ctx, bindings: withEntry(entering.ctx.bindings, bindAs, binding) },
            },
        };
        return finishReplacement(runEnteringReplacement({ ...state, replacement: nextReplacement }, nextReplacement));
    }

    const currentFollowup = replacement.followUps[0];
    if (!currentFollowup) return fail("No replacement effect is resolving");
    const topFrame = currentFollowup.frames[currentFollowup.frames.length - 1];
    if (!topFrame) return fail("No effect frame to bind decision to");
    const advanced = [...currentFollowup.frames.slice(0, -1), { ...topFrame, pc: topFrame.pc + 1 }];
    const newReplacement: ReplacementInProgress = {
        ...replacement,
        followUps: [{ ...currentFollowup, frames: advanced, ctx: { ...currentFollowup.ctx, bindings: withEntry(currentFollowup.ctx.bindings, bindAs, binding) } }, ...replacement.followUps.slice(1)],
    };
    const replacementContinuationResult = runReplacementFollowups({ ...state, replacement: newReplacement }, newReplacement);
    return finishReplacement(replacementContinuationResult);
}

function finishReplacement(result: ReplacementResult): ApplyResult {
    if (!result.ok || result.status === "waiting") return result;
    const resume = result.resume;
    if (!resume) return fail("Unable to determine place to resume after replacement");
    switch (resume.kind) {
        case "resolveEffect":
            return runResolution(result.state, result.events);
        case "resolveManaAbility":
            return runManaAbilityResolution(result.state, result.events);
        case "spellResolved":
        case "spellFizzle":
        case "drawForTurn":
        case "combatDamage":
            return givePriorityToActivePlayer(result.state, result.events);
        case "stateBasedActions":
            return resumeStabilization(result.state, result.events);
        case "playLand":
            return grantPriority(result.state, result.events, resume.player, 0);
        case "discardToHandSize":
            return advanceStep(result.state, result.events);
        case "payCosts": {
            const resume = result.state.costPayment?.resume;
            const costPayment = continueCostPayment(result.state, result.events);
            if (!costPayment.ok || costPayment.status === "waiting") return costPayment;
            return resume === "cast" ? finishCastCommit(costPayment.state, costPayment.events) : costPayment;
        }
        case "replacementFollowUp": {
            // The nested batch is done: hand its events to the parent and carry on with its follow-up
            const parent = result.state.replacement;
            if (!parent) return fail("No parent replacement to resume");
            const merged = { ...parent, bufferedEvents: [...parent.bufferedEvents, ...result.events] };
            return finishReplacement(runReplacementFollowups({ ...result.state, replacement: merged }, merged));
        }
        default:
            return assertNever(resume);
    }
}

function applyReplacementResult(state: GameState, replacement: ReplacementInProgress, event: ProposedEvent, result: Exclude<ReplacementStep, { kind: "needsChoice" | "optional" }>): ReplacementResult {
    if (!result.ok) return result;
    switch (result.kind) {
        case "final": {
            if (result.event.kind === "draw") {
                // Draw events are actually just specific zone changes - after draw-specific replacements are processed, turn it into a pending zone change event and process replacements again
                const zoneChange = proposeZoneChangeForDraw(state, result.event);
                if (zoneChange.success) {
                    const nextState: GameState = {
                        ...state,
                        replacement: {
                            ...replacement,
                            pending: [...replacement.pending, { ...zoneChange.event, ...(result.event.appliedReplacements && { appliedReplacements: result.event.appliedReplacements }) }],
                        },
                    };
                    return continueReplacement(nextState);
                } else {
                    return continueReplacement(zoneChange.newState);
                }
            }
            const nextState: GameState = { ...state, replacement: { ...replacement, ready: [...replacement.ready, result.event] } };
            return continueReplacement(nextState);
        }
        case "replaced": {
            if (result.replacement.modification.action.kind === "asEnters") {
                const enteringEvent = result.now[0];
                if (!enteringEvent || enteringEvent.kind !== "zoneChange") {
                    return fail("Invalid event for enters-with replacement");
                }
                const sourceSnapshot = result.replacement.sourceSnapshot ?? snapshotObject(state, result.replacement.source);
                if (!sourceSnapshot) {
                    return fail("Unable to acquire a snapshot for the replacement effect source");
                }
                const applied = pushValue(event.appliedReplacements, result.replacement.key);
                const ctx: EffectContext = {
                    source: result.replacement.source,
                    controller: result.replacement.controller,
                    sourceDescription: `${sourceSnapshot.chars.name}'s replacement effect`,
                    sourceSnapshot,
                    targets: [],
                    legalTargets: [],
                    bindings: enteringEvent.bindings ?? {},
                    resumeAs: "replacement",
                    appliedReplacements: applied,
                };
                const updatedReplacement: ReplacementInProgress = {
                    ...replacement,
                    bufferedEvents: [...replacement.bufferedEvents, result.systemEvent],
                    entering: {
                        ctx,
                        applied,
                        frames: [{ effects: result.then, pc: 0 }],
                        event: { ...enteringEvent, appliedReplacements: applied },
                    },
                };
                return runEnteringReplacement({ ...state, replacement: updatedReplacement }, updatedReplacement);
            }

            let updatedReplacement: ReplacementInProgress = {
                ...replacement,
                pending: [...replacement.pending, ...result.now.map((e) => ({ ...e, appliedReplacements: pushValue(e.appliedReplacements, result.replacement.key) }))],
                bufferedEvents: [...replacement.bufferedEvents, result.systemEvent],
            };
            if (result.then.length > 0) {
                const sourceSnapshot = result.replacement.sourceSnapshot ?? snapshotObject(state, result.replacement.source);
                if (!sourceSnapshot) {
                    return fail("Unable to acquire a snapshot for the replacement effect source");
                }
                const ctx: EffectContext = {
                    source: result.replacement.source,
                    controller: result.replacement.controller,
                    sourceDescription: `${sourceSnapshot.chars.name}'s replacement effect`,
                    sourceSnapshot,
                    targets: [],
                    legalTargets: [],
                    bindings: {},
                    resumeAs: "replacement",
                    appliedReplacements: pushValue(event.appliedReplacements, result.replacement.key),
                };
                updatedReplacement = {
                    ...updatedReplacement,
                    followUps: [...updatedReplacement.followUps, { frames: [{ effects: result.then, pc: 0 }], applied: pushValue(event.appliedReplacements, result.replacement.key), ctx }],
                };
            }
            const nextState: GameState = { ...state, replacement: updatedReplacement };
            return continueReplacement(nextState);
        }

        default:
            return assertNever(result);
    }
}

export function sortEvents(state: GameState, events: readonly ProposedEvent[]): ProposedEvent[] {
    const playerOrder = new Map(getRemainingPlayersInTurnOrder(state).map((player, index) => [player, index]));
    return [...events].sort((a, b) => {
        const aPlayer = choosingPlayer(state, a);
        const bPlayer = choosingPlayer(state, b);
        const aOrder = aPlayer ? (playerOrder.get(aPlayer) ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
        const bOrder = bPlayer ? (playerOrder.get(bPlayer) ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
        return aOrder - bOrder;
    });
}

export function runReplacementFollowups(state: GameState, replacement: ReplacementInProgress): ReplacementResult {
    let currentState: GameState = { ...state, replacement };
    let currentFollowup = replacement.followUps[0];
    if (!currentFollowup) return fail("Invalid follow-up to replacement");
    const runFollowupResult = runFrames(currentState, currentFollowup.ctx, currentFollowup.frames, currentFollowup.ctx.bindings);
    if (!runFollowupResult.ok) return runFollowupResult;
    if (runFollowupResult.waiting) {
        currentFollowup = { ...currentFollowup, frames: runFollowupResult.frames, ctx: { ...currentFollowup.ctx, bindings: runFollowupResult.bindings ?? currentFollowup.ctx.bindings } };
        const saved: ReplacementInProgress = {
            ...replacement,
            followUps: [currentFollowup, ...replacement.followUps.slice(1)],
            bufferedEvents: [...replacement.bufferedEvents, ...runFollowupResult.events],
        };
        // Waiting on either our own decision, or on a nested batch that now sits on top of us
        const active = runFollowupResult.state.replacement;
        const nested = active?.parent?.replacementBatchId === replacement.replacementBatchId;
        currentState = { ...runFollowupResult.state, replacement: nested ? { ...active, parent: saved } : saved };
        return ask(currentState, []);
    } else {
        currentState = {
            ...runFollowupResult.state,
            replacement: { ...replacement, followUps: replacement.followUps.slice(1), bufferedEvents: [...replacement.bufferedEvents, ...runFollowupResult.events] },
        };
        return continueReplacement(currentState);
    }
}

function runEnteringReplacement(state: GameState, replacement: ReplacementInProgress): ReplacementResult {
    const entering = replacement.entering;
    if (!entering) return fail("No entering replacement is currently in progress");

    const result = runFrames(state, entering.ctx, entering.frames, entering.ctx.bindings);
    if (!result.ok) return result;

    const currentReplacement = result.state.replacement;
    const currentEntering = currentReplacement?.entering;
    if (!currentReplacement || !currentEntering) return fail("Entering replacement state was lost while running its effects");

    if (result.waiting) {
        const saved: ReplacementInProgress = {
            ...currentReplacement,
            entering: {
                ...currentEntering,
                frames: result.frames,
                ctx: { ...currentEntering.ctx, bindings: result.bindings ?? currentEntering.ctx.bindings },
            },
            bufferedEvents: [...currentReplacement.bufferedEvents, ...result.events],
        };
        return ask({ ...result.state, replacement: saved }, []);
    }

    const nextReplacement: ReplacementInProgress = {
        ...currentReplacement,
        pending: [...currentReplacement.pending, currentEntering.event],
        bufferedEvents: [...currentReplacement.bufferedEvents, ...result.events],
    };
    delete nextReplacement.entering;
    return continueReplacement({ ...result.state, replacement: nextReplacement });
}
