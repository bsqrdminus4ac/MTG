import { ask, done, fail, type ApplyResult, type FlowResult } from "../core/result";
import { getCardName } from "../model/characteristics";
import { chooseOne, objectChoice, type Choice } from "../model/decisions";
import type { GameEvent, ProposedEvent } from "../model/events";
import type { ObjectId, PlayerId } from "../model/ids";
import { getRemainingPlayersInTurnOrder, type GameState } from "../model/state";
import { openDecision } from "../rules/pending";
import { applyDirectStateBasedActions, checkLegendaryRuleForPlayer, collectStateBasedMoves } from "../rules/stateBasedActions";
import { proposeZoneChange } from "../rules/zoneChange";
import { resumeStabilization } from "./priority";
import { beginReplacement } from "./replacement";

export function performStateBasedActions(state: GameState): FlowResult<{ changesMade: boolean }> {
    const moves = collectStateBasedMoves(state); // judged before anything changes
    const events: GameEvent[] = [];

    const decisions = checkActionsWithDecisions(state);
    if (!decisions.ok || decisions.status === "waiting") return decisions;
    events.push(...decisions.events);

    const direct = applyDirectStateBasedActions(decisions.state);
    if (!direct.ok) return direct;
    events.push(...direct.events);
    const changesMade = direct.changesMade === true || (!direct.state.winner && moves.length > 0);
    if (moves.length === 0 || direct.state.winner) return done(direct.state, events, { changesMade });

    const moved = beginReplacement(direct.state, moves, { kind: "stateBasedActions" }, events);
    if (!moved.ok || moved.status === "waiting") return moved;
    return done(moved.state, moved.events, { changesMade });
}

// Any check here must result in a decision rather than direct changes. It assumes that if there is no pending decision, no changes were made.
function checkActionsWithDecisions(state: GameState): FlowResult {
    const decisionChecks: ((state: GameState) => FlowResult)[] = [checkLegendaryRule];
    let currentState = state;
    const events = [];
    for (const check of decisionChecks) {
        const result = check(currentState);
        if (!result.ok) return result;
        currentState = result.state;
        events.push(...result.events);
        if (result.status === "waiting") return ask(currentState, events);
    }
    return done(currentState, events);
}

function checkLegendaryRule(state: GameState): FlowResult {
    for (const player of getRemainingPlayersInTurnOrder(state)) {
        const dupes = checkLegendaryRuleForPlayer(state, player);
        if (dupes.length > 0) return buildLegendarySacDecision(state, player, dupes[0]!);
    }
    return done(state, []);
}

function buildLegendarySacDecision(state: GameState, player: PlayerId, dupes: ObjectId[]): FlowResult {
    if (dupes.length < 2) return fail("Legendary rule requires at least two permanents");
    return ask(
        openDecision(state, (id) =>
            chooseOne({
                id,
                options: dupes.map((id) => objectChoice(id, `Keep ${getCardName(state, id, true)}`)),
                player,
                prompt: "Choose a legendary permanent to keep. The rest will be sacrificed.",
                then: { kind: "dupeLegendaryChoice", dupes },
            }),
        ),
    );
}

export function applyLegendarySacDecision(state: GameState, selection: readonly Choice[], dupes: readonly ObjectId[]): ApplyResult {
    const choice = selection[0];
    if (!choice || choice.value.kind !== "object") return fail("Expected a single permanent to be chosen to keep");
    const keep = choice.value.id;
    const sacrifices: ProposedEvent[] = dupes.flatMap((objId) => (objId !== keep ? (proposeZoneChange(state, objId, "graveyard", { kind: "sacrifice", source: "the legend rule" }) ?? []) : []));
    const moved = beginReplacement(state, sacrifices, { kind: "stateBasedActions" });
    if (!moved.ok || moved.status === "waiting") return moved;
    return resumeStabilization(moved.state, moved.events);
}
