import { describe, expect, test } from "vitest";
import { submitAnswer } from "../../src/engine";
import { grantPriority } from "../../src/flow/priority";
import { performStateBasedActions } from "../../src/flow/stateBasedActions";
import type { CardDefinition } from "../../src/model/characteristics";
import type { GameEvent } from "../../src/model/events";
import { cardDefId, playerId } from "../../src/model/ids";
import type { GameState } from "../../src/model/state";
import { createGame } from "../../src/setup";
import { makeContinuousEffect, moveObjectForTest as moveObject } from "../helpers";

const alice = playerId("alice");
const bob = playerId("bob");

const lord: CardDefinition = {
    id: cardDefId("sba-test-lord"),
    name: "SBA Test Lord",
    cost: [{ kind: "mana", cost: { generic: 0, pips: [] } }],
    colors: [],
    supertypes: [],
    types: ["Creature"],
    subtypes: [],
    power: 1,
    toughness: 1,
    abilities: [],
};

const creature: CardDefinition = {
    ...lord,
    id: cardDefId("sba-test-creature"),
    name: "SBA Test Creature",
};

const zeroToughnessCreature: CardDefinition = {
    ...creature,
    id: cardDefId("sba-test-zero-toughness-creature"),
    name: "SBA Test Zero-Toughness Creature",
    toughness: 0,
};

const zeroToughnessDiesCreature: CardDefinition = {
    ...zeroToughnessCreature,
    id: cardDefId("sba-test-zero-toughness-dies-creature"),
    name: "SBA Test Zero-Toughness Dies Creature",
    abilities: [
        {
            kind: "triggered",
            trigger: {
                event: "cardMoved",
                when: { kind: "cardMoved", object: { kind: "isSource" }, from: "battlefield", to: "graveyard" },
            },
            targets: [],
            effects: [],
            triggerableZones: ["battlefield"],
            text: "When this creature dies, do nothing.",
        },
    ],
};

const optionalExileReplacement: CardDefinition = {
    ...lord,
    id: cardDefId("sba-test-optional-exile-replacement"),
    name: "SBA Test Optional Exile Replacement",
    types: ["Enchantment"],
    power: null,
    toughness: null,
    abilities: [
        {
            kind: "static",
            activeZones: ["battlefield"],
            effect: {
                affects: {
                    kind: "matchingObjects",
                    filter: {
                        kind: "all",
                        of: [
                            { kind: "inZone", zone: "battlefield" },
                            { kind: "hasType", type: "Creature" },
                        ],
                    },
                },
                modifications: [
                    {
                        kind: "replace",
                        when: { kind: "zoneChange", from: "battlefield", to: "graveyard" },
                        action: { kind: "changeDestination", to: "exile" },
                        description: "Exile a creature instead of putting it into a graveyard.",
                        isOptional: true,
                    },
                ],
            },
            text: "",
        },
    ],
};

function game(lordFirst: boolean): GameState {
    const initial = createGame(
        [lord, creature],
        [
            { id: alice, deck: [lord.id, creature.id] },
            { id: bob, deck: [] },
        ],
    );
    const lordOnBattlefield = moveObject(initial, initial.players[alice]!.library[0]!, "battlefield")!;
    const creatureOnBattlefield = moveObject(lordOnBattlefield.state, lordOnBattlefield.state.players[alice]!.library[0]!, "battlefield")!;
    const [effectState, effect] = makeContinuousEffect(creatureOnBattlefield.state, {
        source: lordOnBattlefield.newId,
        controller: alice,
        affects: {
            kind: "matchingObjects",
            filter: {
                kind: "all",
                of: [
                    { kind: "inZone", zone: "battlefield" },
                    { kind: "hasType", type: "Creature" },
                ],
            },
        },
        modification: { kind: "modifyPT", power: 1, toughness: 1 },
        duration: "whileSourceOnBattlefield",
        sourceName: "battlefieldCreature",
    });
    const state: GameState = {
        ...effectState,
        battlefield: lordFirst ? [lordOnBattlefield.newId, creatureOnBattlefield.newId] : [creatureOnBattlefield.newId, lordOnBattlefield.newId],
        objects: {
            ...creatureOnBattlefield.state.objects,
            [lordOnBattlefield.newId]: {
                ...creatureOnBattlefield.state.objects[lordOnBattlefield.newId]!,
                damage: 2,
                counters: { charge: 1 },
            },
            [creatureOnBattlefield.newId]: {
                ...creatureOnBattlefield.state.objects[creatureOnBattlefield.newId]!,
                damage: 2,
                counters: { charge: 3 },
            },
        },
        continuousEffects: [effect],
    };
    return state;
}

describe("state-based action LKI", () => {
    test("stops after an SBA win before checking replacements for a dying creature", () => {
        const initial = createGame(
            [zeroToughnessCreature, optionalExileReplacement],
            [
                { id: alice, deck: [zeroToughnessCreature.id, optionalExileReplacement.id] },
                { id: bob, deck: [] },
            ],
        );
        const creatureOnBattlefield = moveObject(initial, initial.players[alice]!.library[0]!, "battlefield")!;
        const replacementOnBattlefield = moveObject(creatureOnBattlefield.state, creatureOnBattlefield.state.players[alice]!.library[0]!, "battlefield")!;
        const state: GameState = {
            ...replacementOnBattlefield.state,
            players: {
                ...replacementOnBattlefield.state.players,
                [alice]: { ...replacementOnBattlefield.state.players[alice]!, life: 0 },
            },
        };

        const result = performStateBasedActions({ ...state, pending: null });

        if (!result.ok) throw new Error(result.error);
        expect(result.state.winner).toBe(bob);
        expect(result.events).toContainEqual({ type: "lostTheGame", player: alice, cause: "having 0 or less life" });
        expect(result.events).toContainEqual({ type: "wonTheGame", player: bob });
        expect(result.state.pending).toBeNull();
        expect(result.state.replacement).toBeUndefined();
        expect(result.state.battlefield).toContain(creatureOnBattlefield.newId);
        expect(result.events).not.toContainEqual(expect.objectContaining({ type: "cardMoved", oldId: creatureOnBattlefield.newId }));
    });

    test.each([true, false])("preserves lord buffs for both deaths when lordFirst=%s", (lordFirst) => {
        const initial = game(lordFirst);
        const oldIds = [...initial.battlefield];
        const result = performStateBasedActions({ ...initial, pending: null });
        if (!result.ok) throw new Error(result.error);

        const movedEvents = result.events.filter((event) => event.type === "cardMoved" && event.from === "battlefield");
        expect(movedEvents).toHaveLength(2);
        for (const id of oldIds) {
            const event = movedEvents.find((moved) => moved.type === "cardMoved" && moved.oldId === id);
            const before = initial.objects[id]!;
            expect(event).toMatchObject({
                type: "cardMoved",
                before: {
                    chars: { power: 2, toughness: 2 },
                    counters: before.counters,
                },
            });
            expect(event?.type === "cardMoved" ? event.after : undefined).toBeUndefined();
        }
    });

    test("withholds events while an SBA replacement decision is pending, then reports them once", () => {
        const initial = createGame(
            [zeroToughnessCreature, optionalExileReplacement],
            [
                { id: alice, deck: [zeroToughnessCreature.id, optionalExileReplacement.id] },
                { id: bob, deck: [] },
            ],
        );
        const creatureOnBattlefield = moveObject(initial, initial.players[alice]!.library[0]!, "battlefield")!;
        const replacementOnBattlefield = moveObject(
            creatureOnBattlefield.state,
            creatureOnBattlefield.state.players[alice]!.library[0]!,
            "battlefield",
        )!;
        const priorEvent: GameEvent = { type: "priorityPassed", player: alice, step: initial.turn.step };

        const waiting = grantPriority(replacementOnBattlefield.state, [priorEvent], alice, 0);
        if (!waiting.ok || !waiting.state.pending) throw new Error("Expected an SBA replacement decision");
        expect(waiting.events).toEqual([]);
        expect(waiting.state.stabilization?.pendingEvents).toContainEqual(priorEvent);
        if (waiting.state.pending?.kind !== "yesNo") throw new Error("Expected an optional replacement decision");

        const resumed = submitAnswer(waiting.state, {
            player: alice,
            decision: waiting.state.pending.id,
            answer: { kind: "yesNo", value: true },
        });

        if (!resumed.ok) throw new Error(resumed.error);
        expect(resumed.events.filter((event) => event.type === "priorityPassed" && event.player === alice)).toHaveLength(1);
        expect(resumed.events.filter((event) => event.type === "cardMoved" && event.from === "battlefield" && event.to === "exile")).toHaveLength(1);
        expect(resumed.state.exile).toHaveLength(1);
    });

    test("places dies triggers after an SBA replacement choice and gives priority to the active player", () => {
        const initial = createGame(
            [zeroToughnessDiesCreature, optionalExileReplacement],
            [
                { id: alice, deck: [optionalExileReplacement.id] },
                { id: bob, deck: [zeroToughnessDiesCreature.id] },
            ],
        );
        const replacement = moveObject(initial, initial.players[alice]!.library[0]!, "battlefield")!;
        const dyingCreature = moveObject(replacement.state, replacement.state.players[bob]!.library[0]!, "battlefield")!;
        const state: GameState = {
            ...dyingCreature.state,
            turn: { ...dyingCreature.state.turn, activePlayer: alice, step: "precombatMain" },
            pending: null,
        };

        const waiting = grantPriority(state, [], bob, 0);

        if (!waiting.ok || waiting.state.pending?.kind !== "yesNo") throw new Error("Expected an SBA replacement choice");
        expect(waiting.state.pending.player).toBe(alice);
        const resumed = submitAnswer(waiting.state, {
            player: alice,
            decision: waiting.state.pending.id,
            answer: { kind: "yesNo", value: false },
        });

        if (!resumed.ok) throw new Error(resumed.error);
        expect(resumed.state.stack).toContainEqual(expect.objectContaining({
            kind: "ability",
            controller: bob,
            ability: expect.objectContaining({ kind: "triggered" }),
        }));
        expect(resumed.state.pending).toMatchObject({ kind: "priority", player: alice });
        expect(resumed.state.priority?.holder).toBe(alice);
        expect(resumed.events).toContainEqual(expect.objectContaining({ type: "cardMoved", oldId: dyingCreature.newId, from: "battlefield", to: "graveyard" }));
    });
});
