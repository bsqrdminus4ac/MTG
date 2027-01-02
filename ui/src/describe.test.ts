import { bolt, forest, gloriousAnthem, grove, skeins, wingSplicer } from "@mtg/definitions";
import { abilityText, getCharacteristics, nextID, snapshotObject, type ContinuousEffect, type EffectId, type GameState, type ObjectId } from "@mtg/engine";
import { describe, expect, test } from "vitest";
import { ALICE, newDemoGame } from "./demo";
import {
    describeAction,
    describeAllEffects,
    describeAmount,
    describeChoiceValue,
    describeCost,
    describeEffect,
    describeEvent,
    describeEventPredicate,
    describeManaCost,
    describeModification,
    describePool,
    findProblems,
} from "./describe";

describe("text describers", () => {
    test("mana costs", () => {
        expect(describeManaCost(null)).toBe("—");
        expect(describeManaCost({ generic: 1, pips: ["G"] })).toBe("{1}{G}");
        expect(describeManaCost({ generic: 0, pips: ["R"] })).toBe("{R}");
        expect(describeManaCost({ generic: 0, pips: [] })).toBe("{0}");
    });

    test("amounts", () => {
        expect(describeAmount(3)).toBe("3");
        expect(describeAmount({ kind: "bound", name: "chosen" })).toBe("$chosen");
        expect(describeAmount({ kind: "count", filter: { kind: "hasType", type: "Creature" }, zones: ["battlefield", "graveyard"] }))
            .toBe("the number of an object that is a creature in battlefield or graveyard");
        expect(describeAmount({ kind: "characteristic", of: { kind: "self" }, which: "power" }))
            .toBe("the power of this object");
        expect(describeAmount({ kind: "counters", on: { kind: "self" }, counter: "+1/+1" }))
            .toBe("the number of +1/+1 counters on this object");
        expect(describeAmount({ kind: "playerValue", who: "controller", which: "life" })).toBe("your life total");
        expect(describeAmount({ kind: "sum", of: [1, { kind: "bound", name: "chosen" }] }))
            .toBe("the sum of 1, $chosen");
        expect(describeAmount({ kind: "divide", of: { kind: "bound", name: "chosen" }, by: 2, round: "down" }))
            .toBe("$chosen divided by 2, rounded down");
    });

    test("cost components", () => {
        expect(describeCost({ kind: "mana", cost: { generic: 1, pips: ["G"] } })).toBe("{1}{G}");
        expect(describeCost({ kind: "tapSelf" })).toBe("{T}");
        expect(describeCost({ kind: "sacrificeSelf" })).toBe("sacrifice this");
        expect(describeCost({ kind: "payLife", amount: 2 })).toBe("pay 2 life");
        expect(describeCost({ kind: "sacrifice", amount: 2 })).toBe("sacrifice 2 permanents");
        expect(describeCost({ kind: "discard", amount: 1 })).toBe("discard 1 card");
        expect(
            describeCost({
                kind: "optional",
                bindAs: "extra",
                prompt: "pay an additional cost",
                cost: [{ kind: "payLife", amount: 2 }],
            }),
        ).toBe("optional pay an additional cost (pay 2 life)");
    });

    test("mana pools only list what is in them", () => {
        expect(describePool({ W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 })).toBe("empty");
        expect(describePool({ W: 0, U: 0, B: 0, R: 2, G: 1, C: 0 })).toBe("{R}×2 {G}×1");
    });

    test("abilities", () => {
        expect(abilityText({ kind: "keyword", keyword: "flying" }, "Test")).toBe("Flying");
        expect(abilityText({ kind: "keyword", keyword: "firstStrike" }, "Test")).toBe("Firststrike");
        expect(
            abilityText(
                {
                    kind: "spell",
                    targets: [],
                    effects: [{ kind: "gainLife", who: { kind: "player", who: "controller" }, amount: 1 }],
                    text: "<this> gains life.",
                },
                "Healing Light",
            ),
        ).toBe("Healing Light gains life.");
        expect(abilityText(forest.abilities[0]!, "Forest")).toBe("Tap: Add G.");
        expect(abilityText(bolt.abilities[0]!, "Lightning Bolt")).toBe("Lightning Bolt deals 3 damage to any target.");
    });

    test("modifications", () => {
        expect(describeModification({ kind: "modifyPT", power: 1, toughness: 2 })).toBe("get +1/+2");
        expect(describeModification({ kind: "modifyPT", power: 1 })).toBe("get +1 power");
        expect(describeModification({ kind: "modifyPT", toughness: -2 })).toBe("get -2 toughness");
        expect(describeModification({ kind: "definePT", power: 2 })).toBe("has characteristic-defining 2 power");
        expect(describeModification({ kind: "setPT", toughness: 3 })).toBe("has base 3 toughness");
        expect(
            describeModification({
                kind: "modifyPT",
                power: { kind: "count", filter: { kind: "all", of: [
                    { kind: "inZone", zone: "battlefield" },
                    { kind: "hasType", type: "Creature" },
                    { kind: "controlledBy", who: "you" },
                ] } },
                toughness: { kind: "count", filter: { kind: "all", of: [
                    { kind: "inZone", zone: "battlefield" },
                    { kind: "hasType", type: "Creature" },
                    { kind: "controlledBy", who: "you" },
                ] } },
            }),
        ).toBe("get +X/+X, where X is the number of creatures you control");
        expect(
            describeModification({
                kind: "setPT",
                power: 2,
                toughness: { kind: "bound", name: "chosen" },
            }),
        ).toBe("has base 2/X, where X is the value bound as chosen");
        expect(describeModification({ kind: "setTypes", types: ["Artifact", "Creature"] })).toBe("becomes Artifact and Creature");
        expect(describeModification({ kind: "addTypes", types: ["Artifact"] })).toBe("also becomes Artifact");
        expect(describeModification({ kind: "addSubtypes", types: ["Elf", "Druid"] })).toBe("gains subtypes Elf and Druid");
        expect(describeModification({ kind: "addColors", colors: ["U", "R"] })).toBe("gains UR colors");
        expect(describeModification({ kind: "addKeywords", keywords: ["flying", "trample"] })).toBe("gains flying and trample");
        expect(describeModification({ kind: "addAbilities", abilities: [forest.abilities[0]!] })).toBe('gains "Tap: Add G."');
        expect(describeModification({ kind: "removeKeywords", keywords: ["flying"] })).toBe("loses flying");
        expect(describeModification({ kind: "switchPT" })).toBe("switches power and toughness");
        expect(
            describeModification({
                kind: "modifyCost",
                costOf: "spell",
                what: { kind: "hasType", type: "Creature" },
                increase: { generic: 1, pips: [] },
                reduce: { generic: 0, pips: ["G"] },
                times: {
                    kind: "count",
                    filter: {
                        kind: "all",
                        of: [
                            { kind: "hasType", type: "Creature" },
                            { kind: "controlledBy", who: "you" },
                        ],
                    },
                },
            }),
        ).toBe("spells whose source is a creature cost {1} more to cast for each creature you control and cost {G} less to cast for each creature you control");
        expect(
            describeModification({
                kind: "modifyCost",
                costOf: "activated",
                increase: { generic: 2, pips: [] },
                includeManaAbilities: true,
            }),
        ).toBe("activated abilities cost {2} more to activate");
        expect(
            describeModification({
                kind: "replace",
                when: { kind: "zoneChange", from: "battlefield", to: "graveyard" },
                action: { kind: "skip" },
                description: "",
            }),
        ).toBe("prevent the event when a card would move from battlefield to graveyard");
        expect(
            describeModification({
                kind: "replace",
                when: { kind: "zoneChange", from: "battlefield", to: "graveyard" },
                action: { kind: "changeDestination", to: "exile" },
                description: "",
            }),
        ).toBe("change the destination to exile when a card would move from battlefield to graveyard");
        expect(
            describeModification({
                kind: "replace",
                when: { kind: "zoneChange", to: "battlefield" },
                action: { kind: "asEnters", do: [{ kind: "enterWith", changes: { tapped: true, counters: { "+1/+1": 2 } } }] },
                description: "",
            }),
        ).toBe("enter tapped and with 2 +1/+1 counters when a card would move to battlefield");
        expect(
            describeModification({
                kind: "replace",
                when: { kind: "drawCard", player: { kind: "you" } },
                action: { kind: "instead", do: [{ kind: "gainLife", who: { kind: "player", who: "controller" }, amount: 1 }] },
                isOptional: true,
                description: "",
            }),
        ).toBe("may do you gain 1 life instead when you would draw a card");
        expect(
            describeModification({
                kind: "replace",
                when: { kind: "damagePlayer", target: { kind: "you" } },
                action: {
                    kind: "modifyAmount",
                    ops: [
                        { op: "add", value: 2 },
                        { op: "multiply", value: 2, round: "up" },
                        { op: "subtract", value: 1 },
                        { op: "set", value: 5 },
                    ],
                    times: {
                        kind: "count",
                        filter: {
                            kind: "all",
                            of: [
                                { kind: "hasType", type: "Creature" },
                                { kind: "controlledBy", who: "you" },
                            ],
                        },
                    },
                },
                description: "",
            }),
        ).toBe("modify the amount by add 2, then multiply it by 2, rounding up, then subtract 1, then set it to 5 for each creature you control when you would be dealt damage");
    });

    test("static abilities describe their affected objects and all modifications", () => {
        expect(describeAllEffects(gloriousAnthem.abilities[0]!)).toBe("an object that is in battlefield and is a creature and is controlled by you: get +1/+1");
        expect(describeAllEffects(wingSplicer.abilities[0]!)).toBe("an object that is in battlefield and is a creature and is controlled by you and does not match this object: gains flying");
        expect(
            describeAllEffects({
                kind: "static",
                activeZones: ["battlefield"],
                effect: {
                    affects: { kind: "self" },
                    modifications: [
                        { kind: "modifyPT", power: 1, toughness: 1 },
                        { kind: "addKeywords", keywords: ["vigilance"] },
                    ],
                },
                text: "This creature gets +1/+1 and has vigilance.",
            }),
        ).toBe("this object: get +1/+1, gains vigilance");
    });

    test("describes effects on triggered abilities", () => {
        expect(
            describeAllEffects({
                kind: "triggered",
                trigger: {
                    event: "cardMoved",
                    when: {
                        kind: "cardMoved",
                        object: {
                            kind: "all",
                            of: [
                                { kind: "hasType", type: "Creature" },
                                { kind: "controlledBy", who: "you" },
                            ],
                        },
                        from: "battlefield",
                        to: "graveyard",
                    },
                },
                targets: [],
                effects: [{ kind: "gainLife", who: { kind: "player", who: "controller" }, amount: 1 }],
                triggerableZones: ["battlefield"],
                text: "Whenever a creature you control dies, you gain 1 life.",
            }),
        ).toBe("you gain 1 life");

        expect(
            describeAllEffects({
                kind: "triggered",
                trigger: {
                    event: "cardDrawn",
                    when: { kind: "cardDrawn", player: { kind: "you" } },
                    interveningIf: { kind: "compare", left: 2, op: ">=", right: 1 },
                },
                targets: [],
                effects: [],
                triggerableZones: ["battlefield"],
                text: "Whenever you draw a card if 2 >= 1.",
            }),
        ).toBe("");
    });

    test("describes each event predicate and its qualifiers", () => {
        expect(describeEventPredicate({ kind: "turnStarted", player: { kind: "you" } })).toBe("At the beginning of your turn");
        expect(
            describeEventPredicate({
                kind: "damageDealt",
                target: { kind: "hasType", type: "Creature" },
                source: { kind: "hasColor", color: "R" },
                amount: { op: ">=", value: 3 },
                isCombatDamage: true,
            }),
        ).toBe("Whenever an object that is a creature is dealt at least 3 damage by an object that is red as combat damage");
        expect(describeEventPredicate({ kind: "stepStarted", step: "upkeep", player: { kind: "you" } })).toBe("At the beginning of your upkeep");
        expect(
            describeEventPredicate({
                kind: "spellCast",
                by: { kind: "opponent" },
                spell: { kind: "hasType", type: "Instant" },
            }),
        ).toBe("Whenever an opponent casts an object that is an instant");
        expect(
            describeEventPredicate({
                kind: "abilityActivated",
                by: { kind: "you" },
                source: { kind: "isSource" },
            }),
        ).toBe("Whenever you activate an ability of this object");
        expect(
            describeEventPredicate({
                kind: "lifeChanged",
                player: { kind: "you" },
                delta: { op: ">=", value: 2 },
            }),
        ).toBe("Whenever your life total changes by a value at least +2");
        expect(
            describeEventPredicate({
                kind: "attackDeclared",
                player: { kind: "you" },
                attacker: { kind: "hasType", type: "Creature" },
            }),
        ).toBe("Whenever you attack with an object that is a creature");
        expect(
            describeEventPredicate({
                kind: "blockDeclared",
                player: { kind: "opponent" },
                blocker: { kind: "hasKeyword", keyword: "flying" },
                attacker: { kind: "hasType", type: "Creature" },
            }),
        ).toBe("Whenever an opponent blocks with an object that has flying, blocking an object that is a creature");
        expect(describeEventPredicate({ kind: "cardDrawn" })).toBe("Whenever a player draws a card");
    });

    test("describes boolean event predicate combinations", () => {
        expect(
            describeEventPredicate({
                kind: "all",
                of: [
                    { kind: "cardMoved", from: "battlefield" },
                    { kind: "cardDrawn", player: { kind: "opponent" } },
                ],
            }),
        ).toBe("Whenever an event matches all of: a card moves from battlefield and an opponent draws a card");
        expect(
            describeEventPredicate({
                kind: "not",
                of: { kind: "spellCast", by: { kind: "you" } },
            }),
        ).toBe("Whenever an event does not match: you cast a spell");
    });

    test("describes continuous effect creation and expiration events", () => {
        const state = newDemoGame();
        const source = Object.values(state.objects).find((object) => object.definitionId === forest.id);
        if (!source) throw new Error("Expected a Forest in the demo game");
        const snap = snapshotObject(state, source.id);
        if (!snap) throw new Error("Unable to snapshot forest");
        const [, effectId] = nextID<EffectId>(state);
        const effect: ContinuousEffect = {
            id: effectId,
            sourceSnapshot: snap,
            controller: source.controller,
            timestamp: source.timestamp,
            affects: { kind: "matchingObjects" as const, filter: { kind: "hasType" as const, type: "Creature" as const } },
            modifications: [{ kind: "modifyPT" as const, power: 3, toughness: 3 }],
            duration: "untilEndOfTurn" as const,
        };
        expect(
            describeEvent(state, {
                type: "continuousEffectCreated",
                effect,
            }),
        ).toBe(`Continuous effect created: get +3/+3 on an object that is a creature — from Forest (timestamp ${source.timestamp}, until end of turn)`);
        expect(
            describeEvent(state, {
                type: "continuousEffectExpired",
                effect: { ...effect, duration: "whileSourceOnBattlefield" },
            }),
        ).toBe(`Continuous effect expired: get +3/+3 on an object that is a creature — from Forest (timestamp ${source.timestamp}, while its source remains on the battlefield)`);
    });

    test("describes replacement applied and prevented events", () => {
        const state = newDemoGame();
        const forestObject = Object.values(state.objects).find((object) => object.definitionId === forest.id);
        if (!forestObject) throw new Error("Expected a Forest in the demo game");

        expect(
            describeEvent(state, {
                type: "replacementApplied",
                event: { kind: "zoneChange", object: forestObject.id, from: "battlefield", to: "graveyard", cause: { kind: "destroy", source: "" } },
                replacement: {
                    kind: "replace",
                    when: { kind: "zoneChange", from: "battlefield", to: "graveyard" },
                    action: { kind: "changeDestination", to: "exile" },
                    description: "",
                },
                source: forestObject.id,
                sourceName: "Rest in Peace",
            }),
        ).toBe(`Replacement effect from Rest in Peace applies to Forest (#${forestObject.id}) moving from battlefield to graveyard: "change the destination to exile"`);

        const staleObjectId = nextID<ObjectId>(state)[1];
        expect(
            describeEvent(state, {
                type: "replacementApplied",
                event: { kind: "zoneChange", object: staleObjectId, from: "hand", to: "battlefield", cause: { kind: "playLand" } },
                replacement: {
                    kind: "replace",
                    when: { kind: "zoneChange", to: "battlefield" },
                    action: { kind: "asEnters", do: [{ kind: "enterWith", changes: { tapped: true } }] },
                    description: "You may pay 2 life. If you don't, this land enters tapped.",
                },
                source: forestObject.id,
                sourceName: "Overgrown Tomb",
                objectName: "Overgrown Tomb",
            }),
        ).toBe(`Replacement effect from Overgrown Tomb applies to Overgrown Tomb (#${staleObjectId}) moving from hand to battlefield: "You may pay 2 life. If you don't, this land enters tapped."`);

        expect(
            describeEvent(state, {
                type: "eventSkipped",
                event: { kind: "draw", player: ALICE },
                replacement: { kind: "replace", when: { kind: "drawCard" }, action: { kind: "skip" }, description: "" },
                source: forestObject.id,
                sourceName: "Thoughtleech",
            }),
        ).toBe("Replacement effect from Thoughtleech prevents Alice drawing a card");
    });

    test("describes new proposed events", () => {
        const state = newDemoGame();
        const forestObject = Object.values(state.objects).find((object) => object.definitionId === forest.id);
        if (!forestObject) throw new Error("Expected a Forest in the demo game");
        const forestChars = getCharacteristics(state, forestObject.id);
        if (!forestChars) throw new Error("Expected Forest characteristics");
        const source = {
            id: forestObject.id,
            definitionId: forestObject.definitionId,
            chars: forestChars,
            abilityKeys: [],
            controller: forestObject.controller,
            owner: forestObject.owner,
            zone: forestObject.zone,
            tapped: forestObject.tapped,
            damage: forestObject.damage,
            counters: forestObject.counters,
            timestamp: forestObject.timestamp,
        };

        expect(
            describeEvent(state, {
                type: "replacementApplied",
                event: { kind: "damageObject", source, target: source, amount: 3, isCombatDamage: false },
                replacement: {
                    kind: "replace",
                    when: { kind: "damageObject", amount: { op: "==", value: 3 } },
                    action: { kind: "skip" },
                    description: "",
                },
                source: forestObject.id,
                sourceName: "Bolt",
            }),
        ).toBe(`Replacement effect from Bolt applies to Forest (#${forestObject.id}) dealing 3 damage to Forest (#${forestObject.id}): "prevent the event"`);

        expect(
            describeEvent(state, {
                type: "replacementApplied",
                event: { kind: "damagePlayer", source, target: ALICE, amount: 2, isCombatDamage: true },
                replacement: {
                    kind: "replace",
                    when: { kind: "damagePlayer", target: { kind: "you" }, isCombatDamage: true },
                    action: { kind: "skip" },
                    description: "",
                },
                source: forestObject.id,
                sourceName: "Damage Replacement",
            }),
        ).toBe(`Replacement effect from Damage Replacement applies to Forest (#${forestObject.id}) dealing 2 damage to Alice as combat damage: "prevent the event"`);

        expect(
            describeEvent(state, {
                type: "replacementApplied",
                event: { kind: "gainLife", who: ALICE, amount: 4, source },
                replacement: {
                    kind: "replace",
                    when: { kind: "gainLife", player: { kind: "you" }, amount: { op: ">=", value: 4 } },
                    action: { kind: "skip" },
                    description: "",
                },
                source: forestObject.id,
                sourceName: "Life Replacement",
            }),
        ).toBe(`Replacement effect from Life Replacement applies to Alice gaining 4 life from Forest (#${forestObject.id}): "prevent the event"`);

        expect(
            describeEvent(state, {
                type: "replacementApplied",
                event: { kind: "loseLife", who: ALICE, amount: 1 },
                replacement: {
                    kind: "replace",
                    when: { kind: "loseLife", player: { kind: "you" } },
                    action: { kind: "skip" },
                    description: "",
                },
                source: forestObject.id,
                sourceName: "Life Loss Replacement",
            }),
        ).toBe("Replacement effect from Life Loss Replacement applies to Alice losing 1 life: \"prevent the event\"");
    });

    test("ability text is read from the authored text", () => {
        expect(
            abilityText(
                {
                    kind: "spell",
                    targets: [
                        {
                            filter: {
                                kind: "anyOf",
                                of: [
                                    { kind: "player", filter: { kind: "opponent" } },
                                    { kind: "object", filter: { kind: "hasType", type: "Creature" } },
                                ],
                            },
                            minCount: 1,
                            maxCount: 1,
                        },
                        {
                            filter: { kind: "object", filter: { kind: "hasType", type: "Creature" } },
                            minCount: 2,
                            maxCount: 2,
                            targetName: "creature",
                        },
                    ],
                    effects: [],
                    text: "Choose a player or object and two creatures.",
                },
                "Test",
            ),
        ).toBe("Choose a player or object and two creatures.");
    });

    test("authored triggered ability text is not generated from target filters", () => {
        expect(
            abilityText(
                {
                    kind: "triggered",
                    trigger: {
                        event: "cardMoved",
                        when: { kind: "cardMoved" },
                    },
                    targets: [
                        {
                            filter: { kind: "object", filter: { kind: "hasType", type: "Creature" } },
                            minCount: 0,
                            maxCount: 1,
                            targetName: "creatures",
                        },
                        {
                            filter: { kind: "player", filter: { kind: "anyPlayer" } },
                            minCount: 0,
                            maxCount: 1,
                            targetName: "players",
                        },
                    ],
                    effects: [],
                    triggerableZones: ["battlefield"],
                    text: "Whenever an event happens, choose up to one of each.",
                },
                "Test",
            ),
        ).toBe("Whenever an event happens, choose up to one of each.");
    });

    test("expands loop effects and describes their bound values", () => {
        const ability = skeins.abilities[0];
        const effect = ability?.kind === "spell" ? ability.effects[0] : undefined;

        expect(effect).toBeDefined();
        expect(describeEffect(effect!)).toBe("For each player, Choice: Discard a card; $picked are discarded from their owner's hand");
    });

    test("describes move effects", () => {
        expect(describeEffect({ kind: "sacrifice", target: { kind: "target", spec: 0 } })).toBe("sacrifice target 1");
        expect(describeEffect({ kind: "exile", target: { kind: "target", spec: 0 } })).toBe("exile target 1");
        expect(describeEffect({ kind: "moveToBattlefield", target: { kind: "target", spec: 0 } })).toBe("put target 1 onto the battlefield");
        expect(describeEffect({ kind: "moveToHand", target: { kind: "self" } })).toBe("return this object to its owner's hand");
    });

    test("describes mana added using a chosen mana type", () => {
        expect(
            describeAllEffects({
                kind: "spell",
                targets: [],
                text: "",
                effects: [
                    {
                        kind: "choose",
                        chooser: { kind: "player", who: "controller" },
                        from: { kind: "manaType", allowed: ["R", "G"] },
                        min: 1,
                        max: 1,
                        bindAs: "chosenManaType",
                        prompt: "Add {R} or {G}.",
                    },
                    { kind: "addMana", mana: { kind: "bound", name: "chosenManaType" }, amount: 1 },
                ],
            }),
        ).toBe("Choice: Add {R} or {G}.. add 1× $chosenManaType");
    });

    test("describes a mana ability that adds a chosen mana type", () => {
        expect(abilityText(grove.abilities[1]!, "Grove")).toBe("{T}: Add {R} or {G}. Each opponent gains 1 life.");
    });

    test("describes conditional branches and the yes/no answer they depend on", () => {
        expect(
            describeAllEffects({
                kind: "spell",
                targets: [],
                text: "",
                effects: [
                    { kind: "askYesNo", who: { kind: "player", who: "controller" }, prompt: "Gain life?", bindAs: "accepted" },
                    {
                        kind: "if",
                        condition: { kind: "flag", name: "accepted" },
                        then: [{ kind: "gainLife", who: { kind: "player", who: "controller" }, amount: 2 }],
                        else: [{ kind: "loseLife", who: { kind: "player", who: "controller" }, amount: 1 }],
                    },
                ],
            }),
        ).toBe("Gain life?. If $accepted, you gain 2 life; otherwise, you lose 1 life");

        expect(
            describeEffect({
                kind: "if",
                condition: {
                    kind: "numMatchingEventsThisTurn",
                    op: ">=",
                    num: 2,
                    matching: { kind: "cardDrawn", player: { kind: "you" } },
                },
                then: [],
            }),
        ).toBe("If the number of events this turn matching you draw a card is at least 2, do nothing");
    });
});

describe("ability references", () => {
    test("describes a printed ability in actions and choices", () => {
        const state = newDemoGame();
        const source = Object.values(state.objects).find((object) => object.definitionId === forest.id)?.id;
        if (source === undefined) throw new Error("Expected a Forest in the game");
        const abilityRef = { kind: "printed" as const, index: 0 };

        expect(describeAction(state, { type: "activateAbility", player: ALICE, source, abilityRef })).toContain("Tap: Add G.");
        expect(describeChoiceValue(state, { kind: "ability", id: source, ref: abilityRef })).toContain("Tap: Add G.");
    });

    test("describes a granted ability", () => {
        const game = newDemoGame();
        const source = Object.values(game.objects).find((object) => object.definitionId === forest.id)?.id;
        if (source === undefined) throw new Error("Expected a Forest in the game");
        const snap = snapshotObject(game, source);
        if (!snap) throw new Error("Unable to snapshot forest");
        const [withNextId, effectId] = nextID<EffectId>(game);
        const state: GameState = {
            ...withNextId,
            continuousEffects: [
                ...game.continuousEffects,
                {
                    id: effectId,
                    sourceSnapshot: snap,
                    controller: ALICE,
                    timestamp: game.objects[source]!.timestamp,
                    affects: { kind: "objects", ids: [source] },
                    modifications: [
                        {
                            kind: "addAbilities",
                            abilities: [
                                {
                                    kind: "activated",
                                    cost: [{ kind: "tapSelf" }],
                                    targets: [],
                                    effects: [{ kind: "gainLife", who: { kind: "player", who: "controller" }, amount: 1 }],
                                    activateableZones: ["battlefield"],
                                    timingRestriction: "instantSpeed",
                                    text: "Tap: You gain 1 life.",
                                },
                            ],
                        },
                    ],
                    duration: "permanent",
                },
            ],
        };
        const abilityRef = { kind: "granted" as const, from: { kind: "effect" as const, id: effectId }, index: 0 };

        expect(describeAction(state, { type: "activateAbility", player: ALICE, source, abilityRef })).toContain("Tap: You gain 1 life.");
        expect(describeChoiceValue(state, { kind: "ability", id: source, ref: abilityRef })).toContain("Tap: You gain 1 life.");
    });
});

describe("findProblems", () => {
    test("finds nothing wrong with a fresh game", () => {
        expect(findProblems(newDemoGame())).toEqual([]);
    });

    test("reports a zone that lists an object that doesn't exist", () => {
        const game = newDemoGame();
        const missing = game.players[ALICE]!.hand[0]!;
        const objects = Object.fromEntries(Object.entries(game.objects).filter(([id]) => Number(id) !== missing)) as GameState["objects"];

        const problems = findProblems({ ...game, objects });
        expect(problems.some((p) => p.includes(`#${missing}`) && p.includes("not in state.objects"))).toBe(true);
    });

    test("reports an object whose own zone disagrees with the list holding it", () => {
        const game = newDemoGame();
        const id: ObjectId = game.players[ALICE]!.hand[0]!;
        const obj = game.objects[id]!;
        const problems = findProblems({ ...game, objects: { ...game.objects, [id]: { ...obj, zone: "graveyard" } } });

        expect(problems.some((p) => p.includes('is in Alice\'s hand but its zone says "graveyard"'))).toBe(true);
        expect(problems.some((p) => p.includes("no graveyard lists it"))).toBe(true);
    });
});
