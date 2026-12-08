import { omitUndefined } from "../core/util";
import type { ProposedEvent, ZoneChangeCause } from "../model/events";
import type { ObjectId } from "../model/ids";
import type { GameState, ObjectSnapshot } from "../model/state";
import type { Zone } from "../model/vocabulary";
import { moveObject, type EnteringState, type MoveResult } from "../model/zones";
import { applyProposedEvent } from "./applyEvent";

export function changeZone(state: GameState, id: ObjectId, to: Zone, cause: ZoneChangeCause, snapshot?: ObjectSnapshot, enteringWith?: EnteringState): MoveResult | null {
    const obj = state.objects[id];
    if (!obj) return null;
    const proposedMove: ProposedEvent = { kind: "zoneChange", object: id, from: obj.zone, to, cause, ...omitUndefined({ enteringWith, source: snapshot }) };
    const [replacementState, actualMove] = applyProposedEvent(state, proposedMove, []);
    if (!replacementState.ok) return null;
    if (!actualMove) {
        return {
            state: replacementState.state,
            destination: obj.zone,
            newId: obj.id,
            events: replacementState.events,
            enteredBattlefieldSnapshot: undefined,
        };
    }
    if (actualMove.kind !== "zoneChange") return null;
    return moveObject(replacementState.state, actualMove.object, actualMove.to, snapshot, actualMove.enteringWith, replacementState.events);
}
