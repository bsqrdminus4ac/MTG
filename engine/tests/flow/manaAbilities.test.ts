import { describe, expect, test } from "vitest";
import { applyAction, submitAnswer } from "../../src/engine";
import { activateManaAbility } from "../../src/flow/manaAbilities";
import type { AbilityOfKind } from "../../src/model/abilities";
import type { CardDefinition } from "../../src/model/cardDefinition";
import { cardDefId, playerId } from "../../src/model/ids";
import { createGame } from "../../src/setup";
import { moveDefinition } from "../helpers";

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

describe("mana abilities", () => {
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
