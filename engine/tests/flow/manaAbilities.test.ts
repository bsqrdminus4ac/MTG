import { describe, expect, test } from "vitest";
import { applyAction, submitAnswer } from "../../src/engine";
import { activateManaAbility, couldHaveManaToPayCost } from "../../src/flow/manaAbilities";
import type { AbilityOfKind } from "../../src/model/abilities";
import type { CardDefinition } from "../../src/model/characteristics";
import { cardDefId, playerId } from "../../src/model/ids";
import { createGame } from "../../src/setup";
import { moveDefinition, moveObjectForTest as moveObject } from "../helpers";

const alice = playerId("alice");
const bob = playerId("bob");

const diesWhenSacrificed: AbilityOfKind<"triggered"> = {
    kind: "triggered",
    trigger: {
        event: "cardMoved",
        when: { kind: "cardMoved", object: { kind: "isSource" }, from: "battlefield", to: "graveyard" },
    },
    targets: [],
    effects: [],
    triggerableZones: ["battlefield"],
    text: "",
};

const sacrificingManaCreature: CardDefinition = {
    id: cardDefId("sacrificing-mana-creature"),
    name: "Sacrificing Mana Creature",
    cost: null,
    colors: [],
    supertypes: [],
    types: ["Creature"],
    subtypes: [],
    power: 1,
    toughness: 1,
    abilities: [
        {
            kind: "activated",
            cost: [{ kind: "sacrificeSelf" }],
            isManaAbility: true,
            targets: [],
            effects: [{ kind: "addMana", mana: { kind: "mana", type: "G" }, amount: 1 }],
            activateableZones: ["battlefield"],
            timingRestriction: "instantSpeed",
            text: "",
        },
        diesWhenSacrificed,
    ],
};

const treasureChest: CardDefinition = {
    id: cardDefId("mana-ability-treasure-chest"),
    name: "Treasure Chest",
    cost: [{ kind: "mana", cost: { generic: 1, pips: [] } }],
    colors: [],
    supertypes: [],
    types: ["Artifact"],
    subtypes: [],
    power: null,
    toughness: null,
    abilities: [
        {
            kind: "activated",
            cost: [{ kind: "tapSelf" }, { kind: "sacrificeSelf" }],
            isManaAbility: true,
            targets: [],
            effects: [{ kind: "addMana", mana: { kind: "mana", type: "R" }, amount: 1 }],
            activateableZones: ["battlefield"],
            timingRestriction: "instantSpeed",
            text: "",
        },
    ],
};

const optionalExileOnSacrifice: CardDefinition = {
    ...treasureChest,
    id: cardDefId("mana-ability-optional-exile-on-sacrifice"),
    name: "Optional Exile on Sacrifice",
    abilities: [
        {
            kind: "static",
            activeZones: ["battlefield"],
            effect: {
                affects: {
                    kind: "matchingObjects",
                    filter: { kind: "hasType", type: "Artifact" },
                    zones: ["battlefield"],
                },
                modifications: [
                    {
                        kind: "replace",
                        when: { kind: "zoneChange", from: "battlefield", to: "graveyard", cause: ["sacrifice"] },
                        action: { kind: "changeDestination", to: "exile" },
                        description: "You may exile that artifact instead.",
                        isOptional: true,
                    },
                ],
            },
            text: "You may exile an artifact sacrificed this way instead.",
        },
    ],
};

const oneManaSpell: CardDefinition = {
    id: cardDefId("mana-ability-one-mana-spell"),
    name: "One Mana Spell",
    cost: [{ kind: "mana", cost: { generic: 1, pips: [] } }],
    colors: [],
    supertypes: [],
    types: ["Instant"],
    subtypes: [],
    power: null,
    toughness: null,
    abilities: [{ kind: "spell", targets: [], effects: [], text: "" }],
};

const lifeCostManaSource: CardDefinition = {
    ...treasureChest,
    id: cardDefId("mana-ability-life-cost-source"),
    name: "Life Cost Source",
    abilities: [
        {
            kind: "activated",
            cost: [{ kind: "payLife", amount: 5 }],
            isManaAbility: true,
            targets: [],
            effects: [{ kind: "addMana", mana: { kind: "mana", type: "G" }, amount: 1 }],
            activateableZones: ["battlefield"],
            timingRestriction: "instantSpeed",
            text: "",
        },
    ],
};

const unboundedRedManaSource: CardDefinition = {
    ...treasureChest,
    id: cardDefId("mana-ability-unbounded-red-source"),
    name: "Unbounded Red Source",
    abilities: [
        {
            kind: "activated",
            cost: [],
            isManaAbility: true,
            targets: [],
            effects: [{ kind: "addMana", mana: { kind: "mana", type: "R" }, amount: 1 }],
            activateableZones: ["battlefield"],
            timingRestriction: "instantSpeed",
            text: "",
        },
    ],
};

const variableManaSource: CardDefinition = {
    ...treasureChest,
    id: cardDefId("mana-ability-variable-mana-source"),
    name: "Variable Mana Source",
    abilities: [
        {
            kind: "activated",
            cost: [],
            isManaAbility: true,
            targets: [],
            effects: [
                {
                    kind: "choose",
                    chooser: { kind: "player", who: "controller" },
                    from: { kind: "manaType", allowed: ["R", "G"] },
                    min: 1,
                    max: 2,
                    bindAs: "chosenMana",
                    prompt: "Choose mana types",
                },
                { kind: "addMana", mana: { kind: "bound", name: "chosenMana" }, amount: 1 },
            ],
            activateableZones: ["battlefield"],
            timingRestriction: "instantSpeed",
            text: "",
        },
    ],
};

const tapChoiceManaSource: CardDefinition = {
    ...treasureChest,
    id: cardDefId("mana-ability-tap-choice-source"),
    name: "Tap Choice Source",
    abilities: [
        {
            kind: "activated",
            cost: [{ kind: "tapSelf" }],
            isManaAbility: true,
            targets: [],
            effects: [
                {
                    kind: "choose",
                    chooser: { kind: "player", who: "controller" },
                    from: { kind: "manaType", allowed: ["R", "G"] },
                    min: 1,
                    max: 1,
                    bindAs: "chosenMana",
                    prompt: "Choose a mana type",
                },
                { kind: "addMana", mana: { kind: "bound", name: "chosenMana" }, amount: 1 },
            ],
            activateableZones: ["battlefield"],
            timingRestriction: "instantSpeed",
            text: "",
        },
    ],
};

const discardCostManaSource: CardDefinition = {
    ...treasureChest,
    id: cardDefId("mana-ability-discard-cost-source"),
    name: "Discard Cost Source",
    abilities: [
        {
            kind: "activated",
            cost: [{ kind: "discard", amount: 1 }],
            isManaAbility: true,
            targets: [],
            effects: [{ kind: "addMana", mana: { kind: "mana", type: "G" }, amount: 1 }],
            activateableZones: ["battlefield"],
            timingRestriction: "instantSpeed",
            text: "",
        },
    ],
};

const sacrificeCostManaSource: CardDefinition = {
    ...treasureChest,
    id: cardDefId("mana-ability-sacrifice-cost-source"),
    name: "Sacrifice Cost Source",
    abilities: [
        {
            kind: "activated",
            cost: [{ kind: "sacrifice", amount: 1, what: { kind: "hasType", type: "Creature" } }],
            isManaAbility: true,
            targets: [],
            effects: [{ kind: "addMana", mana: { kind: "mana", type: "G" }, amount: 1 }],
            activateableZones: ["battlefield"],
            timingRestriction: "instantSpeed",
            text: "",
        },
    ],
};

const oneShotManaSource: CardDefinition = {
    ...treasureChest,
    id: cardDefId("mana-ability-one-shot-source"),
    name: "One Shot Source",
    abilities: [
        {
            kind: "activated",
            cost: [{ kind: "tapSelf" }],
            isManaAbility: true,
            targets: [],
            effects: [{ kind: "addMana", mana: { kind: "mana", type: "G" }, amount: 1 }],
            activateableZones: ["battlefield"],
            timingRestriction: "instantSpeed",
            text: "",
        },
    ],
};

const zeroChoiceManaSource: CardDefinition = {
    ...treasureChest,
    id: cardDefId("mana-ability-zero-choice-source"),
    name: "Zero Choice Source",
    abilities: [
        {
            kind: "activated",
            cost: [],
            isManaAbility: true,
            targets: [],
            effects: [
                {
                    kind: "choose",
                    chooser: { kind: "player", who: "controller" },
                    from: { kind: "manaType", allowed: ["R", "G"] },
                    min: 0,
                    max: 0,
                    bindAs: "chosenMana",
                    prompt: "Choose no mana types",
                },
                { kind: "addMana", mana: { kind: "bound", name: "chosenMana" }, amount: 1 },
            ],
            activateableZones: ["battlefield"],
            timingRestriction: "instantSpeed",
            text: "",
        },
    ],
};

const greenManaSource: CardDefinition = {
    ...treasureChest,
    id: cardDefId("mana-ability-green-source"),
    name: "Green Source",
    abilities: [
        {
            kind: "activated",
            cost: [],
            isManaAbility: true,
            targets: [],
            effects: [{ kind: "addMana", mana: { kind: "mana", type: "G" }, amount: 1 }],
            activateableZones: ["battlefield"],
            timingRestriction: "instantSpeed",
            text: "",
        },
    ],
};

const greenToRedManaSource: CardDefinition = {
    ...treasureChest,
    id: cardDefId("mana-ability-green-to-red-source"),
    name: "Green to Red Source",
    abilities: [
        {
            kind: "activated",
            cost: [{ kind: "mana", cost: { generic: 0, pips: ["G"] } }],
            isManaAbility: true,
            targets: [],
            effects: [{ kind: "addMana", mana: { kind: "mana", type: "R" }, amount: 1 }],
            activateableZones: ["battlefield"],
            timingRestriction: "instantSpeed",
            text: "",
        },
    ],
};

const creature: CardDefinition = {
    id: cardDefId("mana-ability-test-creature"),
    name: "Test Creature",
    cost: null,
    colors: [],
    supertypes: [],
    types: ["Creature"],
    subtypes: [],
    power: 1,
    toughness: 1,
    abilities: [],
};

const discardCard: CardDefinition = {
    id: cardDefId("mana-ability-test-discard-card"),
    name: "Discard Card",
    cost: null,
    colors: [],
    supertypes: [],
    types: ["Instant"],
    subtypes: [],
    power: null,
    toughness: null,
    abilities: [],
};

const oneGeneric = { generic: 1, pips: [] } as const;

describe("mana abilities", () => {
    test("reports a mana ability's tap before the replacement applied during its costs", () => {
        const state = createGame(
            [treasureChest, optionalExileOnSacrifice],
            [
                { id: alice, deck: [treasureChest.id, optionalExileOnSacrifice.id] },
                { id: bob, deck: [] },
            ],
        );
        const source = moveDefinition(state, alice, treasureChest, "battlefield");
        const replacement = moveDefinition(source.state, alice, optionalExileOnSacrifice, "battlefield");
        const waiting = activateManaAbility(replacement.state, alice, source.newId, { kind: "printed", index: 0 });

        if (!waiting.ok || waiting.status !== "waiting" || waiting.state.pending?.kind !== "yesNo") throw new Error("Expected an optional replacement decision");
        const resumed = submitAnswer(waiting.state, {
            player: alice,
            decision: waiting.state.pending.id,
            answer: { kind: "yesNo", value: true },
        });

        if (!resumed.ok) throw new Error(resumed.error);
        const tapIndex = resumed.events.findIndex((event) => event.type === "permanentTapped" && event.object === source.newId);
        const replacementIndex = resumed.events.findIndex((event) => event.type === "replacementApplied" && event.source === replacement.newId);
        expect(tapIndex).toBeGreaterThanOrEqual(0);
        expect(replacementIndex).toBeGreaterThan(tapIndex);
    });

    test("mana search terminates when a source can add unusable mana indefinitely", () => {
        const state = createGame(
            [unboundedRedManaSource],
            [
                { id: alice, deck: [unboundedRedManaSource.id] },
                { id: bob, deck: [] },
            ],
        );
        const source = moveDefinition(state, alice, unboundedRedManaSource, "battlefield");

        expect(couldHaveManaToPayCost(source.state, alice, { generic: 0, pips: ["U"] }, {})).toBe(false);
    });

    test("mana search considers combinations up to the decision's maximum", () => {
        const state = createGame(
            [variableManaSource],
            [
                { id: alice, deck: [variableManaSource.id] },
                { id: bob, deck: [] },
            ],
        );
        const source = moveDefinition(state, alice, variableManaSource, "battlefield");

        expect(couldHaveManaToPayCost(source.state, alice, { generic: 0, pips: ["R", "G"] }, {})).toBe(true);
    });

    test("mana search tries later choice combinations when earlier ones cannot pay", () => {
        const state = createGame(
            [tapChoiceManaSource],
            [
                { id: alice, deck: [tapChoiceManaSource.id] },
                { id: bob, deck: [] },
            ],
        );
        const source = moveDefinition(state, alice, tapChoiceManaSource, "battlefield");

        expect(couldHaveManaToPayCost(source.state, alice, { generic: 0, pips: ["G"] }, {})).toBe(true);
    });

    test("mana search does not reuse a one-shot source", () => {
        const state = createGame(
            [oneShotManaSource],
            [
                { id: alice, deck: [oneShotManaSource.id] },
                { id: bob, deck: [] },
            ],
        );
        const source = moveDefinition(state, alice, oneShotManaSource, "battlefield");

        expect(couldHaveManaToPayCost(source.state, alice, { generic: 2, pips: [] }, {})).toBe(false);
    });

    test("mana search cache distinguishes hand contents", () => {
        const state = createGame(
            [discardCostManaSource, discardCard],
            [
                { id: alice, deck: [discardCostManaSource.id, discardCard.id] },
                { id: bob, deck: [] },
            ],
        );
        const source = moveDefinition(state, alice, discardCostManaSource, "battlefield");
        const fodder = moveDefinition(source.state, alice, discardCard, "hand");
        const searchedStates: { [searchState: string]: boolean } = {};
        const emptyHand = moveObject(fodder.state, fodder.newId, "graveyard");
        if (!emptyHand) throw new Error("Expected to move the card out of hand");

        expect(couldHaveManaToPayCost(emptyHand.state, alice, oneGeneric, searchedStates)).toBe(false);
        expect(couldHaveManaToPayCost(fodder.state, alice, oneGeneric, searchedStates)).toBe(true);
    });

    test("mana search cache distinguishes battlefield candidates", () => {
        const state = createGame(
            [sacrificeCostManaSource, creature],
            [
                { id: alice, deck: [sacrificeCostManaSource.id, creature.id] },
                { id: bob, deck: [] },
            ],
        );
        const source = moveDefinition(state, alice, sacrificeCostManaSource, "battlefield");
        const victim = moveDefinition(source.state, alice, creature, "battlefield");
        const searchedStates: { [searchState: string]: boolean } = {};
        const emptyBattlefield = moveObject(victim.state, victim.newId, "graveyard");
        if (!emptyBattlefield) throw new Error("Expected to move the creature off the battlefield");

        expect(couldHaveManaToPayCost(emptyBattlefield.state, alice, oneGeneric, searchedStates)).toBe(false);
        expect(couldHaveManaToPayCost(victim.state, alice, oneGeneric, searchedStates)).toBe(true);
    });

    test("mana search handles choices with zero selected options", () => {
        const state = createGame(
            [zeroChoiceManaSource],
            [
                { id: alice, deck: [zeroChoiceManaSource.id] },
                { id: bob, deck: [] },
            ],
        );
        const source = moveDefinition(state, alice, zeroChoiceManaSource, "battlefield");

        expect(couldHaveManaToPayCost(source.state, alice, oneGeneric, {})).toBe(false);
    });

    test("mana search can chain sources where one pays for another", () => {
        const state = createGame(
            [greenToRedManaSource, greenManaSource],
            [
                { id: alice, deck: [greenToRedManaSource.id, greenManaSource.id] },
                { id: bob, deck: [] },
            ],
        );
        const redSource = moveDefinition(state, alice, greenToRedManaSource, "battlefield");
        const greenSource = moveDefinition(redSource.state, alice, greenManaSource, "battlefield");

        expect(couldHaveManaToPayCost(greenSource.state, alice, { generic: 0, pips: ["R"] }, {})).toBe(true);
    });

    test("mana search cache distinguishes life totals", () => {
        const state = createGame(
            [lifeCostManaSource],
            [
                { id: alice, deck: [lifeCostManaSource.id] },
                { id: bob, deck: [] },
            ],
        );
        const source = moveDefinition(state, alice, lifeCostManaSource, "battlefield");
        const searchedStates: { [searchState: string]: boolean } = {};
        const playerState = source.state.players[alice];
        if (!playerState) throw new Error("Expected Alice's player state");

        expect(couldHaveManaToPayCost(source.state, alice, oneGeneric, searchedStates)).toBe(true);

        const lowLifeState = {
            ...source.state,
            players: { ...source.state.players, [alice]: { ...playerState, life: 4 } },
        };
        expect(couldHaveManaToPayCost(lowLifeState, alice, oneGeneric, searchedStates)).toBe(false);
    });

    test("sacrifice costs are logged and trigger dies abilities", () => {
        const state = createGame(
            [sacrificingManaCreature],
            [
                { id: alice, deck: [sacrificingManaCreature.id] },
                { id: bob, deck: [] },
            ],
        );
        const permanent = moveDefinition(state, alice, sacrificingManaCreature, "battlefield");

        const result = activateManaAbility(permanent.state, alice, permanent.newId, { kind: "printed", index: 0 });

        if (!result.ok) throw new Error(result.error);
        expect.soft(result.events).toContainEqual(expect.objectContaining({ type: "cardMoved", from: "battlefield", to: "graveyard" }));
        expect.soft(result.state.stack.some((entry) => entry.kind === "ability" && entry.ability.kind === "triggered")).toBe(true);
    });

    test("logs mana added by a Treasure Chest activated while casting a spell", () => {
        const state = createGame(
            [treasureChest, oneManaSpell],
            [
                { id: alice, deck: [treasureChest.id, oneManaSpell.id] },
                { id: bob, deck: [] },
            ],
        );
        const chest = moveDefinition(state, alice, treasureChest, "battlefield");
        const spell = moveDefinition(chest.state, alice, oneManaSpell, "hand");

        const started = applyAction(spell.state, { type: "castSpell", player: alice, card: spell.newId });
        if (!started.ok || started.state.pending?.kind !== "choose") throw new Error("Expected to choose a mana ability");
        const manaAbilityOption = started.state.pending.options[0];
        if (!manaAbilityOption) throw new Error("Expected the Treasure Chest mana ability to be available");

        const activated = submitAnswer(started.state, {
            player: alice,
            decision: started.state.pending.id,
            answer: { kind: "choose", selected: [manaAbilityOption.id] },
        });
        if (!activated.ok || activated.state.pending?.kind !== "yesNo") throw new Error("Expected to confirm paying the spell's mana cost");

        const committed = submitAnswer(activated.state, {
            player: alice,
            decision: activated.state.pending.id,
            answer: { kind: "yesNo", value: true },
        });

        if (!committed.ok) throw new Error(committed.error);
        expect(committed.events).toContainEqual({ type: "manaAdded", player: alice, mana: "R", amount: 1 });
    });
});
