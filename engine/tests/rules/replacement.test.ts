import { describe, expect, test } from "vitest";
import type { CardDefinition } from "../../src/model/characteristics";
import type { StaticEffect } from "../../src/model/continuous";
import type { ProposedEventPredicate } from "../../src/model/evaluation/predicates";
import type { ProposedEvent } from "../../src/model/events";
import { cardDefId, playerId, type ObjectId } from "../../src/model/ids";
import type { ReplacementModification } from "../../src/model/replacement";
import type { GameState } from "../../src/model/state";
import { replacementsAffectingEvent } from "../../src/rules/replacement";
import { createGame } from "../../src/setup";
import { moveObjectForTest as moveObject } from "../helpers";

const alice = playerId("alice");
const bob = playerId("bob");

const bear: CardDefinition = {
    id: cardDefId("replacement-test-bear"),
    name: "Replacement Test Bear",
    cost: [],
    colors: [],
    supertypes: [],
    types: ["Creature"],
    subtypes: ["Bear"],
    power: 2,
    toughness: 2,
    abilities: [],
};

function replacementCard(id: string, name: string, affects: StaticEffect["affects"], modification: ReplacementModification): CardDefinition {
    return {
        id: cardDefId(id),
        name,
        cost: [],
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
                effect: { affects, modifications: [modification] },
                text: `Replacement from ${name}.`,
            },
        ],
    };
}

const creaturesInAnyZone: StaticEffect["affects"] = {
    kind: "matchingObjects",
    filter: { kind: "hasType", type: "Creature" },
};

function putOnBattlefield(state: GameState, definitionId: CardDefinition["id"], owner = alice) {
    const card = state.players[owner]?.library.find((id) => state.objects[id]?.definitionId === definitionId);
    if (card === undefined) throw new Error(`Missing ${definitionId} in ${owner}'s library`);
    const moved = moveObject(state, card, "battlefield");
    if (!moved) throw new Error(`Unable to move ${definitionId} to the battlefield`);
    return { state: moved.state, object: moved.newId };
}

function setupWithReplacements(replacements: readonly CardDefinition[], creatureDefinition: CardDefinition = bear, sourceController = alice): { state: GameState; creatureCard: ObjectId } {
    const replacementCards = replacements.map((replacement) => replacement.id);
    const initial = createGame(
        [...replacements, creatureDefinition],
        [
            { id: alice, deck: [...(sourceController === alice ? replacementCards : []), creatureDefinition.id] },
            { id: bob, deck: sourceController === bob ? replacementCards : [] },
        ],
    );
    let state = initial;
    for (const replacement of replacements) {
        state = putOnBattlefield(state, replacement.id, sourceController).state;
    }
    const creatureCard = state.players[alice]?.library.find((id) => state.objects[id]?.definitionId === creatureDefinition.id);
    if (creatureCard === undefined) throw new Error(`Missing ${creatureDefinition.name} in Alice's library`);
    return { state, creatureCard };
}

function replacementCount(state: GameState, event: ProposedEvent): number {
    const [self, staticReplacements] = replacementsAffectingEvent(state, event);
    return self.length + staticReplacements.length;
}

describe("replacement matching rules", () => {
    test.each(["from", "to", "object", "cause"] as const)("zoneChange replacement filter matches and rejects %s", (filter) => {
        let when: ProposedEventPredicate;
        let matchingEvent: ProposedEvent;
        let nonMatchingEvent: ProposedEvent;

        if (filter === "object") {
            const matchingReplacement = replacementCard("zone-change-bear-object", "Bear Object Filter", creaturesInAnyZone, {
                kind: "replace",
                when: { kind: "zoneChange", object: { kind: "hasSubtype", type: "Bear" } },
                action: { kind: "skip" },
                description: "",
            });
            const matchingSetup = setupWithReplacements([matchingReplacement]);
            matchingEvent = {
                kind: "zoneChange",
                object: matchingSetup.creatureCard,
                from: "battlefield",
                to: "graveyard",
                cause: { kind: "sacrifice", source: "a test" },
            };

            const nonMatchingReplacement = replacementCard("zone-change-angel-object", "Angel Object Filter", creaturesInAnyZone, {
                kind: "replace",
                when: { kind: "zoneChange", object: { kind: "hasSubtype", type: "Angel" } },
                action: { kind: "skip" },
                description: "",
            });
            const nonMatchingSetup = setupWithReplacements([nonMatchingReplacement]);
            nonMatchingEvent = {
                kind: "zoneChange",
                object: nonMatchingSetup.creatureCard,
                from: "battlefield",
                to: "graveyard",
                cause: { kind: "sacrifice", source: "a test" },
            };

            expect(replacementCount(matchingSetup.state, matchingEvent)).toBe(1);
            expect(replacementCount(nonMatchingSetup.state, nonMatchingEvent)).toBe(0);
            return;
        }

        switch (filter) {
            case "from":
                when = { kind: "zoneChange", from: "battlefield" };
                break;
            case "to":
                when = { kind: "zoneChange", to: "graveyard" };
                break;
            case "cause":
                when = { kind: "zoneChange", cause: ["sacrifice"] };
                break;
        }

        const replacement = replacementCard(`zone-change-${filter}-filter`, `${filter} filter`, creaturesInAnyZone, {
            kind: "replace",
            when,
            action: { kind: "skip" },
            description: "",
        });
        const { state, creatureCard } = setupWithReplacements([replacement]);
        const baseEvent: ProposedEvent = {
            kind: "zoneChange",
            object: creatureCard,
            from: "battlefield",
            to: "graveyard",
            cause: { kind: "sacrifice", source: "a test" },
        };

        switch (filter) {
            case "from":
                matchingEvent = { ...baseEvent, from: "battlefield" };
                nonMatchingEvent = { ...baseEvent, from: "library" };
                break;
            case "to":
                matchingEvent = { ...baseEvent, to: "graveyard" };
                nonMatchingEvent = { ...baseEvent, to: "exile" };
                break;
            case "cause":
                matchingEvent = { ...baseEvent, cause: { kind: "sacrifice", source: "a test" } };
                nonMatchingEvent = { ...baseEvent, cause: { kind: "discard", source: "a test" } };
                break;
        }

        expect(replacementCount(state, matchingEvent)).toBe(1);
        expect(replacementCount(state, nonMatchingEvent)).toBe(0);
    });

    test("affects limited to you leaves opponent player events alone", () => {
        const replacement = replacementCard(
            "your-draw-replacement",
            "Your Draw Replacement",
            { kind: "matchingPlayers", filter: { kind: "you" } },
            {
                kind: "replace",
                when: { kind: "drawCard", player: { kind: "anyPlayer" } },
                action: { kind: "skip" },
                description: "",
            },
        );
        const { state } = setupWithReplacements([replacement]);

        expect(replacementCount(state, { kind: "draw", player: alice })).toBe(1);
        expect(replacementCount(state, { kind: "draw", player: bob })).toBe(0);
    });

    test("affects limited to creatures you control leaves opponent creatures alone", () => {
        const replacement = replacementCard(
            "creatures-you-control-replacement",
            "Creatures You Control Replacement",
            {
                kind: "matchingObjects",
                filter: {
                    kind: "all",
                    of: [
                        { kind: "inZone", zone: "battlefield" },
                        { kind: "hasType", type: "Creature" },
                        { kind: "controlledBy", who: "you" },
                    ],
                },
            },
            {
                kind: "replace",
                when: { kind: "zoneChange", to: "graveyard" },
                action: { kind: "skip" },
                description: "",
            },
        );
        const initial = createGame(
            [replacement, bear],
            [
                { id: alice, deck: [replacement.id, bear.id] },
                { id: bob, deck: [bear.id] },
            ],
        );
        const source = putOnBattlefield(initial, replacement.id, alice);
        const aliceCreature = putOnBattlefield(source.state, bear.id, alice);
        const bobCreature = putOnBattlefield(aliceCreature.state, bear.id, bob);

        expect(
            replacementCount(bobCreature.state, {
                kind: "zoneChange",
                object: aliceCreature.object,
                from: "battlefield",
                to: "graveyard",
                cause: { kind: "sacrifice", source: "a test" },
            }),
        ).toBe(1);
        expect(
            replacementCount(bobCreature.state, {
                kind: "zoneChange",
                object: bobCreature.object,
                from: "battlefield",
                to: "graveyard",
                cause: { kind: "sacrifice", source: "a test" },
            }),
        ).toBe(0);
    });

    test("drawCard player filter replaces only that player's draws", () => {
        const replacement = replacementCard(
            "your-draw-filter-replacement",
            "Your Draw Filter Replacement",
            { kind: "matchingPlayers", filter: { kind: "anyPlayer" } },
            {
                kind: "replace",
                when: { kind: "drawCard", player: { kind: "you" } },
                action: { kind: "skip" },
                description: "",
            },
        );
        const { state } = setupWithReplacements([replacement]);

        expect(replacementCount(state, { kind: "draw", player: alice })).toBe(1);
        expect(replacementCount(state, { kind: "draw", player: bob })).toBe(0);
    });

});