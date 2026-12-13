import { describe, expect, test } from "vitest";
import { sortEvents } from "../../src/flow/replacement";
import type { ProposedEvent } from "../../src/model/events";
import { playerId } from "../../src/model/ids";
import { createGame } from "../../src/setup";

const alice = playerId("alice");
const bob = playerId("bob");

describe("replacement event ordering", () => {
    test("selects the active player's event first, preserving order for that player", () => {
        const state = createGame(
            [],
            [
                { id: alice, deck: [] },
                { id: bob, deck: [] },
            ],
        );
        const activeBobState = { ...state, turn: { ...state.turn, activePlayer: bob } };
        const aliceEvent = { kind: "draw", player: alice } satisfies ProposedEvent;
        const firstBobEvent = { kind: "draw", player: bob } satisfies ProposedEvent;
        const secondBobEvent = { kind: "draw", player: bob } satisfies ProposedEvent;

        expect(sortEvents(activeBobState, [aliceEvent, firstBobEvent, secondBobEvent])[0]).toBe(firstBobEvent);
    });
});