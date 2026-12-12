import { ok, type ApplyResult } from "../core/result";
import { withEntry, type OfKind } from "../core/util";
import type { ProposedEvent } from "../model/events";
import type { PlayerId } from "../model/ids";
import type { GameState } from "../model/state";
import { changeZone, proposeZoneChange } from "./zoneChange";

// TODO: Replace this
export function drawCardResult(state: GameState, player: PlayerId): ApplyResult {
    const zoneChange = proposeZoneChangeForDraw(state, proposeDrawCard(state, player));
    if (zoneChange.success) {
        const moveResult = changeZone(state, zoneChange.event);
        if (!moveResult) return ok(state, []);
        return ok(moveResult.state, moveResult.events);
    } else {
        return ok(zoneChange.newState, []);
    }
}

export function proposeDrawCard(state: GameState, player: PlayerId): OfKind<ProposedEvent, "draw"> {
    return { kind: "draw", player };
}

export function proposeZoneChangeForDraw(
    state: GameState,
    drawEvent: OfKind<ProposedEvent, "draw">,
): { success: true; event: OfKind<ProposedEvent, "zoneChange"> } | { success: false; newState: GameState } {
    const p = state.players[drawEvent.player];
    if (!p) return { success: false, newState: state };

    const top = p.library[p.library.length - 1];
    if (top === undefined) {
        const marked = { ...p, drewFromEmptyLibrary: true };
        return {
            success: false,
            newState: {
                ...state,
                players: withEntry(state.players, drawEvent.player, marked),
            },
        };
    }

    const drawZoneChangeEvent = proposeZoneChange(state, top, "hand", { kind: "draw" }); // Maybe pass applied replacements from draw event to zone change event?
    if (!drawZoneChangeEvent) return { success: false, newState: state };
    return { success: true, event: drawZoneChangeEvent };
}

// export function drawCard(state: GameState, event: OfKind<ProposedEvent, "draw">): { state: GameState; events: readonly GameEvent[] } {
//     const p = state.players[event.player];
//     if (!p) return { state, events: [] };

//     const top = p.library[p.library.length - 1];
//     if (top === undefined) {
//         const marked = { ...p, drewFromEmptyLibrary: true };
//         return {
//             state: {
//                 ...state,
//                 players: withEntry(state.players, event.player, marked),
//             },
//             events: [],
//         };
//     }
//     const moved = changeZone(state, top, "hand", { kind: "draw" });
//     if (!moved) return { state, events: [] };
//     if (moved.destination !== "hand") return { state: moved.state, events: moved.events };
//     return {
//         state: moved.state,
//         events: [...moved.events, { type: "cardDrawn", player, card: moved.newId, cardName: getCardName(moved.state, moved.newId) }],
//     };
// }
