import { omitUndefined, withEntry, type OfKind } from "../core/util";
import type { ObjectSnapshot } from "../model/characteristics";
import type { ProposedEvent, ZoneChangeCause } from "../model/events";
import type { ObjectId } from "../model/ids";
import type { GameState } from "../model/state";
import type { Zone } from "../model/vocabulary";
import { moveObject, type EnteringState, type MoveResult } from "../model/zones";

export function proposeZoneChange(
    state: GameState,
    id: ObjectId,
    to: Zone,
    cause: ZoneChangeCause,
    snapshot?: ObjectSnapshot,
    enteringWith?: EnteringState,
): OfKind<ProposedEvent, "zoneChange"> | null {
    const obj = state.objects[id];
    if (!obj) return null;
    return { kind: "zoneChange", object: id, from: obj.zone, to, cause, ...omitUndefined({ enteringWith, source: snapshot }) };
}

export function changeZone(state: GameState, event: OfKind<ProposedEvent, "zoneChange">, snapshot?: ObjectSnapshot): MoveResult | null {
    return moveObject(state, event.object, event.to, event.cause, snapshot ?? event.source, event.enteringWith);
}

export function changeZoneNoReplacement(state: GameState, id: ObjectId, to: Zone, cause: ZoneChangeCause, snapshot?: ObjectSnapshot, enteringWith?: EnteringState): MoveResult | null {
    const proposed = proposeZoneChange(state, id, to, cause, snapshot, enteringWith);
    if (!proposed) return null;
    return changeZone(state, proposed, snapshot);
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
