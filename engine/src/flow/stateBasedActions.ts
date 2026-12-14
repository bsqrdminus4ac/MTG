import { done, type FlowResult } from "../core/result";
import type { GameState } from "../model/state";
import { applyDirectStateBasedActions, collectStateBasedMoves } from "../rules/stateBasedActions";
import { beginReplacement } from "./replacement";


export function performStateBasedActions(state: GameState): FlowResult<{ changesMade: boolean }> {
    const moves = collectStateBasedMoves(state); // judged before anything changes
    const direct = applyDirectStateBasedActions(state);
    if (!direct.ok) return direct;
    const changesMade = direct.changesMade === true || (!direct.state.winner && moves.length > 0);
    if (moves.length === 0 || direct.state.winner) return done(direct.state, direct.events, { changesMade });

    const moved = beginReplacement(direct.state, moves, { kind: "stateBasedActions" }, direct.events);
    if (!moved.ok || moved.status === "waiting") return moved;
    return done(moved.state, moved.events, { changesMade });
}