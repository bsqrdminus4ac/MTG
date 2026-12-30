import { describe, expect, test } from "vitest";
import { applyAction, submitAnswer } from "../../src/engine";
import { payCastingCost } from "../../src/flow/casting";
import { beginResolution } from "../../src/flow/resolution";
import type { AbilityOfKind } from "../../src/model/abilities";
import type { CardDefinition } from "../../src/model/characteristics";
import type { Cost } from "../../src/model/costs";
import type { Choice } from "../../src/model/decisions";
import type { TargetSpec } from "../../src/model/effects";
import { cardDefId, playerId, type ObjectId } from "../../src/model/ids";
import type { GameState } from "../../src/model/state";
import { createGame } from "../../src/setup";
import { moveDefinition, moveObjectForTest as moveObject } from "../helpers";

const alice = playerId("alice");
const bob = playerId("bob");
const freeMana = { kind: "mana", cost: { generic: 0, pips: [] } } as const;

function spell(
    id: string,
    name: string,
    cost: Cost,
    targets: TargetSpec[] = [],
    effects: AbilityOfKind<"spell">["effects"] = [],
): CardDefinition {
    return {
        id: cardDefId(id),
        name,
        cost,
        colors: [],
        supertypes: [],
        types: ["Instant"],
        subtypes: [],
        power: null,
        toughness: null,
        abilities: [{ kind: "spell", targets, effects, text: "" }],
    };
}

function createTestGame(definitions: readonly CardDefinition[], aliceDeck = definitions.map((d) => d.id), bobDeck: CardDefinition["id"][] = []): GameState {
    return createGame(
        [...definitions],
        [
            { id: alice, deck: aliceDeck },
            { id: bob, deck: bobDeck },
        ],
    );
}

function answerChoose(state: GameState, choices: readonly Choice[]) {
    const decision = state.pending;
    if (!decision || decision.kind !== "choose") throw new Error("Expected a choose decision");
    return submitAnswer(state, {
        player: decision.player,
        decision: decision.id,
        answer: { kind: "choose", selected: choices.map((choice) => choice.id) },
    });
}

function answerYesNo(state: GameState, value: boolean) {
    const decision = state.pending;
    if (!decision || decision.kind !== "yesNo") throw new Error("Expected a yes/no decision");
    return submitAnswer(state, {
        player: decision.player,
        decision: decision.id,
        answer: { kind: "yesNo", value },
    });
}

function chooseObject(state: GameState, id: ObjectId): Choice {
    const decision = state.pending;
    if (!decision || decision.kind !== "choose") throw new Error("Expected a choose decision");
    const choice = decision.options.find((option) => option.value.kind === "object" && option.value.id === id);
    if (!choice) throw new Error(`Object ${id} is not a legal option`);
    return choice;
}

function choosePlayer(state: GameState, id: typeof alice | typeof bob): Choice {
    const decision = state.pending;
    if (!decision || decision.kind !== "choose") throw new Error("Expected a choose decision");
    const choice = decision.options.find((option) => option.value.kind === "player" && option.value.id === id);
    if (!choice) throw new Error(`Player ${id} is not a legal option`);
    return choice;
}

function resolveSpell(state: GameState) {
    const result = beginResolution(state);
    if (!result.ok) throw new Error(result.error);
    return result;
}

const creature: CardDefinition = {
    id: cardDefId("casting-test-creature"),
    name: "Casting Test Creature",
    cost: [freeMana],
    colors: [],
    supertypes: [],
    types: ["Creature"],
    subtypes: [],
    power: 1,
    toughness: 1,
    abilities: [],
};

const artifact: CardDefinition = {
    id: cardDefId("casting-test-artifact"),
    name: "Casting Test Artifact",
    cost: [freeMana],
    colors: [],
    supertypes: [],
    types: ["Artifact"],
    subtypes: [],
    power: null,
    toughness: null,
    abilities: [],
};

const diesWatcher: CardDefinition = {
    ...creature,
    id: cardDefId("casting-dies-watcher"),
    name: "Dies Watcher",
    types: ["Creature"],
    power: 1,
    toughness: 1,
    abilities: [
        {
            kind: "triggered",
            trigger: {
                event: "cardMoved",
                when: { kind: "cardMoved", object: { kind: "isSource" }, from: "battlefield", to: "graveyard" },
            },
            triggerableZones: ["battlefield"],
            targets: [],
            effects: [{ kind: "gainLife", who: { kind: "player", who: "controller" }, amount: 1 }],
            text: "",
        },
    ],
};

const sacrificeOutletSpell = spell("casting-sacrifice-outlet", "Sacrifice Outlet Test", [
    freeMana,
    { kind: "sacrifice", amount: 1, what: { kind: "hasType", type: "Creature" } },
]);

function exileCreatureReplacement(id: string): CardDefinition {
    return {
        ...creature,
        id: cardDefId(id),
        name: "Exile Creature Replacement",
        types: ["Enchantment"],
        power: null,
        toughness: null,
        abilities: [
            {
                kind: "static",
                activeZones: ["battlefield"],
                effect: {
                    affects: { kind: "matchingObjects", filter: { kind: "hasType", type: "Creature" }, zones: ["battlefield"] },
                    modifications: [
                        {
                            kind: "replace",
                            when: { kind: "zoneChange", from: "battlefield", to: "graveyard" },
                            action: { kind: "changeDestination", to: "exile" },
                            description: "Exile a creature instead of putting it into a graveyard.",
                        },
                    ],
                },
                text: "",
            },
        ],
    };
}

const firstExileReplacement = exileCreatureReplacement("casting-first-exile-replacement");
const secondExileReplacement = exileCreatureReplacement("casting-second-exile-replacement");

function exileDiscardReplacement(id: string): CardDefinition {
    return {
        ...artifact,
        id: cardDefId(id),
        name: `Discard Replacement ${id}`,
        types: ["Enchantment"],
        power: null,
        toughness: null,
        abilities: [
            {
                kind: "static",
                activeZones: ["battlefield"],
                effect: {
                    affects: { kind: "matchingObjects", filter: { kind: "hasType", type: "Artifact" } },
                    modifications: [
                        {
                            kind: "replace",
                            when: { kind: "zoneChange", from: "hand", to: "graveyard", cause: ["discard"] },
                            action: { kind: "changeDestination", to: "exile" },
                            description: "Exile an artifact discarded this way instead.",
                        },
                    ],
                },
                text: "If an artifact would be discarded, exile it instead.",
            },
        ],
    };
}

const firstDiscardExileReplacement = exileDiscardReplacement("casting-first-discard-exile-replacement");
const secondDiscardExileReplacement = exileDiscardReplacement("casting-second-discard-exile-replacement");

const pitchBolt = spell(
    "casting-pitch-bolt",
    "Pitch Bolt",
    [
        { kind: "mana", cost: { generic: 0, pips: ["R"] } },
        { kind: "optional", bindAs: "kicker", prompt: "Discard a card?", cost: [{ kind: "discard", amount: 1 }] },
    ],
    [{ filter: { kind: "player", filter: { kind: "anyPlayer" } }, minCount: 1, maxCount: 1 }],
    [
        {
            kind: "if",
            condition: { kind: "flag", name: "kicker" },
            then: [{ kind: "damage", amount: 4, to: { kind: "target", spec: 0 } }],
            else: [{ kind: "damage", amount: 2, to: { kind: "target", spec: 0 } }],
        },
    ],
);

const unaffordableOptionalSpell = spell("casting-unaffordable-optional", "Unaffordable Optional", [
    freeMana,
    { kind: "optional", bindAs: "tooMuch", prompt: "Pay 21 life?", cost: [{ kind: "payLife", amount: 21 }] },
]);

const nestedOptionalSpell = spell("casting-nested-optional", "Nested Optional", [
    freeMana,
    {
        kind: "optional",
        bindAs: "outer",
        prompt: "Choose the outer option?",
        cost: [{ kind: "optional", bindAs: "inner", prompt: "Choose the inner option?", cost: [{ kind: "payLife", amount: 1 }] }],
    },
]);

const sacrificeBoundSpell = spell("casting-sacrifice-bound", "Bound Sacrifice", [
    freeMana,
    { kind: "sacrifice", amount: 1, what: { kind: "hasType", type: "Creature" }, bindAs: "sacrificed" },
]);

const discardBoundSpell = spell("casting-discard-bound", "Bound Discard", [
    freeMana,
    { kind: "discard", amount: 1, bindAs: "discarded" },
]);

const targetCountLifeSpell = spell(
    "casting-target-count-life",
    "Target Count Life",
    [freeMana, { kind: "payLife", amount: { kind: "bound", name: "target.0" } }],
    [{ filter: { kind: "player", filter: { kind: "anyPlayer" } }, minCount: 1, maxCount: 2 }],
);

const targetCountCreatureLifeSpell = spell(
    "casting-target-count-creature-life",
    "Target Count Creature Life",
    [freeMana, { kind: "payLife", amount: { kind: "bound", name: "target.0" } }],
    [{ filter: { kind: "object", filter: { kind: "hasType", type: "Creature" } }, minCount: 1, maxCount: 3, targetName: "creature" }],
);

const optionalTargetCountCreatureLifeSpell = spell(
    "casting-optional-target-count-creature-life",
    "Optional Target Count Creature Life",
    [freeMana, { kind: "payLife", amount: { kind: "bound", name: "target.0" } }],
    [{ filter: { kind: "object", filter: { kind: "hasType", type: "Creature" } }, minCount: 0, maxCount: 3, targetName: "creature" }],
);

const twoTargetSpecLifeSpell = spell(
    "casting-two-target-spec-life",
    "Two Target Spec Life",
    [
        freeMana,
        { kind: "payLife", amount: { kind: "bound", name: "target.0" } },
        { kind: "payLife", amount: { kind: "bound", name: "target.1" } },
    ],
    [
        { filter: { kind: "object", filter: { kind: "hasType", type: "Creature" } }, minCount: 0, maxCount: 3, targetName: "creature" },
        { filter: { kind: "object", filter: { kind: "hasType", type: "Creature" } }, minCount: 0, maxCount: 3, targetName: "creature" },
    ],
);

const anyNumberTargetSpell = spell(
    "casting-any-number-target",
    "Any Number Target",
    [freeMana],
    [{ filter: { kind: "player", filter: { kind: "anyPlayer" } }, minCount: 0, maxCount: Number.MAX_SAFE_INTEGER, targetName: "player" }],
);

const targetedCancelSpell = spell(
    "casting-targeted-cancel",
    "Targeted Cancel",
    [freeMana],
    [{ filter: { kind: "player", filter: { kind: "anyPlayer" } }, minCount: 1, maxCount: 1 }],
);

const sacrificeCostSpell = spell("casting-sacrifice-cancel", "Sacrifice Cancel", [
    freeMana,
    { kind: "sacrifice", amount: 1, what: { kind: "hasType", type: "Creature" } },
]);

const sacrificeCreatureManaSpell = spell("casting-sacrifice-creature-mana", "Sacrifice for Mana", [
    { kind: "mana", cost: { generic: 1, pips: [] } },
    { kind: "sacrifice", amount: 1, what: { kind: "hasType", type: "Creature" } },
]);

const manaChest: CardDefinition = {
    ...artifact,
    id: cardDefId("casting-mana-chest"),
    name: "Treasure Chest",
    cost: [{ kind: "mana", cost: { generic: 1, pips: [] } }],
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

const manaRock: CardDefinition = {
    ...artifact,
    id: cardDefId("casting-mana-rock"),
    name: "Mana Rock",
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

const tapManaCreature: CardDefinition = {
    ...creature,
    id: cardDefId("casting-tap-mana-creature"),
    name: "Tap Mana Creature",
    abilities: [
        { kind: "keyword", keyword: "haste" },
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

const sacrificeSelfManaCreature: CardDefinition = {
    ...creature,
    id: cardDefId("casting-sacrifice-self-mana-creature"),
    name: "Sacrifice Self Mana Creature",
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
    ],
};

const sacrificeChoiceManaSource: CardDefinition = {
    ...artifact,
    id: cardDefId("casting-sacrifice-choice-mana-source"),
    name: "Sacrifice Choice Mana Source",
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

const sacrificeChestSpell = spell("casting-sacrifice-chest", "Sacrifice the Chest", [
    { kind: "mana", cost: { generic: 1, pips: [] } },
    { kind: "sacrifice", amount: 1, what: { kind: "hasType", type: "Artifact" } },
]);

const oneGenericSpell = spell("casting-one-generic", "One Generic", [{ kind: "mana", cost: { generic: 1, pips: [] } }]);
const freeSpell = spell("casting-free-spell", "Free Spell", [freeMana]);

const activatedSource: CardDefinition = {
    ...artifact,
    id: cardDefId("casting-activated-source"),
    name: "Activated Source",
    abilities: [
        {
            kind: "activated",
            cost: [freeMana],
            targets: [],
            effects: [],
            activateableZones: ["battlefield"],
            timingRestriction: "instantSpeed",
            text: "",
        },
    ],
};

const discardReplacementCostSpell = spell("casting-discard-replacement-cost", "Discard Replacement Cost", [
    freeMana,
    { kind: "discard", amount: 1 },
]);

const activatedSacrificeSource: CardDefinition = {
    ...artifact,
    id: cardDefId("casting-activated-sacrifice-source"),
    name: "Activated Sacrifice Source",
    abilities: [
        {
            kind: "activated",
            cost: [{ kind: "sacrifice", amount: 1, what: { kind: "hasType", type: "Creature" } }],
            targets: [],
            effects: [{ kind: "gainLife", who: { kind: "player", who: "controller" }, amount: 1 }],
            activateableZones: ["battlefield"],
            timingRestriction: "instantSpeed",
            text: "Sacrifice a creature: Gain 1 life.",
        },
    ],
};

describe("casting flows", () => {
    test("resumes casting after a replacement choice during cost payment", () => {
        const state = createTestGame([creature, sacrificeOutletSpell, firstExileReplacement, secondExileReplacement]);
        const firstReplacement = moveDefinition(state, alice, firstExileReplacement, "battlefield");
        const secondReplacement = moveDefinition(firstReplacement.state, alice, secondExileReplacement, "battlefield");
        const victim = moveDefinition(secondReplacement.state, alice, creature, "battlefield");
        const spellCard = moveDefinition(victim.state, alice, sacrificeOutletSpell, "hand");
        const started = applyAction(spellCard.state, { type: "castSpell", player: alice, card: spellCard.newId });

        if (!started.ok || started.state.pending?.kind !== "choose") throw new Error("Expected a sacrifice choice");
        const selected = answerChoose(started.state, [chooseObject(started.state, victim.newId)]);
        if (!selected.ok || selected.state.pending?.kind !== "yesNo") throw new Error("Expected final cost confirmation");
        const committed = answerYesNo(selected.state, true);

        if (!committed.ok || committed.state.pending?.kind !== "choose") throw new Error("Expected a replacement choice");
        const replacementChoice = committed.state.pending.options[0];
        if (!replacementChoice) throw new Error("Expected a replacement option");
        const resumed = answerChoose(committed.state, [replacementChoice]);

        if (!resumed.ok) throw new Error(resumed.error);
        expect(resumed.state.stack.some((entry) => entry.kind === "spell")).toBe(true);
        expect(resumed.state.exile).toHaveLength(1);
        expect(resumed.events).toContainEqual(expect.objectContaining({ type: "cardMoved", from: "battlefield", to: "exile" }));
        expect(resumed.state.pending?.kind).toBe("priority");
        expect(resumed.state.pending?.id).not.toBe(committed.state.pending.id);
    });

    test("resumes an activated ability after a replacement choice during cost payment", () => {
        const state = createTestGame([creature, activatedSacrificeSource, firstExileReplacement, secondExileReplacement]);
        const firstReplacement = moveDefinition(state, alice, firstExileReplacement, "battlefield");
        const secondReplacement = moveDefinition(firstReplacement.state, alice, secondExileReplacement, "battlefield");
        const source = moveDefinition(secondReplacement.state, alice, activatedSacrificeSource, "battlefield");
        const victim = moveDefinition(source.state, alice, creature, "battlefield");
        const started = applyAction(victim.state, {
            type: "activateAbility",
            player: alice,
            source: source.newId,
            abilityRef: { kind: "printed", index: 0 },
        });

        if (!started.ok || started.state.pending?.kind !== "choose") throw new Error("Expected a sacrifice choice");
        const selected = answerChoose(started.state, [chooseObject(started.state, victim.newId)]);
        if (!selected.ok || selected.state.pending?.kind !== "yesNo") throw new Error("Expected ability confirmation");
        const committed = answerYesNo(selected.state, true);
        if (!committed.ok || committed.state.pending?.kind !== "choose") throw new Error("Expected a replacement choice");
        const replacementChoice = committed.state.pending.options[0];
        if (!replacementChoice) throw new Error("Expected a replacement option");
        const resumed = answerChoose(committed.state, [replacementChoice]);

        if (!resumed.ok) throw new Error(resumed.error);
        expect(resumed.state.exile).toHaveLength(1);
        expect(resumed.state.stack).toContainEqual(expect.objectContaining({
            kind: "ability",
            controller: alice,
            ability: expect.objectContaining({ kind: "activated" }),
        }));
        expect(resumed.state.pending).toMatchObject({ kind: "priority", player: alice });
        expect(resumed.events).toContainEqual(expect.objectContaining({ type: "abilityActivated" }));
    });

    test("resumes a discard cost after a replacement choice", () => {
        const state = createTestGame(
            [artifact, discardReplacementCostSpell, firstDiscardExileReplacement, secondDiscardExileReplacement],
            [artifact.id, discardReplacementCostSpell.id, firstDiscardExileReplacement.id, secondDiscardExileReplacement.id],
            [],
        );
        const firstReplacement = moveDefinition(state, alice, firstDiscardExileReplacement, "battlefield");
        const secondReplacement = moveDefinition(firstReplacement.state, alice, secondDiscardExileReplacement, "battlefield");
        const fodder = moveDefinition(secondReplacement.state, alice, artifact, "hand");
        const spellCard = moveDefinition(fodder.state, alice, discardReplacementCostSpell, "hand");
        const started = applyAction(spellCard.state, { type: "castSpell", player: alice, card: spellCard.newId });

        if (!started.ok || started.state.pending?.kind !== "choose") throw new Error("Expected a discard choice");
        const selected = answerChoose(started.state, [chooseObject(started.state, fodder.newId)]);
        if (!selected.ok || selected.state.pending?.kind !== "yesNo") throw new Error("Expected final cost confirmation");
        const committed = answerYesNo(selected.state, true);
        if (!committed.ok || committed.state.pending?.kind !== "choose") throw new Error("Expected a replacement choice");
        const replacementChoice = committed.state.pending.options[0];
        if (!replacementChoice) throw new Error("Expected a replacement option");
        const resumed = answerChoose(committed.state, [replacementChoice]);

        if (!resumed.ok) throw new Error(resumed.error);
        expect(resumed.state.exile).toHaveLength(1);
        expect(resumed.state.stack).toContainEqual(expect.objectContaining({ kind: "spell" }));
        expect(resumed.state.pending).toMatchObject({ kind: "priority", player: alice });
        expect(resumed.events).toContainEqual(expect.objectContaining({ type: "cardMoved", oldId: fodder.newId, from: "hand", to: "exile" }));
    });

    test("offers only legal sacrifice choices, pays the cost, and puts a dies trigger on the stack", () => {
        const state = createTestGame([diesWatcher, sacrificeOutletSpell]);
        const victim = moveDefinition(state, alice, diesWatcher, "battlefield");
        const card = moveDefinition(victim.state, alice, sacrificeOutletSpell, "hand");
        const started = applyAction(card.state, { type: "castSpell", player: alice, card: card.newId });

        if (!started.ok || started.state.pending?.kind !== "choose") throw new Error("Expected a sacrifice choice");
        expect(started.state.pending.options.map((option) => option.value)).toEqual([{ kind: "object", id: victim.newId }]);
        const selected = answerChoose(started.state, [chooseObject(started.state, victim.newId)]);
        if (!selected.ok || selected.state.pending?.kind !== "yesNo") throw new Error("Expected final cost confirmation");
        const committed = answerYesNo(selected.state, true);

        if (!committed.ok) throw new Error(committed.error);
        expect(committed.events).toContainEqual(expect.objectContaining({ type: "cardMoved", from: "battlefield", to: "graveyard" }));
        const triggerFired =
            committed.state.stack.some((entry) => entry.kind === "ability" && entry.ability.kind === "triggered") ||
            (committed.state.pendingTriggers[alice]?.length ?? 0) > 0;
        expect(triggerFired).toBe(true);
    });

    for (const kicked of [true, false]) {
        test(`Pitch Bolt ${kicked ? "yes" : "no"} choice sets bindings and deals the correct damage`, () => {
            const state = createTestGame([pitchBolt, artifact, diesWatcher], [pitchBolt.id, artifact.id], []);
            const fodder = moveDefinition(state, alice, artifact, "hand");
            const card = moveDefinition(fodder.state, alice, pitchBolt, "hand");
            const withMana: GameState = {
                ...card.state,
                players: {
                    ...card.state.players,
                    [alice]: { ...card.state.players[alice]!, manaPool: { ...card.state.players[alice]!.manaPool, R: 1 } },
                },
            };
            const started = applyAction(withMana, { type: "castSpell", player: alice, card: card.newId });
            if (!started.ok || started.state.pending?.kind !== "choose") throw new Error("Expected target selection");
            const targeted = answerChoose(started.state, [choosePlayer(started.state, bob)]);
            if (!targeted.ok || targeted.state.pending?.kind !== "yesNo") throw new Error("Expected optional cost prompt");
            expect(targeted.state.pending.prompt).toBe("Discard a card?");
            const optional = answerYesNo(targeted.state, kicked);

            let readyToPay = optional;
            if (kicked) {
                if (!optional.ok || optional.state.pending?.kind !== "choose") throw new Error("Expected a discard choice");
                readyToPay = answerChoose(optional.state, [chooseObject(optional.state, fodder.newId)]);
            }
            if (!readyToPay.ok || readyToPay.state.pending?.kind !== "yesNo") throw new Error("Expected mana payment confirmation");
            const committed = answerYesNo(readyToPay.state, true);
            if (!committed.ok) throw new Error(committed.error);
            const entry = committed.state.stack.at(-1);
            if (!entry || entry.kind !== "spell") throw new Error("Expected Pitch Bolt on the stack");
            expect(entry.bindings.kicker).toBe(kicked);

            const resolved = resolveSpell(committed.state);
            expect(resolved.state.players[bob]?.life).toBe(20 - (kicked ? 4 : 2));
        });
    }

    test("binds an unaffordable optional cost as false without asking", () => {
        const state = createTestGame([unaffordableOptionalSpell]);
        const card = moveDefinition(state, alice, unaffordableOptionalSpell, "hand");
        const started = applyAction(card.state, { type: "castSpell", player: alice, card: card.newId });

        if (!started.ok || !started.state.casting) throw new Error("Expected casting to continue");
        expect(started.state.casting.bindings.tooMuch).toBe(false);
        expect(started.state.pending?.kind).toBe("yesNo");
        expect(started.state.pending?.prompt).not.toBe("Pay 21 life?");
    });

    test("chooses nested optional costs in order", () => {
        const state = createTestGame([nestedOptionalSpell]);
        const card = moveDefinition(state, alice, nestedOptionalSpell, "hand");
        const started = applyAction(card.state, { type: "castSpell", player: alice, card: card.newId });
        if (!started.ok || started.state.pending?.kind !== "yesNo") throw new Error("Expected outer optional prompt");
        expect(started.state.pending.prompt).toBe("Choose the outer option?");

        const outer = answerYesNo(started.state, true);
        if (!outer.ok || outer.state.pending?.kind !== "yesNo") throw new Error("Expected nested optional prompt");
        expect(outer.state.pending.prompt).toBe("Choose the inner option?");
        const inner = answerYesNo(outer.state, true);

        if (!inner.ok || !inner.state.casting) throw new Error("Expected casting to continue after nested optionals");
        expect(inner.state.casting.bindings).toMatchObject({ outer: true, inner: true });
        expect(inner.state.casting.cost?.components).toContainEqual({ kind: "payLife", amount: 1 });
    });

    test("stores sacrifice bindAs values in casting bindings and on the stack entry", () => {
        const state = createTestGame([creature, sacrificeBoundSpell]);
        const victim = moveDefinition(state, alice, creature, "battlefield");
        const card = moveDefinition(victim.state, alice, sacrificeBoundSpell, "hand");
        const started = applyAction(card.state, { type: "castSpell", player: alice, card: card.newId });
        if (!started.ok || started.state.pending?.kind !== "choose") throw new Error("Expected sacrifice choice");
        const choice = chooseObject(started.state, victim.newId);
        const selected = answerChoose(started.state, [choice]);
        if (!selected.ok || !selected.state.casting || selected.state.pending?.kind !== "yesNo") throw new Error("Expected cost confirmation");
        expect(selected.state.casting.bindings.sacrificed).toEqual([{ kind: "object", id: victim.newId }]);
        const committed = answerYesNo(selected.state, true);
        if (!committed.ok) throw new Error(committed.error);
        expect(committed.state.stack.at(-1)?.bindings.sacrificed).toEqual([{ kind: "object", id: victim.newId }]);
    });

    test("stores discard bindAs values in casting bindings and on the stack entry", () => {
        const state = createTestGame([artifact, discardBoundSpell], [artifact.id, discardBoundSpell.id]);
        const fodder = moveDefinition(state, alice, artifact, "hand");
        const card = moveDefinition(fodder.state, alice, discardBoundSpell, "hand");
        const started = applyAction(card.state, { type: "castSpell", player: alice, card: card.newId });
        if (!started.ok || started.state.pending?.kind !== "choose") throw new Error("Expected discard choice");
        const choice = chooseObject(started.state, fodder.newId);
        const selected = answerChoose(started.state, [choice]);
        if (!selected.ok || !selected.state.casting || selected.state.pending?.kind !== "yesNo") throw new Error("Expected cost confirmation");
        expect(selected.state.casting.bindings.discarded).toEqual([{ kind: "object", id: fodder.newId }]);
        const committed = answerYesNo(selected.state, true);
        if (!committed.ok) throw new Error(committed.error);
        expect(committed.state.stack.at(-1)?.bindings.discarded).toEqual([{ kind: "object", id: fodder.newId }]);
    });

    test("resolves target.N amounts after targets are locked", () => {
        const state = createTestGame([targetCountLifeSpell]);
        const card = moveDefinition(state, alice, targetCountLifeSpell, "hand");
        const started = applyAction(card.state, { type: "castSpell", player: alice, card: card.newId });
        if (!started.ok || started.state.pending?.kind !== "choose") throw new Error("Expected target selection");
        const selectedTargets = answerChoose(started.state, [choosePlayer(started.state, alice), choosePlayer(started.state, bob)]);
        if (!selectedTargets.ok || !selectedTargets.state.casting || selectedTargets.state.pending?.kind !== "yesNo") {
            throw new Error("Expected final cost confirmation");
        }
        expect(selectedTargets.state.casting.cost?.components).toContainEqual({ kind: "payLife", amount: 2 });
        const committed = answerYesNo(selectedTargets.state, true);
        if (!committed.ok) throw new Error(committed.error);
        expect(committed.state.players[alice]?.life).toBe(18);
        expect(committed.state.stack.at(-1)?.targets).toEqual([[{ kind: "player", id: alice }, { kind: "player", id: bob }]]);
    });

    test("limits target count to life and pays for the selected targets", () => {
        let state = createTestGame([creature, targetCountCreatureLifeSpell], [creature.id, creature.id, creature.id, targetCountCreatureLifeSpell.id]);
        const card = moveDefinition(state, alice, targetCountCreatureLifeSpell, "hand");
        state = card.state;
        const targets: ObjectId[] = [];
        for (let i = 0; i < 3; i++) {
            const target = moveDefinition(state, alice, creature, "battlefield");
            state = target.state;
            targets.push(target.newId);
        }
        state = {
            ...state,
            players: { ...state.players, [alice]: { ...state.players[alice]!, life: 2 } },
        };

        const started = applyAction(state, { type: "castSpell", player: alice, card: card.newId });
        if (!started.ok || started.state.pending?.kind !== "choose") throw new Error("Expected target selection");
        expect(started.state.pending.max).toBe(2);

        const selected = answerChoose(started.state, [chooseObject(started.state, targets[0]!), chooseObject(started.state, targets[1]!)]);
        if (!selected.ok || selected.state.pending?.kind !== "yesNo") throw new Error("Expected final cost confirmation");
        const committed = answerYesNo(selected.state, true);
        if (!committed.ok) throw new Error(committed.error);
        expect(committed.state.players[alice]?.life).toBe(0);
    });

    test("limits target count to one with one life", () => {
        let state = createTestGame([creature, targetCountCreatureLifeSpell], [creature.id, creature.id, creature.id, targetCountCreatureLifeSpell.id]);
        const card = moveDefinition(state, alice, targetCountCreatureLifeSpell, "hand");
        state = card.state;
        for (let i = 0; i < 3; i++) {
            const target = moveDefinition(state, alice, creature, "battlefield");
            state = target.state;
        }
        state = {
            ...state,
            players: { ...state.players, [alice]: { ...state.players[alice]!, life: 1 } },
        };

        const started = applyAction(state, { type: "castSpell", player: alice, card: card.newId });
        if (!started.ok || started.state.pending?.kind !== "choose") throw new Error("Expected target selection");
        expect(started.state.pending.max).toBe(1);
    });

    test("does not offer a required-target spell with zero life", () => {
        let state = createTestGame([creature, targetCountCreatureLifeSpell], [creature.id, targetCountCreatureLifeSpell.id]);
        const card = moveDefinition(state, alice, targetCountCreatureLifeSpell, "hand");
        state = card.state;
        const target = moveDefinition(state, alice, creature, "battlefield");
        state = {
            ...target.state,
            players: { ...target.state.players, [alice]: { ...target.state.players[alice]!, life: 0 } },
        };

        expect(applyAction(state, { type: "castSpell", player: alice, card: card.newId }).ok).toBe(false);
    });

    test("allows casting an optional target spec at zero targets", () => {
        let state = createTestGame([creature, optionalTargetCountCreatureLifeSpell], [creature.id, optionalTargetCountCreatureLifeSpell.id]);
        const card = moveDefinition(state, alice, optionalTargetCountCreatureLifeSpell, "hand");
        state = card.state;
        const target = moveDefinition(state, alice, creature, "battlefield");
        state = {
            ...target.state,
            players: { ...target.state.players, [alice]: { ...target.state.players[alice]!, life: 0 } },
        };

        const started = applyAction(state, { type: "castSpell", player: alice, card: card.newId });
        if (!started.ok || started.state.pending?.kind !== "choose") throw new Error("Expected target selection");
        expect(started.state.pending.min).toBe(0);
        expect(started.state.pending.max).toBe(0);

        const selected = answerChoose(started.state, []);
        if (!selected.ok || selected.state.pending?.kind !== "yesNo") throw new Error("Expected final cost confirmation");
        const committed = answerYesNo(selected.state, true);
        if (!committed.ok) throw new Error(committed.error);
        expect(committed.state.players[alice]?.life).toBe(0);
    });

    test("the first target spec choice reduces the second spec cap", () => {
        let state = createTestGame([creature, twoTargetSpecLifeSpell], [creature.id, creature.id, creature.id, twoTargetSpecLifeSpell.id]);
        const card = moveDefinition(state, alice, twoTargetSpecLifeSpell, "hand");
        state = card.state;
        const targets: ObjectId[] = [];
        for (let i = 0; i < 3; i++) {
            const target = moveDefinition(state, alice, creature, "battlefield");
            state = target.state;
            targets.push(target.newId);
        }
        state = {
            ...state,
            players: { ...state.players, [alice]: { ...state.players[alice]!, life: 2 } },
        };

        const first = applyAction(state, { type: "castSpell", player: alice, card: card.newId });
        if (!first.ok || first.state.pending?.kind !== "choose") throw new Error("Expected first target selection");
        const selectedFirst = answerChoose(first.state, [chooseObject(first.state, targets[0]!)]);
        if (!selectedFirst.ok || selectedFirst.state.pending?.kind !== "choose") throw new Error("Expected second target selection");
        expect(selectedFirst.state.pending.max).toBe(1);
    });

    test("an any-number target spec has a terminating legal maximum", () => {
        const state = createTestGame([anyNumberTargetSpell]);
        const card = moveDefinition(state, alice, anyNumberTargetSpell, "hand");
        const started = applyAction(card.state, { type: "castSpell", player: alice, card: card.newId });
        if (!started.ok || started.state.pending?.kind !== "choose") throw new Error("Expected target selection");
        expect(started.state.pending.max).toBe(2);
    });

    test("canceling target selection restores the pre-cast state", () => {
        const state = createTestGame([targetedCancelSpell]);
        const card = moveDefinition(state, alice, targetedCancelSpell, "hand");
        const started = applyAction(card.state, { type: "castSpell", player: alice, card: card.newId });
        if (!started.ok || !started.state.pending) throw new Error("Expected target selection");
        const canceled = submitAnswer(started.state, {
            player: alice,
            decision: started.state.pending.id,
            answer: { kind: "cancel" },
        });
        if (!canceled.ok) throw new Error(canceled.error);
        expect(canceled.state).toBe(card.state);
    });

    test("canceling an optional prompt restores the pre-cast state", () => {
        const state = createTestGame([nestedOptionalSpell]);
        const card = moveDefinition(state, alice, nestedOptionalSpell, "hand");
        const started = applyAction(card.state, { type: "castSpell", player: alice, card: card.newId });
        if (!started.ok || !started.state.pending) throw new Error("Expected optional-cost prompt");
        const canceled = submitAnswer(started.state, {
            player: alice,
            decision: started.state.pending.id,
            answer: { kind: "cancel" },
        });
        if (!canceled.ok) throw new Error(canceled.error);
        expect(canceled.state).toBe(card.state);
    });

    test("canceling cost selection restores the pre-cast state", () => {
        const state = createTestGame([creature, sacrificeCostSpell]);
        const victim = moveDefinition(state, alice, creature, "battlefield");
        const card = moveDefinition(victim.state, alice, sacrificeCostSpell, "hand");
        const started = applyAction(card.state, { type: "castSpell", player: alice, card: card.newId });
        if (!started.ok || !started.state.pending) throw new Error("Expected sacrifice choice");
        const canceled = submitAnswer(started.state, {
            player: alice,
            decision: started.state.pending.id,
            answer: { kind: "cancel" },
        });
        if (!canceled.ok) throw new Error(canceled.error);
        expect(canceled.state).toBe(card.state);
    });

    test("canceling mana-source selection restores the pre-cast state", () => {
        const state = createTestGame([manaChest, oneGenericSpell]);
        const chest = moveDefinition(state, alice, manaChest, "battlefield");
        const card = moveDefinition(chest.state, alice, oneGenericSpell, "hand");
        const started = applyAction(card.state, { type: "castSpell", player: alice, card: card.newId });
        if (!started.ok || !started.state.pending) throw new Error("Expected mana-source selection");
        const canceled = submitAnswer(started.state, {
            player: alice,
            decision: started.state.pending.id,
            answer: { kind: "cancel" },
        });
        if (!canceled.ok) throw new Error(canceled.error);
        expect(canceled.state).toBe(card.state);
    });

    test("a no at final confirmation cancels and rolls back mana added mid-cast", () => {
        const state = createTestGame([manaChest, oneGenericSpell]);
        const chest = moveDefinition(state, alice, manaChest, "battlefield");
        const card = moveDefinition(chest.state, alice, oneGenericSpell, "hand");
        const started = applyAction(card.state, { type: "castSpell", player: alice, card: card.newId });
        if (!started.ok || started.state.pending?.kind !== "choose") throw new Error("Expected mana-source selection");
        const manaAbility = started.state.pending.options.find((option) => option.value.kind === "ability" && option.value.id === chest.newId);
        if (!manaAbility) throw new Error("Expected Treasure Chest as a mana source");
        const activated = answerChoose(started.state, [manaAbility]);
        if (!activated.ok || activated.state.pending?.kind !== "yesNo") throw new Error("Expected final mana confirmation");
        expect(activated.state.players[alice]?.manaPool.R).toBe(1);
        expect(activated.state.objects[chest.newId]).toBeUndefined();

        const canceled = answerYesNo(activated.state, false);
        if (!canceled.ok) throw new Error(canceled.error);
        expect(canceled.state).toBe(card.state);
        expect(canceled.state.players[alice]?.manaPool.R).toBe(0);
        expect(canceled.state.objects[chest.newId]?.zone).toBe("battlefield");
        expect(canceled.state.objects[chest.newId]?.tapped).toBe(false);
    });

    test("does not offer a Treasure Chest already chosen for sacrifice as a mana source", () => {
        const state = createTestGame([manaChest, manaRock, sacrificeChestSpell]);
        const chest = moveDefinition(state, alice, manaChest, "battlefield");
        const rock = moveDefinition(chest.state, alice, manaRock, "battlefield");
        const card = moveDefinition(rock.state, alice, sacrificeChestSpell, "hand");
        const started = applyAction(card.state, { type: "castSpell", player: alice, card: card.newId });
        if (!started.ok || started.state.pending?.kind !== "choose") throw new Error("Expected sacrifice choice");
        const selected = answerChoose(started.state, [chooseObject(started.state, chest.newId)]);
        if (!selected.ok || selected.state.pending?.kind !== "choose") throw new Error("Expected remaining mana source choice");

        const offeredIds = selected.state.pending.options.flatMap((option) => (option.value.kind === "ability" ? [option.value.id] : []));
        expect(offeredIds).toContain(rock.newId);
        expect(offeredIds).not.toContain(chest.newId);
    });

    test("allows a chosen creature's tap-only mana ability and then sacrifices it to pay for the spell", () => {
        let state = createTestGame([tapManaCreature, sacrificeCreatureManaSpell]);
        const creature = moveDefinition(state, alice, tapManaCreature, "battlefield");
        state = creature.state;
        const card = moveDefinition(state, alice, sacrificeCreatureManaSpell, "hand");
        const started = applyAction(card.state, { type: "castSpell", player: alice, card: card.newId });
        if (!started.ok || started.state.pending?.kind !== "choose") throw new Error("Expected sacrifice choice");
        const selected = answerChoose(started.state, [chooseObject(started.state, creature.newId)]);
        if (!selected.ok || selected.state.pending?.kind !== "choose") throw new Error("Expected mana-source selection");

        const manaAbility = selected.state.pending.options.find(
            (option) => option.value.kind === "ability" && option.value.id === creature.newId,
        );
        if (!manaAbility) throw new Error("Expected the chosen creature's tap-only mana ability");

        const activated = answerChoose(selected.state, [manaAbility]);
        if (!activated.ok || activated.state.pending?.kind !== "yesNo") throw new Error("Expected final mana confirmation");
        expect(activated.state.objects[creature.newId]?.tapped).toBe(true);
        expect(activated.state.objects[creature.newId]?.zone).toBe("battlefield");

        const committed = answerYesNo(activated.state, true);
        if (!committed.ok) throw new Error(committed.error);
        const sacrificeMove = committed.events.find(
            (event) => event.type === "cardMoved" && event.oldId === creature.newId && event.to === "graveyard",
        );
        expect(sacrificeMove).toBeDefined();
        if (!sacrificeMove || sacrificeMove.type !== "cardMoved") throw new Error("Expected the creature to move to the graveyard");
        expect(committed.events).toContainEqual(expect.objectContaining({ type: "permanentSacrificed", object: sacrificeMove.newId }));
    });

    test("does not offer a chosen creature's sacrificeSelf mana ability", () => {
        let state = createTestGame([sacrificeSelfManaCreature, manaRock, sacrificeCreatureManaSpell]);
        const creature = moveDefinition(state, alice, sacrificeSelfManaCreature, "battlefield");
        state = creature.state;
        const rock = moveDefinition(state, alice, manaRock, "battlefield");
        const card = moveDefinition(rock.state, alice, sacrificeCreatureManaSpell, "hand");
        const started = applyAction(card.state, { type: "castSpell", player: alice, card: card.newId });
        if (!started.ok || started.state.pending?.kind !== "choose") throw new Error("Expected sacrifice choice");
        const selected = answerChoose(started.state, [chooseObject(started.state, creature.newId)]);
        if (!selected.ok || selected.state.pending?.kind !== "choose") throw new Error("Expected mana-source selection");

        const offeredIds = selected.state.pending.options.flatMap((option) => (option.value.kind === "ability" ? [option.value.id] : []));
        expect(offeredIds).toContain(rock.newId);
        expect(offeredIds).not.toContain(creature.newId);
    });

    test("does not offer a mana ability whose only sacrifice choice is already reserved", () => {
        let state = createTestGame([creature, sacrificeChoiceManaSource, manaRock, sacrificeCreatureManaSpell]);
        const victim = moveDefinition(state, alice, creature, "battlefield");
        state = victim.state;
        const source = moveDefinition(state, alice, sacrificeChoiceManaSource, "battlefield");
        state = source.state;
        const rock = moveDefinition(state, alice, manaRock, "battlefield");
        const card = moveDefinition(rock.state, alice, sacrificeCreatureManaSpell, "hand");
        const started = applyAction(card.state, { type: "castSpell", player: alice, card: card.newId });
        if (!started.ok || started.state.pending?.kind !== "choose") throw new Error("Expected sacrifice choice");
        const selected = answerChoose(started.state, [chooseObject(started.state, victim.newId)]);
        if (!selected.ok || selected.state.pending?.kind !== "choose") throw new Error("Expected mana-source selection");

        const offeredIds = selected.state.pending.options.flatMap((option) => (option.value.kind === "ability" ? [option.value.id] : []));
        expect(offeredIds).toContain(rock.newId);
        expect(offeredIds).not.toContain(source.newId);
    });

    test("fails with a readable error if a chosen sacrifice leaves before payment", () => {
        const state = createTestGame([creature, sacrificeCostSpell]);
        const victim = moveDefinition(state, alice, creature, "battlefield");
        const card = moveDefinition(victim.state, alice, sacrificeCostSpell, "hand");
        const started = applyAction(card.state, { type: "castSpell", player: alice, card: card.newId });
        if (!started.ok || started.state.pending?.kind !== "choose") throw new Error("Expected sacrifice choice");
        const selected = answerChoose(started.state, [chooseObject(started.state, victim.newId)]);
        if (!selected.ok || !selected.state.casting) throw new Error("Expected selected cost to be stored");
        const movedVictim = moveObject(selected.state, victim.newId, "graveyard");
        if (!movedVictim) throw new Error("Expected to move the chosen creature");

        const payment = payCastingCost(movedVictim.state, selected.state.casting);
        expect(payment).toMatchObject({
            ok: false,
            error: expect.stringMatching(/^Casting cost validation failed: Cost #/),
        });
    });

    test("a no at the final confirmation cancels the spell", () => {
        const state = createTestGame([freeSpell]);
        const card = moveDefinition(state, alice, freeSpell, "hand");
        const started = applyAction(card.state, { type: "castSpell", player: alice, card: card.newId });
        if (!started.ok || started.state.pending?.kind !== "yesNo") throw new Error("Expected final confirmation");
        const canceled = answerYesNo(started.state, false);

        if (!canceled.ok) throw new Error(canceled.error);
        expect(canceled.state).toBe(card.state);
    });

    test("casting an activated ability never moves its source", () => {
        const state = createTestGame([activatedSource]);
        const source = moveDefinition(state, alice, activatedSource, "battlefield");
        const started = applyAction(source.state, {
            type: "activateAbility",
            player: alice,
            source: source.newId,
            abilityRef: { kind: "printed", index: 0 },
        });
        if (!started.ok || started.state.pending?.kind !== "yesNo") throw new Error("Expected activation cost confirmation");
        expect(started.state.objects[source.newId]?.zone).toBe("battlefield");
        const committed = answerYesNo(started.state, true);

        if (!committed.ok) throw new Error(committed.error);
        expect(committed.state.objects[source.newId]?.zone).toBe("battlefield");
        expect(committed.state.stack.at(-1)).toMatchObject({ kind: "ability", source: source.newId });
    });
});
