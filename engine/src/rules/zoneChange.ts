import type { ObjectId } from "../model/ids";
import type { GameState, ObjectSnapshot } from "../model/state";
import type { Zone } from "../model/vocabulary";
import { moveObject, type MoveResult } from "../model/zones";


export function changeZone(state: GameState, id: ObjectId, to: Zone, snapshot?: ObjectSnapshot, opts?: any): MoveResult | null {
    return moveObject(state, id, to, snapshot);
}