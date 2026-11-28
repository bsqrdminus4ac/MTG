import { describe, expect, test } from "vitest";
import type { AbilityOfKind } from "../../src/model/abilities";
import type { CardDefinition } from "../../src/model/cardDefinition";
import type { PlayerMatch, PlayerRulesModification } from "../../src/model/continuous";
import { cardDefId, nextID, playerId, type StackId } from "../../src/model/ids";
import type { GameState } from "../../src/model/state";
import { calculateFinalCost } from "../../src/rules/costs";
import { expireEffects } from "../../src/rules/continuousEffects";
import { beginResolution } from "../../src/flow/resolution";
import { createGame } from "../../src/setup";
import { moveDefinition } from "../helpers";
import { moveObject } from "../../src/model/zones";

const alice = playerId("alice");
const bob = playerId("bob");

const instant: CardDefinition = {
    id: cardDefId("cost-modifier-instant"),
    name: "Cost Modifier Instant",
    cost: [{ kind: "mana", cost: { generic: 2, pips: ["R"] } }],
    colors: [],
    supertypes: [],
    types: ["Instant"],
    subtypes: [],
    power: null,
    toughness: null,
    abilities: [{ kind: "spell", targets: [], effects: [], text: "" }],
};

const creatureSpell: CardDefinition = {
    ...instant,
    id: cardDefId("cost-modifier-creature-spell"),
    name: "Cost Modifier Creature Spell",
    types: ["Creature"],
    subtypes: ["Test"],
    power: 1,
    toughness: 1,
};

const blueSpell: CardDefinition = {
    ...instant,
    id: cardDefId("cost-modifier-blue-spell"),
    name: "Cost Modifier Blue Spell",
    cost: [{ kind: "mana", cost: { generic: 2, pips: ["U"] } }],
};

function costModifierSource(
    id: string,
    name: string,
    modifications: readonly Extract<PlayerRulesModification, { kind: "modifyCost" }>[],
    affects: PlayerMatch = { kind: "matchingPlayers", filter: { kind: "you" } },
): CardDefinition {
    return {
        id: cardDefId(id),
        name,
        cost: null,
        colors: [],
        supertypes: [],
        types: ["Enchantment"],
        subtypes: [],
        power: null,
        toughness: null,
        abilities: [
            {
                kind: "static",
                activeZones: ["battlefield"],
                text: "",
                effect: { affects, modifications: [...modifications] },
            },
        ],
    };
}

function game(definitions: readonly CardDefinition[]): GameState {
    return createGame(definitions, [
        { id: alice, deck: definitions.flatMap(({ id }) => [id, id, id, id]) },
        { id: bob, deck: definitions.flatMap(({ id }) => [id, id, id, id]) },
    ]);
}

function getCost(result: ReturnType<typeof calculateFinalCost>) {
    if (!result.ok) throw new Error(result.error);
    return result.value;
}

function putOnBattlefield(state: GameState, player: typeof alice | typeof bob, definition: CardDefinition): GameState {
    return moveDefinition(state, player, definition, "battlefield").state;
}

function calculateSpellCost(state: GameState, player: typeof alice | typeof bob, spellDefinition: CardDefinition = instant) {
    const spell = moveDefinition(state, player, spellDefinition, "hand");
    const ability = spellDefinition.abilities.find((candidate): candidate is AbilityOfKind<"spell"> => candidate.kind === "spell");
    if (!ability) throw new Error("Expected spell definition to have a spell ability");
    return getCost(calculateFinalCost(spell.state, { source: spell.newId, controller: player, bindings: {} }, ability));
}

const activatedAbility = (isManaAbility = false): AbilityOfKind<"activated"> => ({
    kind: "activated",
    cost: [{ kind: "mana", cost: { generic: 2, pips: [] } }],
    isManaAbility,
    targets: [],
    effects: [],
    activateableZones: ["battlefield"],
    timingRestriction: "instantSpeed",
    text: "",
});

function calculateActivatedCost(
    state: GameState,
    source: ReturnType<typeof moveDefinition>["newId"],
    ability: AbilityOfKind<"activated">,
    player: typeof alice | typeof bob = alice,
) {
    return getCost(calculateFinalCost(state, { source, controller: player, bindings: {} }, ability));
}

describe("cost modifiers", () => {
    test("increases apply before reductions regardless of effect order", () => {
        const increase = { kind: "modifyCost", costOf: "spell", increase: { generic: 2, pips: [] } } as const;
        const reduction = { kind: "modifyCost", costOf: "spell", reduce: { generic: 3, pips: [] } } as const;
        const firstOrder = costModifierSource("cost-order-a", "Order A", [increase, reduction]);
        const secondOrder = costModifierSource("cost-order-b", "Order B", [reduction, increase]);

        for (const modifier of [firstOrder, secondOrder]) {
            let state = game([modifier, instant]);
            state = putOnBattlefield(state, alice, modifier);
            expect(calculateSpellCost(state, alice).mana).toEqual({ generic: 1, pips: ["R"] });
        }
    });

    test("generic reductions stop at zero", () => {
        const reducer = costModifierSource("cost-generic-reducer", "Generic Reducer", [
            { kind: "modifyCost", costOf: "spell", reduce: { generic: 4, pips: [] } },
        ]);
        let state = game([reducer, instant, creatureSpell]);
        state = putOnBattlefield(state, alice, reducer);

        expect(calculateSpellCost(state, alice).mana).toEqual({ generic: 0, pips: ["R"] });
    });

    test("colored reductions remove one matching pip and do nothing when there is no match", () => {
        const reducer = costModifierSource("cost-red-reducer", "Red Reducer", [
            { kind: "modifyCost", costOf: "spell", reduce: { generic: 0, pips: ["R"] } },
        ]);
        let state = game([reducer, instant, blueSpell]);
        state = putOnBattlefield(state, alice, reducer);

        expect(calculateSpellCost(state, alice).mana).toEqual({ generic: 2, pips: [] });
        expect(calculateSpellCost(state, alice, blueSpell).mana).toEqual({ generic: 2, pips: ["U"] });
    });

    test("costOf separates spell and activated ability modifications", () => {
        const spellReducer = costModifierSource("spell-only-reducer", "Spell-Only Reducer", [
            { kind: "modifyCost", costOf: "spell", reduce: { generic: 1, pips: [] } },
        ]);
        const abilityReducer = costModifierSource("ability-only-reducer", "Ability-Only Reducer", [
            { kind: "modifyCost", costOf: "activated", reduce: { generic: 1, pips: [] } },
        ]);
        let state = game([spellReducer, abilityReducer, instant, creatureSpell]);
        state = putOnBattlefield(state, alice, spellReducer);
        state = putOnBattlefield(state, alice, abilityReducer);
        const abilitySource = moveDefinition(state, alice, creatureSpell, "battlefield");
        state = abilitySource.state;

        expect(calculateSpellCost(state, alice).mana).toEqual({ generic: 1, pips: ["R"] });
        expect(calculateActivatedCost(state, abilitySource.newId, activatedAbility()).mana).toEqual({ generic: 1, pips: [] });
    });

    test("what predicates and affected-player filters scope modifications and list matching sources", () => {
        const instantSource = costModifierSource(
            "instant-only-reducer",
            "Instant-Only Reducer",
            [{ kind: "modifyCost", costOf: "spell", what: { kind: "hasType", type: "Instant" }, reduce: { generic: 1, pips: [] } }],
        );
        const opponentSource = costModifierSource(
            "opponent-reducer",
            "Opponent Reducer",
            [{ kind: "modifyCost", costOf: "spell", reduce: { generic: 1, pips: [] } }],
            { kind: "matchingPlayers", filter: { kind: "opponent" } },
        );
        const wrongTypeSource = costModifierSource(
            "creature-only-reducer",
            "Creature-Only Reducer",
            [{ kind: "modifyCost", costOf: "spell", what: { kind: "hasType", type: "Creature" }, reduce: { generic: 1, pips: [] } }],
        );
        let state = game([instantSource, opponentSource, wrongTypeSource, instant]);
        state = putOnBattlefield(state, alice, instantSource);
        state = putOnBattlefield(state, alice, opponentSource);
        state = putOnBattlefield(state, alice, wrongTypeSource);

        const aliceCost = calculateSpellCost(state, alice);
        expect(aliceCost.mana).toEqual({ generic: 1, pips: ["R"] });
        expect(aliceCost.changes).toEqual([{ source: state.battlefield[0], sourceName: "Instant-Only Reducer" }]);
        expect(calculateSpellCost(state, bob).mana).toEqual({ generic: 1, pips: ["R"] });
    });

    test("includes mana abilities only when includeManaAbilities is enabled", () => {
        const reducer = costModifierSource("activated-reducer", "Activated Reducer", [
            { kind: "modifyCost", costOf: "activated", reduce: { generic: 1, pips: [] } },
        ]);
        const manaReducer = costModifierSource("mana-activated-reducer", "Mana Activated Reducer", [
            { kind: "modifyCost", costOf: "activated", reduce: { generic: 1, pips: [] }, includeManaAbilities: true },
        ]);
        let state = game([reducer, manaReducer, creatureSpell]);
        state = putOnBattlefield(state, alice, reducer);
        state = putOnBattlefield(state, alice, manaReducer);
        const abilitySource = moveDefinition(state, alice, creatureSpell, "battlefield");
        state = abilitySource.state;

        expect(calculateActivatedCost(state, abilitySource.newId, activatedAbility()).mana).toEqual({ generic: 0, pips: [] });
        expect(calculateActivatedCost(state, abilitySource.newId, activatedAbility(true)).mana).toEqual({ generic: 1, pips: [] });
    });

    test("a Mana Bargain-style until-end-of-turn effect applies and expires", () => {
        const bargain: CardDefinition = {
            id: cardDefId("mana-bargain-cost-test"),
            name: "Mana Bargain",
            cost: null,
            colors: [],
            supertypes: [],
            types: ["Instant"],
            subtypes: [],
            power: null,
            toughness: null,
            abilities: [
                {
                    kind: "spell",
                    targets: [],
                    effects: [
                        {
                            kind: "applyContinuousEffect",
                            template: {
                                duration: "untilEndOfTurn",
                                affects: { kind: "matchingPlayers", filter: { kind: "you" } },
                                modifications: [{ kind: "modifyCost", costOf: "spell", reduce: { generic: 1, pips: [] } }],
                            },
                        },
                    ],
                    text: "",
                },
            ],
        };
        let state = game([bargain, instant]);
        const bargainCard = moveDefinition(state, alice, bargain, "hand");
        const moved = moveObject(bargainCard.state, bargainCard.newId, "stack");
        if (!moved) throw new Error("Expected to move Mana Bargain to the stack");
        const [idState, stackId] = nextID<StackId>(moved.state);
        const spell = bargain.abilities[0];
        if (!spell || spell.kind !== "spell") throw new Error("Expected Mana Bargain to have a spell ability");
        state = {
            ...idState,
            priority: null,
            stack: [...idState.stack, { kind: "spell", id: stackId, source: moved.newId, controller: alice, targets: [], ability: spell, bindings: {} }],
        };

        const resolved = beginResolution(state);
        if (!resolved.ok) throw new Error(resolved.error);
        expect(calculateSpellCost(resolved.state, alice).mana).toEqual({ generic: 1, pips: ["R"] });
        expect(calculateSpellCost(resolved.state, bob).mana).toEqual({ generic: 2, pips: ["R"] });

        const afterCleanup = expireEffects(resolved.state, "untilEndOfTurn");
        if (!afterCleanup.ok) throw new Error(afterCleanup.error);
        expect(calculateSpellCost(afterCleanup.state, alice).mana).toEqual({ generic: 2, pips: ["R"] });
    });

    test("a floor of two with a colored pip raises total mana value to two", () => {
        const floor = costModifierSource("colored-pip-floor", "Colored Pip Floor", [
            { kind: "modifyCost", costOf: "spell", manaCostFloor: 2 },
        ]);
        const redSpell: CardDefinition = { ...instant, id: cardDefId("red-pip-spell"), cost: [{ kind: "mana", cost: { generic: 0, pips: ["R"] } }] };
        let state = game([floor, redSpell]);
        state = putOnBattlefield(state, alice, floor);

        expect(calculateSpellCost(state, alice, redSpell).mana).toEqual({ generic: 1, pips: ["R"] });
    });

    test("uses the maximum of two mana cost floors", () => {
        const lowerFloor = costModifierSource("floor-one", "Floor One", [{ kind: "modifyCost", costOf: "spell", manaCostFloor: 1 }]);
        const higherFloor = costModifierSource("floor-three", "Floor Three", [{ kind: "modifyCost", costOf: "spell", manaCostFloor: 3 }]);
        let state = game([lowerFloor, higherFloor, instant]);
        state = putOnBattlefield(state, alice, lowerFloor);
        state = putOnBattlefield(state, alice, higherFloor);

        expect(calculateSpellCost(state, alice).mana).toEqual({ generic: 2, pips: ["R"] });
    });

    test("a mana cost floor does not create a mana cost where none exists", () => {
        const floor = costModifierSource("no-cost-floor", "No-Cost Floor", [{ kind: "modifyCost", costOf: "activated", manaCostFloor: 2 }]);
        const noManaCostAbility: AbilityOfKind<"activated"> = { ...activatedAbility(), cost: [{ kind: "tapSelf" }] };
        let state = game([floor, creatureSpell]);
        state = putOnBattlefield(state, alice, floor);
        const abilitySource = moveDefinition(state, alice, creatureSpell, "battlefield");

        expect(calculateActivatedCost(state, abilitySource.newId, noManaCostAbility).mana).toBeNull();
    });

    test("a floor of zero leaves the cost unchanged", () => {
        const floor = costModifierSource("zero-floor", "Zero Floor", [{ kind: "modifyCost", costOf: "spell", manaCostFloor: 0 }]);
        let state = game([floor, instant]);
        state = putOnBattlefield(state, alice, floor);

        expect(calculateSpellCost(state, alice).mana).toEqual({ generic: 2, pips: ["R"] });
    });

    test("addComponents stacks with printed additional costs and resolves optional components", () => {
        const additionalCosts = costModifierSource("stacked-additional-cost", "Stacked Additional Cost", [
            {
                kind: "modifyCost",
                costOf: "spell",
                addComponents: [
                    { kind: "payLife", amount: 2 },
                    { kind: "optional", bindAs: "extra", prompt: "Pay extra?", cost: [{ kind: "payLife", amount: 3 }] },
                ],
            },
        ]);
        const printedAdditionalCost: CardDefinition = {
            ...instant,
            id: cardDefId("printed-additional-cost"),
            cost: [{ kind: "mana", cost: { generic: 2, pips: ["R"] } }, { kind: "payLife", amount: 1 }],
        };
        let state = game([additionalCosts, printedAdditionalCost]);
        state = putOnBattlefield(state, alice, additionalCosts);
        const spellObject = moveDefinition(state, alice, printedAdditionalCost, "hand");
        const spell = printedAdditionalCost.abilities[0];
        if (!spell || spell.kind !== "spell") throw new Error("Expected spell ability");

        const withOptional = getCost(
            calculateFinalCost(spellObject.state, { source: spellObject.newId, controller: alice, bindings: { extra: true } }, spell),
        );
        const withoutOptional = getCost(
            calculateFinalCost(spellObject.state, { source: spellObject.newId, controller: alice, bindings: { extra: false } }, spell),
        );

        expect(withOptional.components).toEqual([
            { kind: "payLife", amount: 1 },
            { kind: "payLife", amount: 2 },
            { kind: "payLife", amount: 3 },
        ]);
        expect(withoutOptional.components).toEqual([
            { kind: "payLife", amount: 1 },
            { kind: "payLife", amount: 2 },
        ]);
    });
});
