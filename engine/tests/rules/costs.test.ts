import { describe, expect, test } from "vitest";
import type { AbilityOfKind } from "../../src/model/abilities";
import type { CardDefinition } from "../../src/model/cardDefinition";
import { snapshotObject } from "../../src/model/characteristics";
import { cardDefId, playerId } from "../../src/model/ids";
import { emptyPool } from "../../src/model/mana";
import type { GameState } from "../../src/model/state";
import { calculateFinalCost, getLegalDiscardChoices, getLegalSacrificeChoices, payCosts } from "../../src/rules/costs";
import { createGame } from "../../src/setup";
import { moveDefinition } from "../helpers";

const alice = playerId("alice");
const bob = playerId("bob");

const creature: CardDefinition = {
    id: cardDefId("cost-test-creature"),
    name: "Cost Test Creature",
    cost: null,
    colors: [],
    supertypes: [],
    types: ["Creature"],
    subtypes: ["Test"],
    power: 2,
    toughness: 2,
    abilities: [],
};

const artifact: CardDefinition = {
    ...creature,
    id: cardDefId("cost-test-artifact"),
    name: "Cost Test Artifact",
    types: ["Artifact"],
    subtypes: [],
    power: null,
    toughness: null,
};

const instant: CardDefinition = {
    ...creature,
    id: cardDefId("cost-test-instant"),
    name: "Cost Test Instant",
    types: ["Instant"],
    subtypes: [],
    power: null,
    toughness: null,
};

const mixedCostSpell: CardDefinition = {
    ...instant,
    id: cardDefId("cost-test-mixed-spell"),
    name: "Cost Test Mixed Spell",
    cost: [
        { kind: "mana", cost: { generic: 1, pips: ["U"] } },
        { kind: "payLife", amount: 2 },
        { kind: "mana", cost: { generic: 2, pips: ["W"] } },
        { kind: "discard", amount: 1 },
    ],
    abilities: [{ kind: "spell", targets: [], effects: [], text: "" }],
};

const noCostSpell: CardDefinition = {
    ...instant,
    id: cardDefId("cost-test-no-cost-spell"),
    name: "Cost Test No-Cost Spell",
    cost: null,
    abilities: [{ kind: "spell", targets: [], effects: [], text: "" }],
};

const noCostActivatedAbility: AbilityOfKind<"activated"> = {
    kind: "activated",
    cost: [],
    targets: [],
    effects: [],
    activateableZones: ["battlefield"],
    timingRestriction: "instantSpeed",
    text: "",
};

const unboundCostSpell: CardDefinition = {
    ...noCostSpell,
    id: cardDefId("cost-test-unbound-cost-spell"),
    name: "Cost Test Unbound-Cost Spell",
    cost: [{ kind: "payLife", amount: { kind: "bound", name: "missingAmount" } }],
};

function game(definitions: readonly CardDefinition[]): GameState {
    return createGame(definitions, [
        { id: alice, deck: definitions.flatMap(({ id }) => [id, id, id, id]) },
        { id: bob, deck: definitions.flatMap(({ id }) => [id, id, id, id]) },
    ]);
}

function sourceSnapshot(state: GameState, source: ReturnType<typeof moveDefinition>["newId"]) {
    const snapshot = snapshotObject(state, source);
    if (!snapshot) throw new Error("Expected source object to have a snapshot");
    return snapshot;
}

const emptyActivatedAbility: AbilityOfKind<"activated"> = {
    ...noCostActivatedAbility,
    cost: [],
};

describe("calculateFinalCost", () => {
    test("merges mana components and preserves non-mana component order", () => {
        let state = game([mixedCostSpell]);
        const spellObject = moveDefinition(state, alice, mixedCostSpell, "hand");
        state = spellObject.state;
        const ability = mixedCostSpell.abilities[0];
        if (!ability || ability.kind !== "spell") throw new Error("Expected a spell ability");

        const result = calculateFinalCost(state, { source: spellObject.newId, controller: alice, bindings: {} }, ability);
        if (!result.ok) throw new Error(result.error);
        const cost = result.value;

        expect(cost.mana).toEqual({ generic: 3, pips: ["W", "U"] });
        expect(cost.components).toEqual([
            { kind: "payLife", amount: 2 },
            { kind: "discard", amount: 1 },
        ]);
    });

    test("returns an empty cost for a spell or activated ability with no cost", () => {
        let state = game([noCostSpell]);
        const spellObject = moveDefinition(state, alice, noCostSpell, "hand");
        state = spellObject.state;
        const spell = noCostSpell.abilities[0];
        if (!spell || spell.kind !== "spell") throw new Error("Expected a spell ability");
        const scope = { source: spellObject.newId, controller: alice, bindings: {} };

        expect(calculateFinalCost(state, scope, spell)).toEqual({ ok: true, value: { mana: null, components: [], changes: [] } });
        expect(calculateFinalCost(state, scope, emptyActivatedAbility)).toEqual({ ok: true, value: { mana: null, components: [], changes: [] } });
    });

    test("does not silently drop a cost with an unbound amount", () => {
        let state = game([unboundCostSpell]);
        const spellObject = moveDefinition(state, alice, unboundCostSpell, "hand");
        state = spellObject.state;
        const spell = unboundCostSpell.abilities[0];
        if (!spell || spell.kind !== "spell") throw new Error("Expected a spell ability");

        expect(calculateFinalCost(state, { source: spellObject.newId, controller: alice, bindings: {} }, spell)).toEqual({
            ok: false,
            error: "Unbound name 'missingAmount'",
        });
    });
});

describe("payCosts", () => {
    test("pays mana before processing components in order and emits component events", () => {
        let state = game([artifact, creature, instant]);
        const source = moveDefinition(state, alice, artifact, "battlefield");
        state = source.state;
        const sacrificeTarget = moveDefinition(state, alice, creature, "battlefield");
        state = sacrificeTarget.state;
        const discardTarget = moveDefinition(state, alice, instant, "hand");
        state = discardTarget.state;
        const playerState = state.players[alice];
        if (!playerState) throw new Error("Expected player state");
        state = {
            ...state,
            players: {
                ...state.players,
                [alice]: { ...playerState, manaPool: { ...emptyPool(), W: 1, C: 1 }, life: 5 },
            },
        };
        const ability: AbilityOfKind<"activated"> = {
            ...noCostActivatedAbility,
            cost: [],
        };
        const result = payCosts(
            state,
            alice,
            sourceSnapshot(state, source.newId),
            ability,
            {
                mana: { generic: 1, pips: [] },
                components: [
                    { kind: "tapSelf" },
                    { kind: "payLife", amount: 2 },
                    { kind: "sacrifice", amount: 1 },
                    { kind: "discard", amount: 1 },
                ],
                changes: [],
            },
            [[], [], [sacrificeTarget.newId], [discardTarget.newId]],
        );

        if (!result.ok) throw new Error(result.error);
        expect(result.state.players[alice]?.manaPool).toEqual({ W: 0, U: 0, B: 0, R: 0, G: 0, C: 1 });
        expect(result.state.players[alice]?.life).toBe(3);
        expect(result.events.map(({ type }) => type)).toEqual(["permanentTapped", "lifeChanged", "permanentSacrificed", "cardMoved", "cardDiscarded", "cardMoved"]);
    });

    test("does not process components when mana cannot be paid", () => {
        const initial = game([artifact]);
        const source = moveDefinition(initial, alice, artifact, "battlefield");
        const result = payCosts(
            source.state,
            alice,
            sourceSnapshot(source.state, source.newId),
            emptyActivatedAbility,
            { mana: { generic: 1, pips: [] }, components: [{ kind: "tapSelf" }], changes: [] },
            [[]],
        );

        expect(result.ok).toBe(false);
        expect(source.state.objects[source.newId]?.tapped).toBe(false);
    });

    test("ignores tapSelf and sacrificeSelf components when paying a spell cost", () => {
        const initial = game([noCostSpell]);
        const spellObject = moveDefinition(initial, alice, noCostSpell, "hand");
        const spell = noCostSpell.abilities[0];
        if (!spell || spell.kind !== "spell") throw new Error("Expected a spell ability");

        const result = payCosts(
            spellObject.state,
            alice,
            sourceSnapshot(spellObject.state, spellObject.newId),
            spell,
            { mana: null, components: [{ kind: "tapSelf" }, { kind: "sacrificeSelf" }], changes: [] },
            [[], []],
        );

        if (!result.ok) throw new Error(result.error);
        expect(result.events).toEqual([]);
        expect(result.state.objects[spellObject.newId]?.zone).toBe("hand");
        expect(result.state.objects[spellObject.newId]?.tapped).toBe(false);
    });

    test("rejects multiple life costs whose total exceeds the player's life", () => {
        const initial = game([artifact]);
        const source = moveDefinition(initial, alice, artifact, "battlefield");
        const playerState = source.state.players[alice];
        if (!playerState) throw new Error("Expected player state");
        const state = {
            ...source.state,
            players: { ...source.state.players, [alice]: { ...playerState, life: 3 } },
        };

        const result = payCosts(
            state,
            alice,
            sourceSnapshot(state, source.newId),
            emptyActivatedAbility,
            {
                mana: null,
                components: [
                    { kind: "payLife", amount: 2 },
                    { kind: "payLife", amount: 2 },
                ],
                changes: [],
            },
            [[], []],
        );

        expect(result.ok).toBe(false);
    });
});

describe("getLegalSacrificeChoices", () => {
    test("limits choices to matching creatures the player controls on the battlefield, including the source", () => {
        let state = game([creature, artifact]);
        const source = moveDefinition(state, alice, creature, "battlefield");
        state = source.state;
        const otherCreature = moveDefinition(state, alice, creature, "battlefield");
        state = otherCreature.state;
        const ownArtifact = moveDefinition(state, alice, artifact, "battlefield");
        state = ownArtifact.state;
        const opposingCreature = moveDefinition(state, bob, creature, "battlefield");
        state = opposingCreature.state;
        const handCreature = moveDefinition(state, alice, creature, "hand");
        state = handCreature.state;

        const choices = getLegalSacrificeChoices(
            state,
            { source: source.newId, controller: alice, bindings: {} },
            { kind: "hasType", type: "Creature" },
        );

        expect(choices).toEqual([source.newId, otherCreature.newId]);
        expect(choices).not.toContain(ownArtifact.newId);
        expect(choices).not.toContain(opposingCreature.newId);
        expect(choices).not.toContain(handCreature.newId);
    });
});

describe("getLegalDiscardChoices", () => {
    test("limits choices to matching cards in the player's hand", () => {
        let state = game([creature, instant]);
        const handCreature = moveDefinition(state, alice, creature, "hand");
        state = handCreature.state;
        const handInstant = moveDefinition(state, alice, instant, "hand");
        state = handInstant.state;
        const opposingInstant = moveDefinition(state, bob, instant, "hand");
        state = opposingInstant.state;
        const battlefieldInstant = moveDefinition(state, alice, instant, "battlefield");
        state = battlefieldInstant.state;

        const scope = { source: handCreature.newId, controller: alice, bindings: {} };

        expect(getLegalDiscardChoices(state, scope, false, { kind: "hasType", type: "Instant" })).toEqual([handInstant.newId]);
        expect(getLegalDiscardChoices(state, scope, false)).toEqual([handCreature.newId, handInstant.newId]);
        expect(getLegalDiscardChoices(state, scope, false)).not.toContain(opposingInstant.newId);
        expect(getLegalDiscardChoices(state, scope, false)).not.toContain(battlefieldInstant.newId);
    });
});
