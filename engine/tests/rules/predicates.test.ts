import { describe, expect, test } from "vitest";
import type { CardDefinition } from "../../src/model/characteristics";
import { snapshotObject } from "../../src/model/characteristics";
import { evalObjectPredicate, evalProposedEventPredicate } from "../../src/model/evaluation/evalPredicates";
import type { ObjectPredicate } from "../../src/model/evaluation/predicates";
import { cardDefId, playerId } from "../../src/model/ids";
import type { GameState } from "../../src/model/state";
import { createGame } from "../../src/setup";
import { makeContinuousEffect, moveObjectForTest as moveObject } from "../helpers";

const alice = playerId("alice");
const bear: CardDefinition = {
    id: cardDefId("bear"),
    name: "Grizzly Bears",
    cost: [{ kind: "mana", cost: { generic: 1, pips: ["G"] } }],
    colors: ["G"],
    supertypes: [],
    types: ["Creature"],
    subtypes: ["Bear"],
    power: 2,
    toughness: 2,
    abilities: [],
};

describe("evalPredicate", () => {
    test("an absent proposed-event source predicate does not skip other checks", () => {
        const initial = createGame(
            [bear],
            [
                { id: alice, deck: [bear.id] },
                { id: playerId("bob"), deck: [] },
            ],
        );
        const card = initial.players[alice]?.library[0];
        if (!card) throw new Error("Expected a card in Alice's library");
        const moved = moveObject(initial, card, "battlefield");
        if (!moved) throw new Error("Expected card to move to the battlefield");
        const source = snapshotObject(moved.state, moved.newId);
        if (!source) throw new Error("Expected a source snapshot");
        const scope = { bindings: {}, controller: alice, source: moved.newId };

        expect(
            evalProposedEventPredicate(
                moved.state,
                scope,
                {
                    kind: "damageObject",
                    source,
                    target: source,
                    amount: 2,
                    isCombatDamage: false,
                },
                {
                    kind: "damageObject",
                    target: { kind: "hasSubtype", type: "Wolf" },
                },
            ),
        ).toEqual({ ok: true, value: false });

        expect(
            evalProposedEventPredicate(
                moved.state,
                scope,
                {
                    kind: "damagePlayer",
                    source,
                    target: alice,
                    amount: 2,
                    isCombatDamage: false,
                },
                {
                    kind: "damagePlayer",
                    target: { kind: "opponent" },
                },
            ),
        ).toEqual({ ok: true, value: false });

        expect(
            evalProposedEventPredicate(
                moved.state,
                scope,
                {
                    kind: "gainLife",
                    who: alice,
                    amount: 2,
                },
                {
                    kind: "gainLife",
                    player: { kind: "opponent" },
                },
            ),
        ).toEqual({ ok: true, value: false });

        expect(
            evalProposedEventPredicate(
                moved.state,
                scope,
                {
                    kind: "loseLife",
                    who: alice,
                    amount: 2,
                },
                {
                    kind: "loseLife",
                    amount: { op: ">=", value: 3 },
                },
            ),
        ).toEqual({ ok: true, value: false });
    });

    test("a creature made black by a setColors effect does not match nonblack creature", () => {
        const initial = createGame(
            [bear],
            [
                { id: alice, deck: [bear.id] },
                { id: playerId("bob"), deck: [bear.id] },
            ],
        );
        const card = initial.players[alice]!.library[0]!;
        const moved = moveObject(initial, card, "battlefield");
        if (!moved) throw new Error("Expected card to move to the battlefield");

        const nonblackCreature: ObjectPredicate = {
            kind: "all",
            of: [
                { kind: "hasType", type: "Creature" },
                { kind: "not", of: { kind: "hasColor", color: "B" } },
            ],
        };
        const scope = { bindings: {}, controller: alice, source: moved.newId };
        const snap = snapshotObject(moved.state, moved.newId)!;
        expect(evalObjectPredicate(moved.state, scope, snap, nonblackCreature)).toEqual({ ok: true, value: true });
        expect(
            evalObjectPredicate(moved.state, scope, snap, {
                kind: "numericCharacteristicMatches",
                characteristic: "power",
                matches: { op: "==", value: 2 },
            }),
        ).toEqual({ ok: true, value: true });

        const [effectState, colorEffect] = makeContinuousEffect(moved.state, {
            source: moved.newId,
            controller: alice,
            affects: { kind: "objects", ids: [moved.newId] },
            modification: { kind: "setColors", colors: ["B"] },
            duration: "permanent",
            sourceName: "moved",
        });
        const blackState: GameState = {
            ...effectState,
            continuousEffects: [...effectState.continuousEffects, colorEffect],
        };
        const blackSnap = snapshotObject(blackState, moved.newId)!;

        expect(blackSnap.chars.colors).toEqual(["B"]);
        expect(evalObjectPredicate(blackState, scope, blackSnap, nonblackCreature)).toEqual({ ok: true, value: false });
    });
});
