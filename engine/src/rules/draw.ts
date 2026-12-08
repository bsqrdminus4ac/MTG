import { type ApplyResult, ok } from "../core/result";
import { withEntry } from "../core/util";
import { getCardName } from "../model/characteristics";
import type { GameEvent } from "../model/events";
import type { PlayerId } from "../model/ids";
import type { GameState } from "../model/state";
import { changeZone } from "./zoneChange";

export function drawCardResult(state: GameState, player: PlayerId): ApplyResult {
    const draw = drawCard(state, player);
    return ok(draw.state, draw.events);
}

export function drawCard(state: GameState, player: PlayerId): { state: GameState; events: readonly GameEvent[] } {
    const p = state.players[player];
    if (!p) return { state, events: [] };

    const top = p.library[p.library.length - 1];
    if (top === undefined) {
        const marked = { ...p, drewFromEmptyLibrary: true };
        return {
            state: {
                ...state,
                players: withEntry(state.players, player, marked),
            },
            events: [],
        };
    }
    const moved = changeZone(state, top, "hand", { kind: "draw" });
    if (!moved) return { state, events: [] };
    if (moved.destination !== "hand") return { state: moved.state, events: moved.events };
    return {
        state: moved.state,
        events: [...moved.events, { type: "cardDrawn", player, card: moved.newId, cardName: getCardName(moved.state, moved.newId) }],
    };
}
