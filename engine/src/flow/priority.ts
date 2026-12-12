import { type ApplyResult, fail, ok } from "../core/result";
import { getCardName, getCharacteristics, snapshotObject } from "../model/characteristics";
import { priorityDecision, type PriorityOption } from "../model/decisions";
import type { GameEvent } from "../model/events";
import type { ObjectId, PlayerId } from "../model/ids";
import { refKey } from "../model/layers";
import { type GameState, nextPlayer, type StabilizationInProgress } from "../model/state";
import { getAllActivatableAbilities } from "../rules/abilityQueries";
import { openDecision } from "../rules/pending";
import { checkStateBasedActions } from "../rules/stateBasedActions";
import { canPlayLand } from "../rules/timing";
import { detectTriggers } from "../rules/triggers";
import { proposeZoneChange } from "../rules/zoneChange";
import { checkActivatable, checkCastable } from "./castability";
import { beginReplacement } from "./replacement";
import { beginResolution } from "./resolution";
import { placePendingTriggers } from "./triggers";
import { advanceStep } from "./turn";

export function passPriority(state: GameState, player: PlayerId): ApplyResult {
    const priority = state.priority;
    if (!priority) return fail("Nobody has priority right now");
    if (priority.holder !== player) return fail("You don't have priority");

    const events: GameEvent[] = [{ type: "priorityPassed", player, step: state.turn.step }];
    const passes = priority.consecutivePasses + 1;

    if (passes < state.turnOrder.length) {
        const holder = nextPlayer(state, player);
        return grantPriority(state, events, holder, passes);
    }

    // Everyone passed in succession: resolve the top of the stack, or end the step.
    return state.stack.length > 0 ? resolveTopOfStack(state, events) : advanceStep(state, events);
}

export function givePriorityToActivePlayer(state: GameState, events: readonly GameEvent[]): ApplyResult {
    return grantPriority(state, events, state.turn.activePlayer, 0);
}

export function stabilize(state: GameState, events: readonly GameEvent[], nextPriorityHolder: PlayerId, checkedEventCount = 0, changesMade = false): { result: ApplyResult; changesMade: boolean } {
    const result = checkStateBasedActions(state, [...events]);
    if (!result.ok) return { result, changesMade: false };
    if (result.state.pending) {
        const stabilization: StabilizationInProgress = {
            pendingEvents: result.events,
            checkedEventCount,
            priorityHolder: nextPriorityHolder,
        };
        return { result: ok({ ...result.state, stabilization }, result.events), changesMade: true };
    }
    if (result.changesMade) {
        return stabilize(result.state, result.events, nextPriorityHolder, checkedEventCount, true);
    }

    // Place triggers on the stack. If any triggers were placed, call stabilize again to check for state-based actions and new triggers.
    // If any triggers were placed, the priority holder is the active player. If no triggers were placed, the priority holder is the player who had priority before stabilization.
    const [checkedEvents, uncheckedEvents] = [result.events.slice(0, checkedEventCount), result.events.slice(checkedEventCount)];
    const triggerResult = detectTriggers(result.state, uncheckedEvents);
    if (!triggerResult.ok) return { result: triggerResult, changesMade: false };
    const allEvents = [...checkedEvents, ...triggerResult.events];
    if (triggerResult.changesMade) {
        return stabilize(triggerResult.state, allEvents, nextPriorityHolder, checkedEventCount + uncheckedEvents.length, true); // Could use triggerResult.event.length instead of result.events.length, but only if we continue to assume detectTriggers doesn't add any new events
    }

    const placedTriggersResult = placePendingTriggers(triggerResult.state, allEvents);
    if (!placedTriggersResult.ok) return { result: placedTriggersResult, changesMade: false };

    return { result: ok(placedTriggersResult.state, placedTriggersResult.events), changesMade };
}

export function resumeStabilization(state: GameState, events: readonly GameEvent[]): ApplyResult {
    if (!state.stabilization) return fail("No stabilization to resume");
    return grantPriority({ ...state, stabilization: null }, [...state.stabilization.pendingEvents, ...events], state.stabilization.priorityHolder, 0, state.stabilization.checkedEventCount, true);
}

export function grantPriority(state: GameState, events: readonly GameEvent[], holder: PlayerId, consecutivePasses: number, checkedEventCount = 0, changesMade = false): ApplyResult {
    const stabilized = stabilize({ ...state, pending: null }, events, holder, checkedEventCount, changesMade); // grantPriority is responsible for clearing the decision that was just made in addition to returning the new one
    if (!stabilized.result.ok) return stabilized.result;
    if (stabilized.result.state.pending) return stabilized.result; // If a placed trigger needs a decision made, do that before granting priority
    return ok(withPriorityDecision({ ...stabilized.result.state, priority: { holder, consecutivePasses: stabilized.changesMade ? 0 : consecutivePasses } }), stabilized.result.events);
}

/**
 * Everything this player may legally do right now while holding priority.
 */
export function priorityOptions(state: GameState, player: PlayerId): readonly PriorityOption[] {
    const options: PriorityOption[] = [];

    const p = state.players[player];
    if (p && canPlayLand(state, player)) {
        for (const card of p.hand) {
            const chars = getCharacteristics(state, card);
            if (chars?.types.includes("Land")) {
                options.push({
                    id: `play:${card}`,
                    label: `Play ${chars.name}`,
                    action: { type: "playLand", player, card },
                });
            }
        }
    }

    options.push(
        ...getAllActivatableAbilities(state, player)
            .filter(({ source, ref }) => checkActivatable(state, player, source, ref).ok)
            .map(({ source, ref }): PriorityOption => {
                const sourceName = getCardName(state, source);
                return {
                    id: `activate:${refKey(source, ref)}`,
                    label: `Activate ${sourceName}'s ability (#${source})`,
                    action: {
                        type: "activateAbility",
                        player,
                        source,
                        abilityRef: ref,
                    },
                };
            }),
    );

    options.push(
        ...getCastableSpells(state, player).map(
            (card): PriorityOption => ({
                id: `cast:${card}`,
                label: `Cast ${getCardName(state, card, true)}`,
                action: { type: "castSpell", player, card },
            }),
        ),
    );

    options.push({
        id: "pass",
        label: "Pass priority",
        action: { type: "passPriority", player },
    });
    return options;
}

function getCastableSpells(state: GameState, player: PlayerId): ObjectId[] {
    const p = state.players[player];
    if (!p) return [];
    return p.hand.filter((card) => checkCastable(state, player, card).ok);
}

/** Asks the current priority holder what they want to do. Call whenever priority changes hands. */
export function withPriorityDecision(state: GameState): GameState {
    const holder = state.priority?.holder;
    if (holder === undefined) return { ...state, pending: null };
    return openDecision(state, (id) =>
        priorityDecision({
            id,
            player: holder,
            prompt: "You have priority",
            options: priorityOptions(state, holder),
        }),
    );
}

function resolveTopOfStack(state: GameState, events: readonly GameEvent[]): ApplyResult {
    const result = beginResolution(state);
    if (!result.ok) return result;
    return ok(result.state, [...events, ...result.events]);
}

export function playLand(state: GameState, player: PlayerId, card: ObjectId): ApplyResult {
    const priority = state.priority;
    if (!priority || priority.holder !== player) return fail("You don't have priority");

    const obj = state.objects[card];
    if (!obj || obj.owner !== player || obj.zone !== "hand") return fail("That card isn't in your hand");
    if (!getCharacteristics(state, card)?.types.includes("Land")) return fail("That card isn't a land");
    if (!canPlayLand(state, player)) return fail("You can't play a land right now");
    const landSnapshot = snapshotObject(state, card);
    if (!landSnapshot) return fail("Unable to find land");

    const moveEvent = proposeZoneChange(state, card, "battlefield", { kind: "playLand" });
    if (!moveEvent) return fail("That card is gone");

    const moveResult = beginReplacement(
        state,
        [
            {
                event: moveEvent,
                ctx: {
                    source: card,
                    controller: player,
                    bindings: {},
                    targets: [],
                    legalTargets: [],
                    resumeAs: "replacement",
                    sourceSnapshot: landSnapshot,
                    sourceDescription: landSnapshot.chars.name,
                },
            },
        ],
        { kind: "playLand", land: card, player },
        [],
    );

    if (!moveResult.ok || moveResult.status === "waiting") return moveResult;
    return grantPriority(moveResult.state, moveResult.events, player, 0);
}