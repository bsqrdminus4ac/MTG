import { fail, ok, type ApplyResult } from "../core/result";
import { assertNever, omitUndefined, withEntry, without, type OfKind } from "../core/util";
import type { ObjectSnapshot } from "./characteristics";
import { getCardName, snapshotObject } from "./characteristics";
import type { ContinuousEffect } from "./continuous";
import type { GameEvent, ProposedEvent, ZoneChangeCause } from "./events";
import { nextID, type ObjectId, type PlayerId, type Timestamp } from "./ids";
import type { GameObject, GameState } from "./state";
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
export function moveObject(state: GameState, id: ObjectId, to: Zone, cause: ZoneChangeCause, snapshot?: ObjectSnapshot, entersWith?: EnteringState): MoveResult | null {
    const obj = state.objects[id];
    if (!obj) return null;
    const before = snapshot || snapshotObject(state, id);
    if (!before) return null;
    const [objectState, newId] = nextID<ObjectId>(state);
    const [timeState, timestamp] = nextID<Timestamp>(objectState);
    const from = obj.zone;
    const player = obj.owner; // Eventually, this should be an input param instead of assumed to be owner
    let next = timeState;
    let moved: GameObject = {
        ...obj,
        id: newId,
        zone: to,
        controller: player,
        timestamp,
        tapped: false,
        damage: 0,
        counters: {},
        turnEnteredZone: next.turn.number,
    };
    if (to === "battlefield" && entersWith) {
        moved = { ...moved, ...omitUndefined(entersWith) };
    }

    next = updateZone(next, player, from, (list) => list.filter((x) => x !== id));
    next = updateZone(next, player, to, (list) => [...list, newId]);

    const extraUpdates = makeExtraStateUpdates(next, player, cause);
    if (!extraUpdates.ok) return null;
    next = extraUpdates.state;

    next = {
        ...next,
        objects: withEntry(without(next.objects, id), newId, moved),
        moveResults: (next.moveResults ?? new Map()).set(id, newId),
        turnHistory: { ...next.turnHistory, lastKnown: withEntry(next.turnHistory.lastKnown ?? {}, id, before) },
    };

    const effectResult = handleContinuousEffectsOnMove(next, id, from);
    if (!effectResult.ok) return null;
    next = effectResult.state;

    const after = to === "battlefield" ? snapshotObject(next, newId) : undefined;

    const events: GameEvent[] = [];
    events.push({
        type: "cardMoved",
        from,
        to,
        oldId: id,
        newId,
        owner: player,
        cause,
        ...((from === "battlefield" || from === "graveyard") && before !== undefined && { before }),
        ...(after !== undefined && { after }),
    });
    events.push(...addExtraMoveEvents(player, obj.zone, to, cause, id, newId, getCardName(next, newId)));
    events.push(...effectResult.events);

    return {
        state: next,
        newId,
        destination: to,
        enteredBattlefieldSnapshot: after,
        events,
    };
}

function handleContinuousEffectsOnMove(state: GameState, oldId: ObjectId, from: Zone): ApplyResult {
    if (from === "battlefield") {
        const expired: ContinuousEffect[] = [];
        const remaining: ContinuousEffect[] = [];
        for (const effect of state.continuousEffects) {
            if (effect.sourceSnapshot.id === oldId && effect.duration === "whileSourceOnBattlefield") {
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

function addExtraMoveEvents(player: PlayerId, from: Zone, to: Zone, cause: ZoneChangeCause, oldId: ObjectId, newId: ObjectId, cardName: string): readonly GameEvent[] {
    const events: GameEvent[] = [];
    if (cause.kind === "draw") {
        events.push({ type: "cardDrawn", player, card: newId, cardName });
    } else if (cause.kind === "discard") {
        events.push({ type: "cardDiscarded", player, card: oldId, cardName, cause: cause.source });
    } else if (cause.kind === "sacrifice") {
        events.push({ type: "permanentSacrificed", object: newId, cardName, sourceName: cause.source });
    } else if (cause.kind === "playLand") {
        events.push({ type: "landPlayed", player, card: newId, cardName });
    } else if (cause.kind === "destroy") {
        events.push({ type: "permanentDestroyed", object: newId, cardName, sourceName: cause.source });
    }
    return events;
}

function makeExtraStateUpdates(state: GameState, player: PlayerId, cause: ZoneChangeCause): ApplyResult {
    let currentState = state;
    if (cause.kind === "playLand") {
        const p = currentState.players[player];
        if (!p) return fail("Unable to find player");
        currentState = { ...currentState, players: withEntry(currentState.players, player, { ...p, landsPlayedThisTurn: p.landsPlayedThisTurn + 1 }) };
    }
    return ok(currentState, []);
}

export function previewEntering(state: GameState, event: OfKind<ProposedEvent, "zoneChange">): ObjectSnapshot | undefined {
    const dryRun = moveObject(state, event.object, "battlefield", event.cause, event.source, event.enteringWith);
    const preview = dryRun?.enteredBattlefieldSnapshot;
    // "What event.object would look like on the battlefield". The dry-run id never exists in real state.
    return preview && { ...preview, id: event.object };
}
