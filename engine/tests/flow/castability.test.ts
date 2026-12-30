import { describe, expect, test } from "vitest";
import { applyAction, submitAnswer } from "../../src/engine";
import { checkActivatable, checkCastable, safePicks, type Demand } from "../../src/flow/castability";
import { priorityOptions } from "../../src/flow/priority";
import type { AbilityOfKind, AbilityRef } from "../../src/model/abilities";
import type { CardDefinition } from "../../src/model/characteristics";
import { cardDefId, nextID, playerId, type ObjectId, type StackId } from "../../src/model/ids";
import { refKey } from "../../src/model/layers";
import type { GameState } from "../../src/model/state";
import { createGame } from "../../src/setup";
import { moveDefinition } from "../helpers";

const alice = playerId("alice");
const bob = playerId("bob");
const freeCost = { generic: 0, pips: [] };
const oneGeneric = { generic: 1, pips: [] };

const creature: CardDefinition = {
    id: cardDefId("castability-creature"),
    name: "Test Creature",
    cost: [{ kind: "mana", cost: freeCost }],
    colors: [],
    supertypes: [],
    types: ["Creature"],
    subtypes: [],
    power: 2,
    toughness: 2,
    abilities: [],
};

const hexproofCreature: CardDefinition = {
    ...creature,
    id: cardDefId("castability-hexproof-creature"),
    name: "Hexproof Creature",
    abilities: [{ kind: "keyword", keyword: "hexproof" }],
};

const creatureOnlySpell: CardDefinition = {
    id: cardDefId("castability-destroy-creature"),
    name: "Destroy Creature",
    cost: [{ kind: "mana", cost: freeCost }],
    colors: [],
    supertypes: [],
    types: ["Instant"],
    subtypes: [],
    power: null,
    toughness: null,
    abilities: [
        {
            kind: "spell",
            targets: [
                {
                    filter: {
                        kind: "object",
                        filter: {
                            kind: "all",
                            of: [
                                { kind: "inZone", zone: "battlefield" },
                                { kind: "hasType", type: "Creature" },
                            ],
                        },
                    },
                    minCount: 1,
                    maxCount: 1,
                    targetName: "creature",
                },
            ],
            effects: [{ kind: "destroy", target: { kind: "target", spec: 0 } }],
            text: "",
        },
    ],
};

const optionalTargetSpell: CardDefinition = {
    ...creatureOnlySpell,
    id: cardDefId("castability-optional-target"),
    name: "Optional Target",
    abilities: [
        {
            kind: "spell",
            targets: [
                {
                    filter: {
                        kind: "object",
                        filter: { kind: "hasType", type: "Creature" },
                    },
                    minCount: 0,
                    maxCount: 1,
                },
            ],
            effects: [],
            text: "",
        },
    ],
};

const unaffordableSpell: CardDefinition = {
    ...optionalTargetSpell,
    id: cardDefId("castability-unaffordable-spell"),
    name: "Unaffordable Spell",
    cost: [{ kind: "mana", cost: oneGeneric }],
    abilities: [{ kind: "spell", targets: [], effects: [], text: "" }],
};

const sorcery: CardDefinition = {
    ...optionalTargetSpell,
    id: cardDefId("castability-sorcery"),
    name: "Test Sorcery",
    types: ["Sorcery"],
    abilities: [{ kind: "spell", targets: [], effects: [], text: "" }],
};

const instant: CardDefinition = {
    ...optionalTargetSpell,
    id: cardDefId("castability-instant"),
    name: "Test Instant",
    abilities: [{ kind: "spell", targets: [], effects: [], text: "" }],
};

const mixedCostSpell: CardDefinition = {
    ...instant,
    id: cardDefId("castability-mixed-cost-spell"),
    name: "Mixed Cost Spell",
    cost: [
        { kind: "mana", cost: freeCost },
        { kind: "discard", amount: 1 },
        { kind: "sacrifice", amount: 1, what: { kind: "hasType", type: "Creature" } },
        { kind: "sacrifice", amount: 1, what: { kind: "hasType", type: "Artifact" } },
    ],
};

const payLifeSpell = (amount: number): CardDefinition => ({
    ...instant,
    id: cardDefId(`castability-pay-life-${amount}`),
    name: `Pay ${amount} Life`,
    cost: [{ kind: "mana", cost: freeCost }, { kind: "payLife", amount }],
});

const discardSelfSpell: CardDefinition = {
    ...instant,
    id: cardDefId("castability-discard-self"),
    name: "Discard Self Spell",
    cost: [{ kind: "mana", cost: freeCost }, { kind: "discard", amount: 1 }],
};

const discardCardAbility: AbilityOfKind<"activated"> = {
    kind: "activated",
    cost: [{ kind: "mana", cost: freeCost }, { kind: "discard", amount: 1 }],
    isManaAbility: false,
    targets: [],
    effects: [],
    activateableZones: ["hand"],
    timingRestriction: "instantSpeed",
    text: "",
};

const discardManaAbilitySource: CardDefinition = {
    ...creature,
    id: cardDefId("castability-discard-mana-source"),
    name: "Discard Mana Source",
    types: ["Artifact"],
    power: null,
    toughness: null,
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

const discardAnotherCardAbility: AbilityOfKind<"activated"> = {
    ...discardCardAbility,
    cost: [
        { kind: "mana", cost: freeCost },
        { kind: "discard", amount: 1, what: { kind: "not", of: { kind: "isSource" } } },
    ],
};

const targetCountLifeSpell: CardDefinition = {
    ...instant,
    id: cardDefId("castability-target-count-life"),
    name: "Target Count Life Spell",
    cost: [{ kind: "mana", cost: freeCost }, { kind: "payLife", amount: { kind: "bound", name: "target.0" } }],
    abilities: [
        {
            kind: "spell",
            targets: [{ filter: { kind: "player", filter: { kind: "anyPlayer" } }, minCount: 1, maxCount: 2 }],
            effects: [],
            text: "",
        },
    ],
};

const artifactCreature: CardDefinition = {
    ...creature,
    id: cardDefId("castability-artifact-creature"),
    name: "Artifact Creature",
    types: ["Artifact", "Creature"],
};

const stackSpell: CardDefinition = {
    ...instant,
    id: cardDefId("castability-stack-spell"),
    name: "Stack Spell",
};

const unaffordableAbility: AbilityOfKind<"activated"> = {
    kind: "activated",
    cost: [{ kind: "mana", cost: oneGeneric }],
    isManaAbility: false,
    targets: [],
    effects: [],
    activateableZones: ["battlefield"],
    timingRestriction: "instantSpeed",
    text: "",
};

const tapAbility: AbilityOfKind<"activated"> = {
    kind: "activated",
    cost: [{ kind: "mana", cost: freeCost }, { kind: "tapSelf" }],
    isManaAbility: false,
    targets: [],
    effects: [],
    activateableZones: ["battlefield"],
    timingRestriction: "instantSpeed",
    text: "",
};

const doubleTapAbility: AbilityOfKind<"activated"> = {
    ...tapAbility,
    cost: [{ kind: "mana", cost: freeCost }, { kind: "tapSelf" }, { kind: "tapSelf" }],
};

const graveyardSacrificeAbility: AbilityOfKind<"activated"> = {
    kind: "activated",
    cost: [{ kind: "mana", cost: freeCost }, { kind: "sacrificeSelf" }],
    isManaAbility: false,
    targets: [],
    effects: [],
    activateableZones: ["graveyard"],
    timingRestriction: "instantSpeed",
    text: "",
};

const unaffordableAbilitySource: CardDefinition = {
    ...creature,
    id: cardDefId("castability-unaffordable-ability"),
    name: "Unaffordable Ability Source",
    abilities: [unaffordableAbility],
};

const selfManaAbility: AbilityOfKind<"activated"> = {
    kind: "activated",
    cost: [{ kind: "mana", cost: oneGeneric }, { kind: "tapSelf" }],
    isManaAbility: false,
    targets: [],
    effects: [],
    activateableZones: ["battlefield"],
    timingRestriction: "instantSpeed",
    text: "",
};

const ownManaSourceAbility: AbilityOfKind<"activated"> = {
    kind: "activated",
    cost: [{ kind: "tapSelf" }],
    isManaAbility: true,
    targets: [],
    effects: [{ kind: "addMana", mana: { kind: "mana", type: "G" }, amount: 1 }],
    activateableZones: ["battlefield"],
    timingRestriction: "instantSpeed",
    text: "",
};

const sharedSourceAbilities: CardDefinition = {
    ...creature,
    id: cardDefId("castability-shared-mana-source"),
    name: "Shared Mana Source",
    abilities: [selfManaAbility, ownManaSourceAbility],
};

const hastyTapAbilitySource: CardDefinition = {
    ...sharedSourceAbilities,
    id: cardDefId("castability-hasty-tap-source"),
    name: "Hasty Tap Source",
    abilities: [{ kind: "keyword", keyword: "haste" }, ownManaSourceAbility],
};

const multipleChoiceManaSource: CardDefinition = {
    ...creature,
    id: cardDefId("castability-multiple-choice-mana-source"),
    name: "Multiple Choice Mana Source",
    types: ["Artifact"],
    power: null,
    toughness: null,
    abilities: [
        {
            kind: "activated",
            activateableZones: ["battlefield"],
            cost: [{ kind: "tapSelf" }],
            timingRestriction: "instantSpeed",
            isManaAbility: true,
            targets: [],
            effects: [
                {
                    kind: "choose",
                    chooser: { kind: "player", who: "controller" },
                    from: { kind: "manaType", allowed: ["R", "G"] },
                    min: 1,
                    max: 1,
                    bindAs: "firstMana",
                    prompt: "Choose the first mana type",
                },
                {
                    kind: "choose",
                    chooser: { kind: "player", who: "controller" },
                    from: { kind: "manaType", allowed: ["B", "U"] },
                    min: 1,
                    max: 1,
                    bindAs: "secondMana",
                    prompt: "Choose the second mana type",
                },
                { kind: "addMana", mana: { kind: "bound", name: "firstMana" }, amount: 1 },
                { kind: "addMana", mana: { kind: "bound", name: "secondMana" }, amount: 1 },
            ],
            text: "",
        },
    ],
};

const replacementChoiceLand: CardDefinition = {
    ...creature,
    id: cardDefId("castability-replacement-choice-land"),
    name: "Replacement Choice Land",
    types: ["Land"],
    power: null,
    toughness: null,
    abilities: [
        {
            kind: "activated",
            activateableZones: ["battlefield"],
            cost: [{ kind: "tapSelf" }],
            timingRestriction: "instantSpeed",
            isManaAbility: true,
            targets: [],
            effects: [
                { kind: "draw", who: { kind: "player", who: "controller" }, count: 1 },
                { kind: "addMana", mana: { kind: "mana", type: "G" }, amount: 1 },
            ],
            text: "",
        },
    ],
};

const plainManaLand: CardDefinition = {
    ...replacementChoiceLand,
    id: cardDefId("castability-plain-mana-land"),
    name: "Plain Mana Land",
    abilities: [
        {
            kind: "activated",
            activateableZones: ["battlefield"],
            cost: [{ kind: "tapSelf" }],
            timingRestriction: "instantSpeed",
            isManaAbility: true,
            targets: [],
            effects: [{ kind: "addMana", mana: { kind: "mana", type: "G" }, amount: 1 }],
            text: "",
        },
    ],
};

const replacementDrawSource = (id: string, name: string, isOptional = false): CardDefinition => ({
    ...creature,
    id: cardDefId(id),
    name,
    types: ["Enchantment"],
    power: null,
    toughness: null,
    abilities: [
        {
            kind: "static",
            activeZones: ["battlefield"],
            effect: {
                affects: { kind: "matchingPlayers", filter: { kind: "you" } },
                modifications: [
                    {
                        kind: "replace",
                        when: { kind: "drawCard", player: { kind: "you" } },
                        action: {
                            kind: "instead",
                            do: [{ kind: "gainLife", who: { kind: "player", who: "controller" }, amount: 1 }],
                        },
                        description: "If you would draw a card, gain 1 life instead.",
                        ...(isOptional ? { isOptional: true } : {}),
                    },
                ],
            },
            text: "",
        },
    ],
});

const firstDrawReplacement = replacementDrawSource("castability-first-draw-replacement", "First Draw Replacement");
const secondDrawReplacement = replacementDrawSource("castability-second-draw-replacement", "Second Draw Replacement");
const optionalDrawReplacement = replacementDrawSource("castability-optional-draw-replacement", "Optional Draw Replacement", true);

const decisionDrawReplacement: CardDefinition = {
    ...creature,
    id: cardDefId("castability-decision-draw-replacement"),
    name: "Decision Draw Replacement",
    types: ["Enchantment"],
    power: null,
    toughness: null,
    abilities: [
        {
            kind: "static",
            activeZones: ["battlefield"],
            effect: {
                affects: { kind: "matchingPlayers", filter: { kind: "you" } },
                modifications: [
                    {
                        kind: "replace",
                        when: { kind: "drawCard", player: { kind: "you" } },
                        action: {
                            kind: "instead",
                            do: [
                                {
                                    kind: "choose",
                                    chooser: { kind: "player", who: "controller" },
                                    from: { kind: "manaType", allowed: ["R", "G"] },
                                    min: 1,
                                    max: 1,
                                    bindAs: "replacementMana",
                                    prompt: "Choose a mana type",
                                },
                                { kind: "addMana", mana: { kind: "bound", name: "replacementMana" }, amount: 1 },
                            ],
                        },
                        description: "If you would draw a card, choose and add one mana instead.",
                    },
                ],
            },
            text: "",
        },
    ],
};

const twoManaSpell: CardDefinition = {
    ...instant,
    id: cardDefId("castability-two-mana-spell"),
    name: "Two Mana Spell",
    cost: [{ kind: "mana", cost: { generic: 2, pips: [] } }],
};

const redBlackSpell: CardDefinition = {
    ...optionalTargetSpell,
    id: cardDefId("castability-red-black-spell"),
    name: "Red Black Spell",
    cost: [{ kind: "mana", cost: { generic: 0, pips: ["R", "B"] } }],
    abilities: [{ kind: "spell", targets: [], effects: [], text: "" }],
};

const whiteSpell: CardDefinition = {
    ...redBlackSpell,
    id: cardDefId("castability-white-spell"),
    name: "White Spell",
    cost: [{ kind: "mana", cost: { generic: 0, pips: ["W"] } }],
};

const redSpell: CardDefinition = {
    ...instant,
    id: cardDefId("castability-red-spell"),
    name: "Red Spell",
    colors: ["R"],
};

const whiteColorSpell: CardDefinition = {
    ...instant,
    id: cardDefId("castability-white-color-spell"),
    name: "White Color Spell",
    colors: ["W"],
};

const redSpellRestrictionSource: CardDefinition = {
    ...creature,
    id: cardDefId("castability-red-spell-restriction"),
    name: "Red Spell Restriction",
    types: ["Enchantment"],
    power: null,
    toughness: null,
    abilities: [
        {
            kind: "static",
            activeZones: ["battlefield"],
            text: "Opponents can't cast red spells.",
            effect: {
                affects: { kind: "matchingPlayers", filter: { kind: "opponent" } },
                modifications: [{ kind: "cantCast", what: { kind: "hasColor", color: "R" } }],
            },
        },
    ],
};

const costReductionSource: CardDefinition = {
    ...creature,
    id: cardDefId("castability-cost-reduction"),
    name: "Cost Reduction",
    types: ["Enchantment"],
    power: null,
    toughness: null,
    abilities: [
        {
            kind: "static",
            activeZones: ["battlefield"],
            text: "Your spells and activated abilities cost less.",
            effect: {
                affects: { kind: "matchingPlayers", filter: { kind: "you" } },
                modifications: [
                    { kind: "modifyCost", costOf: "spell", reduce: oneGeneric },
                    { kind: "modifyCost", costOf: "activated", reduce: oneGeneric },
                ],
            },
        },
    ],
};

const costIncreaseSource: CardDefinition = {
    ...costReductionSource,
    id: cardDefId("castability-cost-increase"),
    name: "Cost Increase",
    abilities: [
        {
            kind: "static",
            activeZones: ["battlefield"],
            text: "Your spells and activated abilities cost more.",
            effect: {
                affects: { kind: "matchingPlayers", filter: { kind: "you" } },
                modifications: [
                    { kind: "modifyCost", costOf: "spell", increase: oneGeneric },
                    { kind: "modifyCost", costOf: "activated", increase: oneGeneric },
                ],
            },
        },
    ],
};

const freeAbilitySource: CardDefinition = {
    ...unaffordableAbilitySource,
    id: cardDefId("castability-free-ability"),
    name: "Free Ability Source",
    abilities: [{ ...unaffordableAbility, cost: [] }],
};

function game(definitions: readonly CardDefinition[], aliceDeck: readonly CardDefinition[], bobDeck: readonly CardDefinition[] = [creature]): GameState {
    return createGame(
        [creature, ...definitions],
        [
            { id: alice, deck: aliceDeck.map(({ id }) => id) },
            { id: bob, deck: bobDeck.map(({ id }) => id) },
        ],
    );
}

function atPrecombatMain(state: GameState): GameState {
    return { ...state, turn: { ...state.turn, step: "precombatMain" } };
}

function offersCast(state: GameState, card: ObjectId): boolean {
    return priorityOptions(state, alice).some((option) => option.action.type === "castSpell" && option.action.card === card);
}

function offersActivation(state: GameState, source: ObjectId, abilityRef: AbilityRef): boolean {
    return priorityOptions(state, alice).some(
        (option) => option.action.type === "activateAbility" && option.action.source === source && refKey(option.action.source, option.action.abilityRef) === refKey(source, abilityRef),
    );
}

function canAssignDemands(demands: readonly Demand[], demandIndex = 0, remaining = demands[0]?.count ?? 0, used = new Set<ObjectId>()): boolean {
    if (demandIndex === demands.length) return true;
    const demand = demands[demandIndex];
    if (!demand) return false;
    if (remaining === 0) {
        const nextDemand = demands[demandIndex + 1];
        return canAssignDemands(demands, demandIndex + 1, nextDemand?.count ?? 0, used);
    }

    for (const candidate of demand.candidates) {
        if (used.has(candidate)) continue;
        const nextUsed = new Set(used);
        nextUsed.add(candidate);
        if (canAssignDemands(demands, demandIndex, remaining - 1, nextUsed)) return true;
    }
    return false;
}

describe("castability and activatability options", () => {
    test("safe picks match exhaustive assignment for overlapping demands", () => {
        let state = game([], [creature]);
        const objects: ObjectId[] = [];
        for (let i = 0; i < 4; i++) {
            const [nextState, id] = nextID<ObjectId>(state);
            state = nextState;
            objects.push(id);
        }

        const countPatterns = [
            [1, 1, 1],
            [2, 1, 1],
            [1, 2, 1],
            [1, 1, 2],
        ];
        for (const counts of countPatterns) {
            for (let mask = 0; mask < 1 << (3 * objects.length); mask++) {
                const demands = counts.map(
                    (count, component): Demand => ({
                        component,
                        count,
                        candidates: new Set(objects.filter((_, objectIndex) => mask & (1 << (component * objects.length + objectIndex)))),
                    }),
                );

                for (let component = 0; component < demands.length; component++) {
                    const target = demands[component];
                    if (!target) throw new Error("Missing demand under test");
                    const expected = [...target.candidates].filter((pick) => {
                        const remaining = demands
                            .map((demand) => ({
                                ...demand,
                                candidates: new Set([...demand.candidates].filter((candidate) => candidate !== pick)),
                                count: demand.count - (demand.component === component ? 1 : 0),
                            }))
                            .filter((demand) => demand.count > 0);
                        return canAssignDemands(remaining);
                    });

                    expect(safePicks(demands, component).sort(), `mask ${mask}, counts ${counts}, component ${component}`).toEqual(expected.sort());
                }
            }
        }
    });

    test("offers a creature-only spell only when a creature is on the battlefield", () => {
        const inHand = moveDefinition(game([creature, creatureOnlySpell], [creatureOnlySpell, creature]), alice, creatureOnlySpell, "hand");
        const state = atPrecombatMain(inHand.state);

        expect(offersCast(state, inHand.newId)).toBe(false);

        const creatureOnBattlefield = moveDefinition(state, bob, creature, "battlefield");
        expect(offersCast(creatureOnBattlefield.state, inHand.newId)).toBe(true);
    });

    test("does not offer a creature-only spell when the only opposing creature has hexproof", () => {
        const inHand = moveDefinition(game([hexproofCreature, creatureOnlySpell], [creatureOnlySpell], [hexproofCreature]), alice, creatureOnlySpell, "hand");
        const hexproofOnBattlefield = moveDefinition(inHand.state, bob, hexproofCreature, "battlefield");

        expect(offersCast(atPrecombatMain(hexproofOnBattlefield.state), inHand.newId)).toBe(false);
    });

    test("a static ability prevents casting only spells matching its color restriction", () => {
        let state = game([redSpellRestrictionSource, redSpell, whiteColorSpell], [redSpell, whiteColorSpell], [redSpellRestrictionSource]);
        const redSpellInHand = moveDefinition(state, alice, redSpell, "hand");
        state = redSpellInHand.state;
        const whiteSpellInHand = moveDefinition(state, alice, whiteColorSpell, "hand");
        state = whiteSpellInHand.state;
        const restrictionSource = moveDefinition(state, bob, redSpellRestrictionSource, "battlefield");
        const mainPhase = atPrecombatMain(restrictionSource.state);

        expect(offersCast(mainPhase, redSpellInHand.newId)).toBe(false);
        expect(offersCast(mainPhase, whiteSpellInHand.newId)).toBe(true);
    });

    test("offers an up-to-one-target spell when there are no legal targets", () => {
        const inHand = moveDefinition(game([optionalTargetSpell], [optionalTargetSpell]), alice, optionalTargetSpell, "hand");

        expect(offersCast(atPrecombatMain(inHand.state), inHand.newId)).toBe(true);
    });

    test("does not offer unaffordable spells or abilities", () => {
        let state = game([unaffordableSpell, unaffordableAbilitySource], [unaffordableSpell, unaffordableAbilitySource]);
        const spell = moveDefinition(state, alice, unaffordableSpell, "hand");
        state = spell.state;
        const abilitySource = moveDefinition(state, alice, unaffordableAbilitySource, "battlefield");

        expect(offersCast(atPrecombatMain(abilitySource.state), spell.newId)).toBe(false);
        expect(offersActivation(abilitySource.state, abilitySource.newId, { kind: "printed", index: 0 })).toBe(false);
    });

    test.each([
        ["at", 4, true],
        ["below", 5, false],
        ["above", 3, true],
    ] as const)("checks a payLife cost %s the player's life total", (_relation, lifeCost, expected) => {
        const spellDefinition = payLifeSpell(lifeCost);
        const inHand = moveDefinition(game([spellDefinition], [spellDefinition]), alice, spellDefinition, "hand");
        const playerState = inHand.state.players[alice];
        if (!playerState) throw new Error("Missing Alice's player state");
        const state = atPrecombatMain({
            ...inHand.state,
            players: { ...inHand.state.players, [alice]: { ...playerState, life: 4 } },
        });

        expect(checkCastable(state, alice, inHand.newId).ok).toBe(expected);
    });

    test("does not offer a tap ability when its source is already tapped", () => {
        const sourceDefinition: CardDefinition = { ...creature, abilities: [tapAbility] };
        const source = moveDefinition(game([sourceDefinition], [sourceDefinition]), alice, sourceDefinition, "battlefield");
        const tappedState = {
            ...source.state,
            objects: { ...source.state.objects, [source.newId]: { ...source.state.objects[source.newId]!, tapped: true } },
        };

        expect(checkActivatable(atPrecombatMain(tappedState), alice, source.newId, { kind: "printed", index: 0 }).ok).toBe(false);
    });

    test("does not offer a tap ability to a summoning-sick creature", () => {
        const sourceDefinition: CardDefinition = { ...creature, abilities: [tapAbility] };
        const source = moveDefinition(game([sourceDefinition], [sourceDefinition]), alice, sourceDefinition, "battlefield");

        expect(source.state.objects[source.newId]?.turnEnteredZone).toBe(source.state.turn.number);
        expect(checkActivatable(atPrecombatMain(source.state), alice, source.newId, { kind: "printed", index: 0 }).ok).toBe(false);
    });

    test("does not offer an ability with two tapSelf components", () => {
        const sourceDefinition: CardDefinition = { ...creature, abilities: [doubleTapAbility] };
        const source = moveDefinition(game([sourceDefinition], [sourceDefinition]), alice, sourceDefinition, "battlefield");

        expect(checkActivatable(atPrecombatMain(source.state), alice, source.newId, { kind: "printed", index: 0 }).ok).toBe(false);
    });

    test("does not offer a sacrificeSelf ability after its source leaves the battlefield", () => {
        const sourceDefinition: CardDefinition = { ...creature, abilities: [graveyardSacrificeAbility] };
        const source = moveDefinition(game([sourceDefinition], [sourceDefinition]), alice, sourceDefinition, "graveyard");

        expect(checkActivatable(atPrecombatMain(source.state), alice, source.newId, { kind: "printed", index: 0 }).ok).toBe(false);
    });

    test("does not offer a discard-cost spell when it is its only card in hand", () => {
        const inHand = moveDefinition(game([discardSelfSpell], [discardSelfSpell]), alice, discardSelfSpell, "hand");

        expect(offersCast(atPrecombatMain(inHand.state), inHand.newId)).toBe(false);
    });

    test("offers a discard-cost spell when another card is available and only offers that card", () => {
        let state = game([discardSelfSpell, instant], [discardSelfSpell, instant]);
        const spell = moveDefinition(state, alice, discardSelfSpell, "hand");
        state = spell.state;
        const otherCard = moveDefinition(state, alice, instant, "hand");
        state = atPrecombatMain(otherCard.state);

        expect(offersCast(state, spell.newId)).toBe(true);

        const started = applyAction(state, { type: "castSpell", player: alice, card: spell.newId });
        if (!started.ok || started.state.pending?.kind !== "choose") throw new Error("Expected a discard decision");
        expect(started.state.pending.options.map((option) => option.value)).toEqual([{ kind: "object", id: otherCard.newId }]);
    });

    test("does not offer a spell when its only card could pay a mana source's discard cost", () => {
        let state = game([discardManaAbilitySource, unaffordableSpell], [discardManaAbilitySource, unaffordableSpell]);
        const manaSource = moveDefinition(state, alice, discardManaAbilitySource, "battlefield");
        state = manaSource.state;
        const spell = moveDefinition(state, alice, unaffordableSpell, "hand");

        expect(offersCast(atPrecombatMain(spell.state), spell.newId)).toBe(false);
    });

    test("offers a discard-card ability in hand when the source can discard itself", () => {
        const sourceDefinition: CardDefinition = { ...instant, abilities: [discardCardAbility] };
        const inHand = moveDefinition(game([sourceDefinition], [sourceDefinition]), alice, sourceDefinition, "hand");
        const state = atPrecombatMain(inHand.state);

        expect(offersActivation(state, inHand.newId, { kind: "printed", index: 0 })).toBe(true);

        const started = applyAction(state, {
            type: "activateAbility",
            player: alice,
            source: inHand.newId,
            abilityRef: { kind: "printed", index: 0 },
        });
        if (!started.ok || started.state.pending?.kind !== "choose") throw new Error("Expected a discard decision");
        expect(started.state.pending.options.map((option) => option.value)).toEqual([{ kind: "object", id: inHand.newId }]);

        const selected = submitAnswer(started.state, {
            player: alice,
            decision: started.state.pending.id,
            answer: { kind: "choose", selected: [started.state.pending.options[0]!.id] },
        });
        if (!selected.ok || selected.state.pending?.kind !== "yesNo") throw new Error("Expected activation confirmation");

        const activated = submitAnswer(selected.state, {
            player: alice,
            decision: selected.state.pending.id,
            answer: { kind: "yesNo", value: true },
        });
        if (!activated.ok) throw new Error(activated.error);
        expect(activated.events).toContainEqual(expect.objectContaining({ type: "cardDiscarded", card: inHand.newId }));
        expect(activated.state.stack.at(-1)).toMatchObject({ kind: "ability", source: inHand.newId });
    });

    test("does not offer a discard-another-card ability in hand when the source is the only card", () => {
        const sourceDefinition: CardDefinition = { ...instant, abilities: [discardAnotherCardAbility] };
        const inHand = moveDefinition(game([sourceDefinition], [sourceDefinition]), alice, sourceDefinition, "hand");

        expect(offersActivation(atPrecombatMain(inHand.state), inHand.newId, { kind: "printed", index: 0 })).toBe(false);
    });

    test("checks a target-count life cost when evaluating castability", () => {
        const inHand = moveDefinition(game([targetCountLifeSpell], [targetCountLifeSpell]), alice, targetCountLifeSpell, "hand");
        const playerState = inHand.state.players[alice];
        if (!playerState) throw new Error("Missing Alice's player state");
        const state = atPrecombatMain({
            ...inHand.state,
            players: { ...inHand.state.players, [alice]: { ...playerState, life: 0 } },
        });

        expect(checkCastable(state, alice, inHand.newId).ok).toBe(false);
    });

    test("offers only picks that preserve mixed discard and sacrifice costs", () => {
        let state = game([mixedCostSpell, artifactCreature, creature, instant], [mixedCostSpell, artifactCreature, creature, instant]);
        const spell = moveDefinition(state, alice, mixedCostSpell, "hand");
        state = spell.state;
        const artifactCreatureOnBattlefield = moveDefinition(state, alice, artifactCreature, "battlefield");
        state = artifactCreatureOnBattlefield.state;
        const creatureOnBattlefield = moveDefinition(state, alice, creature, "battlefield");
        state = creatureOnBattlefield.state;
        const cardToDiscard = moveDefinition(state, alice, instant, "hand");
        state = atPrecombatMain(cardToDiscard.state);

        const started = applyAction(state, { type: "castSpell", player: alice, card: spell.newId });
        if (!started.ok || started.state.pending?.kind !== "choose") throw new Error("Expected a discard decision");
        expect(started.state.pending.options.map((option) => option.value)).toEqual([{ kind: "object", id: cardToDiscard.newId }]);

        const selectedDiscard = submitAnswer(started.state, {
            player: alice,
            decision: started.state.pending.id,
            answer: { kind: "choose", selected: [`object:${cardToDiscard.newId}`] },
        });
        if (!selectedDiscard.ok || selectedDiscard.state.pending?.kind !== "choose") throw new Error("Expected a creature sacrifice decision");
        expect(selectedDiscard.state.pending.options.map((option) => option.value)).toContainEqual({ kind: "object", id: creatureOnBattlefield.newId });
        expect(selectedDiscard.state.pending.options.map((option) => option.value)).not.toContainEqual({
            kind: "object",
            id: artifactCreatureOnBattlefield.newId,
        });

        const selectedCreature = submitAnswer(selectedDiscard.state, {
            player: alice,
            decision: selectedDiscard.state.pending.id,
            answer: { kind: "choose", selected: [`object:${creatureOnBattlefield.newId}`] },
        });
        if (!selectedCreature.ok || selectedCreature.state.pending?.kind !== "choose") throw new Error("Expected an artifact sacrifice decision");
        expect(selectedCreature.state.pending.options.map((option) => option.value)).toEqual([{ kind: "object", id: artifactCreatureOnBattlefield.newId }]);
    });

    test("offers spells and activated abilities made affordable by cost-reduction abilities", () => {
        let state = game([costReductionSource, unaffordableSpell, unaffordableAbilitySource], [costReductionSource, unaffordableSpell, unaffordableAbilitySource]);
        const spell = moveDefinition(state, alice, unaffordableSpell, "hand");
        state = spell.state;
        const abilitySource = moveDefinition(state, alice, unaffordableAbilitySource, "battlefield");
        state = abilitySource.state;

        expect(offersCast(atPrecombatMain(state), spell.newId)).toBe(false);
        expect(offersActivation(state, abilitySource.newId, { kind: "printed", index: 0 })).toBe(false);

        const reducer = moveDefinition(state, alice, costReductionSource, "battlefield");

        expect(offersCast(atPrecombatMain(reducer.state), spell.newId)).toBe(true);
        expect(offersActivation(reducer.state, abilitySource.newId, { kind: "printed", index: 0 })).toBe(true);
    });

    test("does not offer spells and activated abilities made unaffordable by cost-increasing abilities", () => {
        let state = game([costIncreaseSource, instant, freeAbilitySource], [costIncreaseSource, instant, freeAbilitySource]);
        const spell = moveDefinition(state, alice, instant, "hand");
        state = spell.state;
        const abilitySource = moveDefinition(state, alice, freeAbilitySource, "battlefield");
        state = abilitySource.state;

        expect(offersCast(atPrecombatMain(state), spell.newId)).toBe(true);
        expect(offersActivation(state, abilitySource.newId, { kind: "printed", index: 0 })).toBe(true);

        const increaser = moveDefinition(state, alice, costIncreaseSource, "battlefield");

        expect(offersCast(atPrecombatMain(increaser.state), spell.newId)).toBe(false);
        expect(offersActivation(increaser.state, abilitySource.newId, { kind: "printed", index: 0 })).toBe(false);
    });

    test("offers instants but not sorceries during combat or while the stack is non-empty", () => {
        let state = game([sorcery, instant, stackSpell], [sorcery, instant, stackSpell]);
        const sorceryInHand = moveDefinition(state, alice, sorcery, "hand");
        state = sorceryInHand.state;
        const instantInHand = moveDefinition(state, alice, instant, "hand");
        state = instantInHand.state;
        const spellOnStack = moveDefinition(state, alice, stackSpell, "stack");
        const stackCharacteristics = spellOnStack.state.definitions[stackSpell.id]!;
        const stackState: GameState = {
            ...spellOnStack.state,
            stack: [
                {
                    kind: "spell",
                    id: spellOnStack.state.nextId as StackId,
                    controller: alice,
                    source: spellOnStack.newId,
                    targets: [],
                    ability: stackCharacteristics.abilities.find((ability): ability is AbilityOfKind<"spell"> => ability.kind === "spell")!,
                    bindings: {},
                },
            ],
        };
        const combatState = {
            ...atPrecombatMain(state),
            turn: { ...state.turn, step: "beginningOfCombat" as const },
        };

        expect(offersCast(combatState, sorceryInHand.newId)).toBe(false);
        expect(offersCast(combatState, instantInHand.newId)).toBe(true);
        expect(offersCast(atPrecombatMain(stackState), sorceryInHand.newId)).toBe(false);
        expect(offersCast(atPrecombatMain(stackState), instantInHand.newId)).toBe(true);
    });

    test("does not offer an ability whose only mana source is its own tapped source", () => {
        const state = game([sharedSourceAbilities], [sharedSourceAbilities]);
        const source = moveDefinition(state, alice, sharedSourceAbilities, "battlefield");

        expect(offersActivation(source.state, source.newId, { kind: "printed", index: 0 })).toBe(false);
    });

    test("considers each decision when checking whether a mana ability can pay a spell cost", () => {
        let state = game([multipleChoiceManaSource, redBlackSpell, whiteSpell], [multipleChoiceManaSource, redBlackSpell, whiteSpell]);
        const source = moveDefinition(state, alice, multipleChoiceManaSource, "battlefield");
        state = source.state;
        const payableSpell = moveDefinition(state, alice, redBlackSpell, "hand");
        state = payableSpell.state;
        const unpayableSpell = moveDefinition(state, alice, whiteSpell, "hand");

        expect(offersCast(atPrecombatMain(unpayableSpell.state), payableSpell.newId)).toBe(true);
        expect(offersCast(atPrecombatMain(unpayableSpell.state), unpayableSpell.newId)).toBe(false);
    });

    test("considers a land's mana ability when tapping it prompts for a replacement choice", () => {
        let state = game(
            [replacementChoiceLand, plainManaLand, firstDrawReplacement, secondDrawReplacement, twoManaSpell],
            [replacementChoiceLand, plainManaLand, firstDrawReplacement, secondDrawReplacement, twoManaSpell],
        );
        const replacementLand = moveDefinition(state, alice, replacementChoiceLand, "battlefield");
        state = replacementLand.state;
        const otherLand = moveDefinition(state, alice, plainManaLand, "battlefield");
        state = otherLand.state;
        const firstReplacement = moveDefinition(state, alice, firstDrawReplacement, "battlefield");
        state = firstReplacement.state;
        const secondReplacement = moveDefinition(state, alice, secondDrawReplacement, "battlefield");
        state = secondReplacement.state;
        const spell = moveDefinition(state, alice, twoManaSpell, "hand");

        const activated = applyAction(atPrecombatMain(spell.state), {
            type: "activateAbility",
            player: alice,
            source: replacementLand.newId,
            abilityRef: { kind: "printed", index: 0 },
        });
        expect(activated).toMatchObject({ ok: true });
        if (!activated.ok) throw new Error(activated.error);
        expect(activated.state.pending).toMatchObject({ kind: "choose", then: { kind: "chooseReplacementEffect" } });
        expect(activated.state.pending?.kind === "choose" ? activated.state.pending.options : []).toHaveLength(2);

        expect(offersCast(atPrecombatMain(spell.state), spell.newId)).toBe(true);
    });

    test("considers a land's mana ability when tapping it prompts for an optional replacement", () => {
        let state = game([replacementChoiceLand, plainManaLand, optionalDrawReplacement, twoManaSpell], [replacementChoiceLand, plainManaLand, optionalDrawReplacement, twoManaSpell]);
        const replacementLand = moveDefinition(state, alice, replacementChoiceLand, "battlefield");
        state = replacementLand.state;
        const otherLand = moveDefinition(state, alice, plainManaLand, "battlefield");
        state = otherLand.state;
        const replacement = moveDefinition(state, alice, optionalDrawReplacement, "battlefield");
        state = replacement.state;
        const spell = moveDefinition(state, alice, twoManaSpell, "hand");

        const activated = applyAction(atPrecombatMain(spell.state), {
            type: "activateAbility",
            player: alice,
            source: replacementLand.newId,
            abilityRef: { kind: "printed", index: 0 },
        });
        expect(activated).toMatchObject({ ok: true });
        if (!activated.ok) throw new Error(activated.error);
        expect(activated.state.pending).toMatchObject({ kind: "yesNo", then: { kind: "optionalReplacementEffect" } });

        expect(offersCast(atPrecombatMain(spell.state), spell.newId)).toBe(true);
    });

    test("considers a land's mana ability when a replacement's instead effect prompts for a choice", () => {
        let state = game([replacementChoiceLand, plainManaLand, decisionDrawReplacement, twoManaSpell], [replacementChoiceLand, plainManaLand, decisionDrawReplacement, twoManaSpell]);
        const replacementLand = moveDefinition(state, alice, replacementChoiceLand, "battlefield");
        state = replacementLand.state;
        const otherLand = moveDefinition(state, alice, plainManaLand, "battlefield");
        state = otherLand.state;
        const replacement = moveDefinition(state, alice, decisionDrawReplacement, "battlefield");
        state = replacement.state;
        const spell = moveDefinition(state, alice, twoManaSpell, "hand");

        const activated = applyAction(atPrecombatMain(spell.state), {
            type: "activateAbility",
            player: alice,
            source: replacementLand.newId,
            abilityRef: { kind: "printed", index: 0 },
        });
        expect(activated).toMatchObject({ ok: true });
        if (!activated.ok) throw new Error(activated.error);
        expect(activated.state.pending).toMatchObject({ kind: "choose", then: { kind: "resolveReplacementEffect" } });

        expect(offersCast(atPrecombatMain(spell.state), spell.newId)).toBe(true);
    });

    test("a creature entering this turn can use a tap ability only if it has haste", () => {
        const state = game([sharedSourceAbilities, hastyTapAbilitySource], [sharedSourceAbilities, hastyTapAbilitySource]);
        const withoutHaste = moveDefinition(state, alice, sharedSourceAbilities, "battlefield");
        const withHaste = moveDefinition(withoutHaste.state, alice, hastyTapAbilitySource, "battlefield");

        expect(withoutHaste.state.objects[withoutHaste.newId]?.turnEnteredZone).toBe(withoutHaste.state.turn.number);
        expect(withHaste.state.objects[withHaste.newId]?.turnEnteredZone).toBe(withHaste.state.turn.number);
        expect(offersActivation(withoutHaste.state, withoutHaste.newId, { kind: "printed", index: 1 })).toBe(false);
        expect(offersActivation(withHaste.state, withHaste.newId, { kind: "printed", index: 1 })).toBe(true);
    });

    test("returns a failure instead of throwing when directly casting an unavailable spell", () => {
        const inHand = moveDefinition(game([creatureOnlySpell], [creatureOnlySpell]), alice, creatureOnlySpell, "hand");
        const state = atPrecombatMain(inHand.state);

        let result: ReturnType<typeof applyAction> | undefined;
        expect(() => {
            result = applyAction(state, { type: "castSpell", player: alice, card: inHand.newId });
        }).not.toThrow();
        expect(result).toMatchObject({ ok: false });
    });

    test("runs state-based actions after casting and before the opponent receives priority", () => {
        let state = game([instant], [instant, creature]);
        const spell = moveDefinition(state, alice, instant, "hand");
        state = spell.state;
        const damagedCreature = moveDefinition(state, bob, creature, "battlefield");
        state = {
            ...atPrecombatMain(damagedCreature.state),
            objects: {
                ...damagedCreature.state.objects,
                [damagedCreature.newId]: {
                    ...damagedCreature.state.objects[damagedCreature.newId]!,
                    damage: 2,
                },
            },
        };

        const startCast = applyAction(state, { type: "castSpell", player: alice, card: spell.newId });
        if (!startCast.ok || startCast.state.pending?.kind !== "yesNo") {
            throw new Error("Expected the spell payment decision");
        }
        const committed = submitAnswer(startCast.state, {
            player: alice,
            decision: startCast.state.pending.id,
            answer: { kind: "yesNo", value: true },
        });
        if (!committed.ok) throw new Error(committed.error);

        expect(committed.state.objects[damagedCreature.newId]).toBeUndefined();
        const creatureMoved = committed.events.find((event) => event.type === "cardMoved" && event.oldId === damagedCreature.newId);
        expect(creatureMoved).toMatchObject({ type: "cardMoved", from: "battlefield" });
        if (creatureMoved?.type !== "cardMoved") throw new Error("Expected the lethal creature to move");
        expect(committed.state.players[bob]?.graveyard).toContain(creatureMoved.newId);

        const passed = applyAction(committed.state, { type: "passPriority", player: alice });
        if (!passed.ok) throw new Error(passed.error);
        expect(passed.state.priority?.holder).toBe(bob);
        expect(passed.state.pending).toMatchObject({ kind: "priority", player: bob });
        expect(passed.state.objects[damagedCreature.newId]).toBeUndefined();
    });
});
