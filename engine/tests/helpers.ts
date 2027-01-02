import { nextID, snapshotObject, type ContinuousEffect, type Duration, type EffectId, type GameState, type LockedModification, type ObjectId, type ObjectMatch, type PlayerId, type Timestamp } from "../src";
import { withEntry } from "../src/core/util";
import type { CardDefinition } from "../src/model/characteristics";
import type { GameEvent, ZoneChangeCause } from "../src/model/events";
import type { Zone } from "../src/model/vocabulary";
import { moveObject } from "../src/model/zones";

export function moveObjectForTest(state: GameState, id: ObjectId, zone: Zone, cause: ZoneChangeCause = { kind: "effect" }) {
    const moved = moveObject(state, id, zone, cause);
    if (!moved) throw new Error(`Unable to move object #${id} to ${zone}`);
    return moved;
}

export function moveDefinition(state: GameState, player: PlayerId, definition: CardDefinition, zone: Zone) {
    const card = state.players[player]?.library.find((id) => state.objects[id]?.definitionId === definition.id);
    if (card === undefined) throw new Error(`Missing ${definition.name} in ${player}'s library`);
    return moveObjectForTest(state, card, zone);
}

export function drawCard(state: GameState, player: PlayerId): { state: GameState; events: readonly GameEvent[] } {
    const playerState = state.players[player];
    if (!playerState) return { state, events: [] };

    const card = playerState.library[playerState.library.length - 1];
    if (card === undefined) {
        return {
            state: {
                ...state,
                players: withEntry(state.players, player, { ...playerState, drewFromEmptyLibrary: true }),
            },
            events: [],
        };
    }

    const moved = moveObjectForTest(state, card, "hand", { kind: "draw" });
    return { state: moved.state, events: moved.events };
}

export function makeContinuousEffect(
    state: GameState,
    overrides: { source: ObjectId; controller: PlayerId; affects: Readonly<{ kind: "objects"; ids: ObjectId[] }> | ObjectMatch; modification: LockedModification; duration: Duration; sourceName: string },
): [nextState: GameState, effect: ContinuousEffect] {
    const [timeState, timestamp] = nextID<Timestamp>(state);
    const [effectState, effectId] = nextID<EffectId>(timeState);
    const sourceSnapshot = snapshotObject(state, overrides.source);
    if (!sourceSnapshot) throw new Error(`Missing source object #${overrides.source}`);
    return [
        effectState,
        {
            id: effectId,
            timestamp,
            controller: overrides.controller,
            sourceSnapshot,
            affects: overrides.affects,
            duration: overrides.duration,
            modifications: [overrides.modification],
        },
    ];
}
