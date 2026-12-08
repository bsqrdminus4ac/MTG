import { type ApplyResult, ok } from "../core/result";
import { assertNever, omitUndefined, withEntry, without } from "../core/util";
import { snapshotObject } from "./characteristics";
import type { ContinuousEffect } from "./continuous";
import type { GameEvent } from "./events";
import { nextID, type ObjectId, type PlayerId, type Timestamp } from "./ids";
import type { GameObject, GameState, ObjectSnapshot } from "./state";
import type { Zone } from "./vocabulary";

function updateZone(state: GameState, owner: PlayerId, zone: Zone, fn: (list: readonly ObjectId[]) => readonly ObjectId[]): GameState {
    switch (zone) {
        case "battlefield":
            return { ...state, battlefield: fn(state.battlefield) };
        case "exile":
            return { ...state, exile: fn(state.exile) };
        case "stack":
            return state; // the stack holds StackEntry values, not bare ids
        case "library":
        case "hand":
        case "graveyard": {
            const player = state.players[owner];
            if (!player) return state;
            return {
                ...state,
                players: withEntry(state.players, owner, {
                    ...player,
                    [zone]: fn(player[zone]),
                }),
            };
        }
        default:
            return assertNever(zone);
    }
}

export type EnteringState = Partial<Pick<GameObject, "tapped" | "counters">>;

export interface MoveResult {
    readonly state: GameState;
    readonly events: readonly GameEvent[];
    readonly newId: ObjectId;
    readonly destination: Zone;
    readonly enteredBattlefieldSnapshot: ObjectSnapshot | undefined;
}

/**
 * Moves an object to another zone. Per CR 400.7 it becomes a brand-new object:
 * new id, fresh timestamp, and no memory of damage, counters, or tapped status.
 */
export function moveObject(state: GameState, id: ObjectId, to: Zone, snapshot?: ObjectSnapshot, entersWith?: EnteringState, inputEvents?: readonly GameEvent[]): MoveResult | null {
    const obj = state.objects[id];
    if (!obj) return null;
    const before = obj.zone === "battlefield" || obj.zone === "graveyard" ? snapshot || snapshotObject(state, id) : undefined;
    const [objectState, newId] = nextID<ObjectId>(state);
    const [timeState, timestamp] = nextID<Timestamp>(objectState);
    let next = timeState;
    let moved: GameObject = {
        ...obj,
        id: newId,
        zone: to,
        controller: obj.owner,
        timestamp,
        tapped: false,
        damage: 0,
        counters: {},
        turnEnteredZone: next.turn.number,
    };
    if (to === "battlefield" && entersWith) {
        moved = { ...moved, ...omitUndefined(entersWith) };
    }
    const events: GameEvent[] = [];

    next = updateZone(next, obj.owner, obj.zone, (list) => list.filter((x) => x !== id));
    next = updateZone(next, obj.owner, to, (list) => [...list, newId]);

    const effectResult = handleContinuousEffectsOnMove(next, id, obj.zone);
    if (!effectResult.ok) return null;
    next = effectResult.state;
    events.push(...effectResult.events);

    next = {
        ...next,
        objects: withEntry(without(next.objects, id), newId, moved),
    };
    const after = to === "battlefield" ? snapshotObject(next, newId) : undefined;

    return {
        state: next,
        newId,
        destination: to,
        enteredBattlefieldSnapshot: after,
        events: [
            ...(inputEvents ?? []),
            {
                type: "cardMoved",
                from: obj.zone,
                to,
                oldId: id,
                newId,
                owner: obj.owner,
                ...(before !== undefined && { before }),
                ...(after !== undefined && { after }),
            },
            ...events,
        ],
    };
}

function handleContinuousEffectsOnMove(state: GameState, oldId: ObjectId, from: Zone): ApplyResult {
    if (from === "battlefield") {
        const expired: ContinuousEffect[] = [];
        const remaining: ContinuousEffect[] = [];
        for (const effect of state.continuousEffects) {
            if (effect.source === oldId && effect.duration === "whileSourceOnBattlefield") {
                expired.push(effect);
                continue;
            }
            if (effect.affects.kind === "objects" && effect.affects.ids.includes(oldId)) {
                const updatedAffects = effect.affects.ids.filter((id) => id !== oldId);
                if (updatedAffects.length === 0) {
                    expired.push(effect);
                } else {
                    remaining.push({ ...effect, affects: { ...effect.affects, ids: updatedAffects } });
                }
            } else {
                remaining.push(effect);
            }
        }
        return ok(
            { ...state, continuousEffects: remaining },
            expired.map((e) => ({ type: "continuousEffectExpired", effect: e })),
        );
    }
    return ok(state, []);
}

export function previewEntering(state: GameState, id: ObjectId, entering?: EnteringState): ObjectSnapshot | undefined {
    const dryRun = moveObject(state, id, "battlefield");
    return dryRun?.enteredBattlefieldSnapshot;
}