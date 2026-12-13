import { describe, expect, test } from "vitest";
import { type FlowResult } from "../../src/core/result";
import { applyReplacementDecision, beginReplacement, performCardDraw } from "../../src/flow/replacement";
import { performStateBasedActions } from "../../src/flow/stateBasedActions";
import type { CardDefinition } from "../../src/model/cardDefinition";
import { snapshotObject } from "../../src/model/characteristics";
import type { StaticEffect } from "../../src/model/continuous";
import type { EffectContext, PrimitiveEffect } from "../../src/model/effects";
import type { GameEvent } from "../../src/model/events";
import { cardDefId, playerId, type ObjectId } from "../../src/model/ids";
import type { ReplacementModification } from "../../src/model/replacement";
import type { GameState, Target } from "../../src/model/state";
import { preparePrimitiveEffect } from "../../src/rules/effects";
import { detectTriggers } from "../../src/rules/triggers";
import { proposeZoneChange } from "../../src/rules/zoneChange";
import { createGame } from "../../src/setup";
import { moveObjectForTest as moveObject } from "../helpers";

const alice = playerId("alice");
const bob = playerId("bob");

const exileReplacement: CardDefinition = {
    id: cardDefId("exile-creatures-instead"),
    name: "Exile Replacer",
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
                        description: "If a creature would die, exile it instead.",
                    },
                ],
            },
            text: "If a creature would die, exile it instead.",
        },
    ],
};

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

const zeroToughnessCreature: CardDefinition = {
    ...bear,
    id: cardDefId("replacement-test-zero-toughness"),
    name: "Zero-Toughness Creature",
    power: 1,
    toughness: 0,
};

const diesTriggerCreature: CardDefinition = {
    ...bear,
    id: cardDefId("replacement-test-dies-trigger"),
    name: "Dies Trigger Creature",
    abilities: [
        {
            kind: "triggered",
            trigger: { event: "cardMoved", when: { kind: "cardMoved", from: "battlefield", to: "graveyard" } },
            targets: [],
            effects: [],
            triggerableZones: ["battlefield"],
            text: "When this creature dies, do nothing.",
        },
    ],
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

function enterWithReplacement(id: string, name: string, changes: { tapped?: boolean; counters?: Record<string, number> }): CardDefinition {
    return replacementCard(id, name, creaturesInAnyZone, {
        kind: "replace",
        when: { kind: "zoneChange", to: "battlefield" },
        action: { kind: "enterWith", changes },
        description: "",
    });
}

function putOnBattlefield(state: GameState, definitionId: CardDefinition["id"], owner = alice) {
    const card = state.players[owner]?.library.find((id) => state.objects[id]?.definitionId === definitionId);
    if (card === undefined) throw new Error(`Missing ${definitionId} in ${owner}'s library`);
    const moved = moveObject(state, card, "battlefield");
    if (!moved) throw new Error(`Unable to move ${definitionId} to the battlefield`);
    return { state: moved.state, object: moved.newId };
}

function setup(creatureDefinition: CardDefinition = bear): { state: GameState; source: ObjectId; creature: ObjectId } {
    const initial = createGame(
        [exileReplacement, bear, zeroToughnessCreature, diesTriggerCreature],
        [
            { id: alice, deck: [exileReplacement.id, creatureDefinition.id] },
            { id: bob, deck: [] },
        ],
    );
    const source = putOnBattlefield(initial, exileReplacement.id);
    const creature = putOnBattlefield(source.state, creatureDefinition.id);
    return { state: { ...creature.state, pending: null }, source: source.object, creature: creature.object };
}

function setupWithReplacements(replacements: readonly CardDefinition[], creatureDefinition: CardDefinition = bear, sourceController = alice): { state: GameState; creatureCard: ObjectId } {
    const replacementCards = replacements.map((replacement) => replacement.id);
    const initial = createGame(
        [...replacements, bear, zeroToughnessCreature, diesTriggerCreature],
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

function enterFromLibrary(state: GameState, card: ObjectId) {
    const snapshot = snapshotObject(state, card);
    if (!snapshot) throw new Error("Expected the entering card to have a snapshot");
    const event = proposeZoneChange(state, card, "battlefield", { kind: "effect" }, snapshot);
    if (!event) throw new Error("Expected the card to enter the battlefield");
    const result = beginReplacement(state, [event], { kind: "spellResolved" }, []);
    if (!result.ok) throw new Error(result.error);
    let currentState = result.state;
    const events = [...result.events];
    while (currentState.replacement && currentState.pending?.kind === "choose" && currentState.pending.then.kind === "chooseReplacementEffect") {
        const choice = currentState.pending.options[0];
        if (!choice) throw new Error("Expected a replacement effect choice");
        const selected = applyReplacementDecision(currentState, { kind: "choice", chosen: [choice] });
        if (!selected.ok) throw new Error(selected.error);
        currentState = selected.state;
        events.push(...selected.events);
    }
    if (currentState.replacement) throw new Error("Expected replacement processing to complete");
    const moved = events.find((event) => event.type === "cardMoved" && event.oldId === card);
    if (!moved || moved.type !== "cardMoved") throw new Error("Expected the card to enter the battlefield");
    return { state: currentState, events, newId: moved.newId };
}

function complete(result: FlowResult) {
    if (!result.ok) throw new Error(result.error);
    if (result.status === "waiting") throw new Error("Expected the effect to complete");
    return result;
}

function effectContext(state: GameState, source: ObjectId, targets: readonly (readonly Target[])[] = [], resumeAs: EffectContext["resumeAs"] = "stack"): EffectContext {
    const sourceSnapshot = snapshotObject(state, source);
    if (!sourceSnapshot) throw new Error("Expected effect source snapshot");
    return {
        source,
        controller: sourceSnapshot.controller,
        bindings: {},
        targets,
        legalTargets: targets.map((spec) => spec.map(() => true)),
        sourceSnapshot,
        sourceDescription: "an effect",
        resumeAs,
    };
}

function resolvePrimitiveThroughReplacement(state: GameState, ctx: EffectContext, effect: PrimitiveEffect) {
    const prepared = preparePrimitiveEffect(state, ctx, effect);
    if (!prepared.ok) throw new Error(prepared.error);
    const proposals = prepared.value.map((proposal) => {
        if (proposal.kind !== "proposed") throw new Error("Expected primitive effect to propose an event");
        return proposal.event;
    });
    return complete(beginReplacement(state, proposals, { kind: "resolveEffect" }));
}

function expectExiled(state: GameState, creature: ObjectId, definition: CardDefinition, events: readonly GameEvent[]): void {
    const moved = events.find((event) => event.type === "cardMoved" && event.oldId === creature);
    if (!moved || moved.type !== "cardMoved") throw new Error("Expected the creature to move zones");
    expect(moved).toMatchObject({ from: "battlefield", to: "exile" });
    expect(state.exile).toContain(moved.newId);
    expect(state.objects[moved.newId]).toMatchObject({ definitionId: definition.id, zone: "exile" });
    expect(events).toContainEqual(expect.objectContaining({ type: "replacementApplied", sourceName: "Exile Replacer" }));
}

describe("creature death replacement", () => {
    test("exiles a creature destroyed by an effect", () => {
        const { state, source, creature } = setup();
        const context = effectContext(state, source, [[{ kind: "object", id: creature }]]);
        const result = resolvePrimitiveThroughReplacement(state, context, { kind: "destroy", target: { kind: "target", spec: 0 } });

        expectExiled(result.state, creature, bear, result.events);
    });

    test("exiles a creature that dies due to zero toughness", () => {
        const { state, creature } = setup(zeroToughnessCreature);
        const result = performStateBasedActions(state);
        if (!result.ok) throw new Error(result.error);

        expectExiled(result.state, creature, zeroToughnessCreature, result.events);
    });

    test("exiles a creature that is sacrificed", () => {
        const { state, source, creature } = setup();
        const event = proposeZoneChange(state, creature, "graveyard", { kind: "sacrifice", source: "an effect" });
        if (!event) throw new Error("Expected sacrifice to propose a zone change");
        const context = effectContext(state, source, [], "replacement");
        const result = complete(beginReplacement(state, [event], { kind: "resolveEffect" }));
        expectExiled(result.state, creature, bear, result.events);
    });

    test("a replacement makes a creature enter tapped", () => {
        const tappedReplacement = enterWithReplacement("enter-tapped", "Enter Tapped", { tapped: true });
        const { state, creatureCard } = setupWithReplacements([tappedReplacement]);

        const result = enterFromLibrary(state, creatureCard);

        expect(result.state.objects[result.newId]).toMatchObject({ zone: "battlefield", tapped: true });
        expect(result.events).toContainEqual(expect.objectContaining({ type: "replacementApplied", sourceName: "Enter Tapped" }));
    });

    test("offers a yes/no choice for a sole optional replacement effect", () => {
        const optionalTappedReplacement = replacementCard("optional-enter-tapped", "Optional Enter Tapped", creaturesInAnyZone, {
            kind: "replace",
            when: { kind: "zoneChange", to: "battlefield" },
            action: { kind: "enterWith", changes: { tapped: true } },
            description: "It enters tapped.",
            isOptional: true,
        });
        const { state, creatureCard } = setupWithReplacements([optionalTappedReplacement]);
        const snapshot = snapshotObject(state, creatureCard);
        if (!snapshot) throw new Error("Expected the entering card to have a snapshot");
        const event = proposeZoneChange(state, creatureCard, "battlefield", { kind: "effect" }, snapshot);
        if (!event) throw new Error("Expected the card to enter the battlefield");

        const prompted = beginReplacement(state, [event], { kind: "spellResolved" });
        if (!prompted.ok) throw new Error(prompted.error);
        expect(prompted.status).toBe("waiting");
        expect(prompted.state.pending).toMatchObject({
            kind: "yesNo",
            then: { kind: "chooseReplacementEffect" },
        });

        const accepted = applyReplacementDecision(prompted.state, { kind: "optional", chosen: true });
        if (!accepted.ok) throw new Error(accepted.error);
        const acceptedMove = accepted.events.find((gameEvent) => gameEvent.type === "cardMoved" && gameEvent.oldId === creatureCard);
        expect(acceptedMove).toMatchObject({ type: "cardMoved", to: "battlefield" });
        if (!acceptedMove || acceptedMove.type !== "cardMoved") throw new Error("Expected the creature to enter the battlefield");
        expect(accepted.state.objects[acceptedMove.newId]).toMatchObject({ zone: "battlefield", tapped: true });
        expect(accepted.events).toContainEqual(expect.objectContaining({ type: "replacementApplied", sourceName: "Optional Enter Tapped" }));

        const declined = applyReplacementDecision(prompted.state, { kind: "optional", chosen: false });
        if (!declined.ok) throw new Error(declined.error);
        const declinedMove = declined.events.find((gameEvent) => gameEvent.type === "cardMoved" && gameEvent.oldId === creatureCard);
        expect(declinedMove).toMatchObject({ type: "cardMoved", to: "battlefield" });
        if (!declinedMove || declinedMove.type !== "cardMoved") throw new Error("Expected the creature to enter the battlefield");
        expect(declined.state.objects[declinedMove.newId]).toMatchObject({ zone: "battlefield", tapped: false });
        expect(declined.events).not.toContainEqual(expect.objectContaining({ type: "replacementApplied", sourceName: "Optional Enter Tapped" }));
    });

    test("applies a replacement affecting creatures on the battlefield as a creature enters", () => {
        const tappedReplacement = replacementCard(
            "enter-tapped-battlefield-creatures",
            "Enter Tapped",
            {
                kind: "matchingObjects",
                filter: { kind: "hasType", type: "Creature" },
                zones: ["battlefield"],
            },
            {
                kind: "replace",
                when: { kind: "zoneChange", to: "battlefield" },
                action: { kind: "enterWith", changes: { tapped: true } },
                description: "",
            },
        );
        const { state, creatureCard } = setupWithReplacements([tappedReplacement]);

        const result = enterFromLibrary(state, creatureCard);

        expect(result.state.objects[result.newId]).toMatchObject({ zone: "battlefield", tapped: true });
        expect(result.events).toContainEqual(expect.objectContaining({ type: "replacementApplied", sourceName: "Enter Tapped" }));
    });

    test("a replacement makes a creature enter with counters", () => {
        const counterReplacement = enterWithReplacement("enter-with-counter", "Enter With Counter", { counters: { "+1/+1": 2 } });
        const { state, creatureCard } = setupWithReplacements([counterReplacement]);

        const result = enterFromLibrary(state, creatureCard);

        expect(result.state.objects[result.newId]).toMatchObject({ zone: "battlefield", counters: { "+1/+1": 2 } });
        expect(result.events).toContainEqual(expect.objectContaining({ type: "replacementApplied", sourceName: "Enter With Counter" }));
    });

    test("applies each matching replacement once in timestamp order", () => {
        const first = enterWithReplacement("first-counter-replacement", "First Counter Replacement", { counters: { "+1/+1": 1 } });
        const second = enterWithReplacement("second-counter-replacement", "Second Counter Replacement", { counters: { "+1/+1": 1 } });
        const { state, creatureCard } = setupWithReplacements([first, second]);

        const result = enterFromLibrary(state, creatureCard);
        const applied = result.events.filter((event) => event.type === "replacementApplied");

        expect(result.state.objects[result.newId]).toMatchObject({ counters: { "+1/+1": 2 } });
        expect(applied.map((event) => event.sourceName)).toEqual([first.name, second.name]);
    });

    test("does not trigger a dies ability when the destination is replaced", () => {
        const { state, source, creature } = setup(diesTriggerCreature);
        const context = effectContext(state, source, [[{ kind: "object", id: creature }]]);
        const destroyed = resolvePrimitiveThroughReplacement(state, context, { kind: "destroy", target: { kind: "target", spec: 0 } });
        const detected = detectTriggers(destroyed.state, destroyed.events);
        if (!detected.ok) throw new Error(detected.error);

        expectExiled(destroyed.state, creature, diesTriggerCreature, destroyed.events);
        expect(Object.values(detected.state.pendingTriggers).flat()).toHaveLength(0);
    });

    test("runs instead effects for the replacement's controller when a draw is replaced", () => {
        const drawReplacement = replacementCard(
            "replace-draw-for-life",
            "Bob's Draw Replacement",
            { kind: "matchingObjects", filter: { kind: "inZone", zone: "library" } },
            {
                kind: "replace",
                when: { kind: "zoneChange", cause: ["draw"] },
                action: { kind: "instead", do: [{ kind: "gainLife", who: { kind: "player", who: "controller" }, amount: 3 }] },
                description: "If a player would draw a card, instead they gain one life",
            },
        );
        const { state } = setupWithReplacements([drawReplacement], bear, bob);
        const source = state.players[alice]?.library[0];
        if (!source) throw new Error("Expected an object to use as the draw event context source");
        const result = complete(performCardDraw(state, alice, { kind: "resolveEffect" }));

        expect(result.state.players[bob]?.life).toBe(23);
        expect(result.state.players[alice]?.life).toBe(20);
        expect(result.state.players[alice]?.hand).toHaveLength(0);
        expect(result.events).toContainEqual({ type: "lifeChanged", player: bob, delta: 3 });
        expect(result.events).not.toContainEqual(expect.objectContaining({ type: "cardDrawn", player: alice }));
    });
});
