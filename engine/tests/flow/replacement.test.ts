import { describe, expect, test, vi } from "vitest";
import { type FlowResult } from "../../src/core/result";
import { submitAnswer } from "../../src/engine";
import { playLand } from "../../src/flow/priority";
import { applyReplacementDecision, beginReplacement, handleOptionalReplacementDecision, performCardDraw, sortEvents } from "../../src/flow/replacement";
import { beginResolution } from "../../src/flow/resolution";
import { performStateBasedActions } from "../../src/flow/stateBasedActions";
import { advanceStep } from "../../src/flow/turn";
import type { CardDefinition } from "../../src/model/characteristics";
import { snapshotObject } from "../../src/model/characteristics";
import type { StaticEffect } from "../../src/model/continuous";
import type { Effect, EffectContext, PrimitiveEffect } from "../../src/model/effects";
import type { Amount } from "../../src/model/evaluation/amounts";
import * as amounts from "../../src/model/evaluation/amounts";
import type { ProposedEventPredicate } from "../../src/model/evaluation/predicates";
import type { GameEvent, ProposedEvent } from "../../src/model/events";
import { cardDefId, nextID, playerId, type ObjectId, type StackId } from "../../src/model/ids";
import type { AmountOp, ReplacementModification } from "../../src/model/replacement";
import type { GameState, Target } from "../../src/model/state";
import { preparePrimitiveEffect } from "../../src/rules/effects";
import { detectTriggers } from "../../src/rules/triggers";
import { proposeZoneChange } from "../../src/rules/zoneChange";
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

const planeswalker: CardDefinition = {
    ...bear,
    id: cardDefId("replacement-test-planeswalker"),
    name: "Replacement Test Planeswalker",
    colors: ["U"],
    types: ["Planeswalker"],
    subtypes: ["Test"],
    power: null,
    toughness: null,
};

const deathtouchSource: CardDefinition = {
    ...bear,
    id: cardDefId("replacement-test-deathtouch"),
    name: "Deathtouch Source",
    abilities: [
        { kind: "keyword", keyword: "deathtouch" },
        {
            kind: "triggered",
            trigger: { event: "damageDealt", when: { kind: "damageDealt" } },
            targets: [],
            effects: [],
            triggerableZones: ["battlefield"],
            text: "Whenever damage is dealt, do nothing.",
        },
    ],
};

const zeroToughnessCreature: CardDefinition = {
    ...bear,
    id: cardDefId("replacement-test-zero-toughness"),
    name: "Zero-Toughness Creature",
    power: 1,
    toughness: 0,
};

const indestructibleCreature: CardDefinition = {
    ...bear,
    id: cardDefId("replacement-test-indestructible-creature"),
    name: "Indestructible Creature",
    abilities: [{ kind: "keyword", keyword: "indestructible" }],
};

const zeroToughnessIndestructibleCreature: CardDefinition = {
    ...indestructibleCreature,
    id: cardDefId("replacement-test-zero-toughness-indestructible-creature"),
    name: "Indestructible Zero-Toughness Creature",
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
        action: { kind: "asEnters", do: [{ kind: "enterWith", changes }] },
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

function setupWithReplacements(replacements: readonly CardDefinition[], creatureDefinition: CardDefinition = bear, sourceController = alice): { state: GameState; creatureCard: ObjectId } {
    const replacementCards = replacements.map((replacement) => replacement.id);
    const initial = createGame(
        [...replacements, creatureDefinition, bear, zeroToughnessCreature, diesTriggerCreature],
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

function setup(creatureDefinition: CardDefinition = bear): { state: GameState; source: ObjectId; creature: ObjectId } {
    const initial = createGame(
        [exileReplacement, creatureDefinition, bear, zeroToughnessCreature, diesTriggerCreature],
        [
            { id: alice, deck: [exileReplacement.id, creatureDefinition.id] },
            { id: bob, deck: [] },
        ],
    );
    const source = putOnBattlefield(initial, exileReplacement.id);
    const creature = putOnBattlefield(source.state, creatureDefinition.id);
    return { state: { ...creature.state, pending: null }, source: source.object, creature: creature.object };
}

function damageReplacement(id: string, name: string, affects: StaticEffect["affects"], when: ProposedEventPredicate, action: ReplacementModification["action"]): CardDefinition {
    return replacementCard(id, name, affects, {
        kind: "replace",
        when,
        action,
        description: name,
    });
}

function amountModificationReplacement(id: string, name: string, ops: AmountOp<Amount>[], times?: Amount): CardDefinition {
    return replacementCard(
        id,
        name,
        { kind: "matchingPlayers", filter: { kind: "anyPlayer" } },
        {
            kind: "replace",
            when: { kind: "gainLife", player: { kind: "anyPlayer" } },
            action: { kind: "modifyAmount", ops, ...(times !== undefined ? { times } : {}) },
            description: "Modify gained life amounts.",
        },
    );
}

function putSpellOnStack(state: GameState, definition: CardDefinition, targets: readonly (readonly Target[])[] = []) {
    const spellCard = state.players[alice]?.library.find((id) => state.objects[id]?.definitionId === definition.id);
    if (spellCard === undefined) throw new Error(`Missing ${definition.name} in Alice's library`);
    const moved = moveObject(state, spellCard, "stack");
    if (!moved) throw new Error(`Unable to move ${definition.name} to the stack`);
    const ability = definition.abilities.find((candidate) => candidate.kind === "spell");
    if (!ability || ability.kind !== "spell") throw new Error(`${definition.name} needs a spell ability`);
    const [nextState, stackId] = nextID<StackId>(moved.state);
    return {
        state: {
            ...nextState,
            priority: null,
            stack: [...nextState.stack, { kind: "spell" as const, id: stackId, controller: alice, source: moved.newId, targets, ability, bindings: {} }],
        },
        source: moved.newId,
    };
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
    while (currentState.replacement) {
        const decision = currentState.pending;
        if (decision?.kind === "choose" && decision.then.kind === "chooseReplacementEffect") {
            const choice = decision.options[0];
            if (!choice) throw new Error("Expected a replacement effect choice");
            const selected = applyReplacementDecision(currentState, [choice]);
            if (!selected.ok) throw new Error(selected.error);
            currentState = selected.state;
            events.push(...selected.events);
        } else if (decision?.kind === "yesNo" && decision.then.kind === "optionalReplacementEffect") {
            const selected = handleOptionalReplacementDecision(currentState, true);
            if (!selected.ok) throw new Error(selected.error);
            currentState = selected.state;
            events.push(...selected.events);
        } else {
            throw new Error("Expected a replacement effect decision");
        }
    }
    const moved = events.find((gameEvent) => gameEvent.type === "cardMoved" && gameEvent.oldId === card);
    if (!moved || moved.type !== "cardMoved") throw new Error("Expected the card to enter the battlefield");
    return { state: currentState, events, newId: moved.newId };
}

function replaceDrawWithEffects(id: string, name: string, effects: Effect[]): CardDefinition {
    return replacementCard(
        id,
        name,
        { kind: "matchingPlayers", filter: { kind: "anyPlayer" } },
        {
            kind: "replace",
            when: { kind: "drawCard" },
            action: { kind: "instead", do: effects },
            description: `Replace a draw with ${name}'s effect.`,
        },
    );
}

function replaceDrawWithLife(id: string, name: string, amount: number): CardDefinition {
    return replacementCard(
        id,
        name,
        { kind: "matchingPlayers", filter: { kind: "anyPlayer" } },
        {
            kind: "replace",
            when: { kind: "drawCard" },
            action: { kind: "instead", do: [{ kind: "gainLife", who: { kind: "player", who: "controller" }, amount }] },
            description: `Replace a draw with ${name}'s effect.`,
        },
    );
}

function setupDrawState(replacements: readonly CardDefinition[], librarySize: number, extraCards: readonly CardDefinition[] = []): GameState {
    const state = createGame(
        [...replacements, ...extraCards, bear],
        [
            { id: alice, deck: [...replacements.map((replacement) => replacement.id), ...extraCards.map((card) => card.id), ...Array.from({ length: librarySize }, () => bear.id)] },
            { id: bob, deck: [] },
        ],
    );
    return replacements.reduce((current, replacement) => putOnBattlefield(current, replacement.id).state, state);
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

describe("replacement event ordering", () => {
    test("selects the active player's event first, preserving order for that player", () => {
        const state = createGame(
            [],
            [
                { id: alice, deck: [] },
                { id: bob, deck: [] },
            ],
        );
        const activeBobState = { ...state, turn: { ...state.turn, activePlayer: bob } };
        const aliceEvent = { kind: "draw", player: alice } satisfies ProposedEvent;
        const firstBobEvent = { kind: "draw", player: bob } satisfies ProposedEvent;
        const secondBobEvent = { kind: "draw", player: bob } satisfies ProposedEvent;

        expect(sortEvents(activeBobState, [aliceEvent, firstBobEvent, secondBobEvent])[0]).toBe(firstBobEvent);
    });
});

describe("replacement flow", () => {
    test("offers a yes/no choice for a sole optional replacement effect", () => {
        const optionalTappedReplacement = replacementCard("optional-enter-tapped", "Optional Enter Tapped", creaturesInAnyZone, {
            kind: "replace",
            when: { kind: "zoneChange", to: "battlefield" },
            action: { kind: "asEnters", do: [{ kind: "enterWith", changes: { tapped: true } }] },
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
            then: { kind: "optionalReplacementEffect" },
        });

        const accepted = handleOptionalReplacementDecision(prompted.state, true);
        if (!accepted.ok) throw new Error(accepted.error);
        const acceptedMove = accepted.events.find((gameEvent) => gameEvent.type === "cardMoved" && gameEvent.oldId === creatureCard);
        expect(acceptedMove).toMatchObject({ type: "cardMoved", to: "battlefield" });
        if (!acceptedMove || acceptedMove.type !== "cardMoved") throw new Error("Expected the creature to enter the battlefield");
        expect(accepted.state.objects[acceptedMove.newId]).toMatchObject({ zone: "battlefield", tapped: true });
        expect(accepted.events).toContainEqual(expect.objectContaining({ type: "replacementApplied", sourceName: "Optional Enter Tapped" }));

        const declined = handleOptionalReplacementDecision(prompted.state, false);
        if (!declined.ok) throw new Error(declined.error);
        const declinedMove = declined.events.find((gameEvent) => gameEvent.type === "cardMoved" && gameEvent.oldId === creatureCard);
        expect(declinedMove).toMatchObject({ type: "cardMoved", to: "battlefield" });
        if (!declinedMove || declinedMove.type !== "cardMoved") throw new Error("Expected the creature to enter the battlefield");
        expect(declined.state.objects[declinedMove.newId]).toMatchObject({ zone: "battlefield", tapped: false });
        expect(declined.events).not.toContainEqual(expect.objectContaining({ type: "replacementApplied", sourceName: "Optional Enter Tapped" }));
    });

    test("asks the optional replacement's controller when the event affects an opponent", () => {
        const optionalDrawReplacement = replacementCard(
            "optional-opponent-draw",
            "Optional Opponent Draw",
            { kind: "matchingPlayers", filter: { kind: "anyPlayer" } },
            {
                kind: "replace",
                when: { kind: "drawCard" },
                action: { kind: "instead", do: [{ kind: "gainLife", who: { kind: "player", who: "controller" }, amount: 1 }] },
                description: "You may replace that draw.",
                isOptional: true,
            },
        );
        const state = setupDrawState([optionalDrawReplacement], 0);

        const waiting = performCardDraw(state, bob, { kind: "spellResolved" });

        if (!waiting.ok || waiting.status !== "waiting" || waiting.state.pending?.kind !== "yesNo") throw new Error("Expected an optional replacement decision");
        expect(waiting.state.pending.player).toBe(alice);
    });

    test("asks the optional replacement's controller after it is selected from a choice", () => {
        const optionalDrawReplacement = replacementCard(
            "optional-selected-opponent-draw",
            "Optional Selected Draw",
            { kind: "matchingPlayers", filter: { kind: "anyPlayer" } },
            {
                kind: "replace",
                when: { kind: "drawCard" },
                action: { kind: "instead", do: [{ kind: "gainLife", who: { kind: "player", who: "controller" }, amount: 1 }] },
                description: "You may replace that draw.",
                isOptional: true,
            },
        );
        const mandatoryDrawReplacement = replaceDrawWithLife("mandatory-opponent-draw", "Mandatory Opponent Draw", 2);
        const state = setupDrawState([optionalDrawReplacement, mandatoryDrawReplacement], 0);

        const choice = performCardDraw(state, bob, { kind: "spellResolved" });

        if (!choice.ok || choice.status !== "waiting" || choice.state.pending?.kind !== "choose") throw new Error("Expected a replacement effect choice");
        const optional = choice.state.pending.options.find((option) => option.label.includes(optionalDrawReplacement.name));
        if (!optional) throw new Error("Expected the optional replacement to be offered");
        const selected = submitAnswer(choice.state, {
            player: bob,
            decision: choice.state.pending.id,
            answer: { kind: "choose", selected: [optional.id] },
        });

        if (!selected.ok || selected.state.pending?.kind !== "yesNo") throw new Error("Expected the selected optional replacement decision");
        expect(selected.state.pending.player).toBe(alice);
    });

    test("rejects wrong players and stale decision IDs for replacement pick and yes/no decisions", () => {
        const firstDrawReplacement = replaceDrawWithLife("validate-draw-choice-one", "Draw Choice One", 1);
        const secondDrawReplacement = replaceDrawWithLife("validate-draw-choice-two", "Draw Choice Two", 2);
        const state = setupDrawState([firstDrawReplacement, secondDrawReplacement], 0);
        const pick = performCardDraw(state, alice, { kind: "spellResolved" });
        if (!pick.ok || pick.status !== "waiting" || pick.state.pending?.kind !== "choose") throw new Error("Expected a replacement pick decision");
        const pickDecision = pick.state.pending;
        const pickOption = pickDecision.options[0];
        if (!pickOption) throw new Error("Expected a replacement option");

        expect(
            submitAnswer(pick.state, {
                player: bob,
                decision: pickDecision.id,
                answer: { kind: "choose", selected: [pickOption.id] },
            }).ok,
        ).toBe(false);
        expect(
            submitAnswer(pick.state, {
                player: alice,
                decision: (pickDecision.id + 1) as typeof pickDecision.id,
                answer: { kind: "choose", selected: [pickOption.id] },
            }).ok,
        ).toBe(false);
        expect(pick.state.pending?.id).toBe(pickDecision.id);

        const optionalReplacement = replacementCard(
            "validate-optional-draw",
            "Validate Optional Draw",
            { kind: "matchingPlayers", filter: { kind: "anyPlayer" } },
            {
                kind: "replace",
                when: { kind: "drawCard" },
                action: { kind: "instead", do: [{ kind: "gainLife", who: { kind: "player", who: "controller" }, amount: 1 }] },
                description: "You may replace that draw.",
                isOptional: true,
            },
        );
        const optionalState = setupDrawState([optionalReplacement], 0);
        const yesNo = performCardDraw(optionalState, alice, { kind: "spellResolved" });
        if (!yesNo.ok || yesNo.status !== "waiting" || yesNo.state.pending?.kind !== "yesNo") throw new Error("Expected a replacement yes/no decision");
        const yesNoDecision = yesNo.state.pending;

        expect(
            submitAnswer(yesNo.state, {
                player: bob,
                decision: yesNoDecision.id,
                answer: { kind: "yesNo", value: true },
            }).ok,
        ).toBe(false);
        expect(
            submitAnswer(yesNo.state, {
                player: alice,
                decision: (yesNoDecision.id + 1) as typeof yesNoDecision.id,
                answer: { kind: "yesNo", value: true },
            }).ok,
        ).toBe(false);
        expect(yesNo.state.pending?.id).toBe(yesNoDecision.id);
    });

    test("declining two optional replacements lets the original event happen unchanged", () => {
        const optionalTappedReplacement = replacementCard("declined-optional-tap", "Optional Tap Replacement", creaturesInAnyZone, {
            kind: "replace",
            when: { kind: "zoneChange", to: "battlefield" },
            action: { kind: "asEnters", do: [{ kind: "enterWith", changes: { tapped: true } }] },
            description: "It enters tapped.",
            isOptional: true,
        });
        const optionalCounterReplacement = replacementCard("declined-optional-counter", "Optional Counter Replacement", creaturesInAnyZone, {
            kind: "replace",
            when: { kind: "zoneChange", to: "battlefield" },
            action: { kind: "asEnters", do: [{ kind: "enterWith", changes: { counters: { "+1/+1": 1 } } }] },
            description: "It enters with a +1/+1 counter.",
            isOptional: true,
        });
        const { state, creatureCard } = setupWithReplacements([optionalTappedReplacement, optionalCounterReplacement]);
        const snapshot = snapshotObject(state, creatureCard);
        if (!snapshot) throw new Error("Expected the entering card to have a snapshot");
        const event = proposeZoneChange(state, creatureCard, "battlefield", { kind: "effect" }, snapshot);
        if (!event) throw new Error("Expected the card to enter the battlefield");

        const first = beginReplacement(state, [event], { kind: "spellResolved" });
        if (!first.ok || first.state.pending?.kind !== "choose") throw new Error("Expected a replacement effect choice");
        const firstOptional = first.state.pending.options.find((option) => option.label.includes(optionalTappedReplacement.name));
        if (!firstOptional) throw new Error("Expected the optional tap replacement to be offered");
        const selectedFirst = submitAnswer(first.state, {
            player: alice,
            decision: first.state.pending.id,
            answer: { kind: "choose", selected: [firstOptional.id] },
        });
        if (!selectedFirst.ok || selectedFirst.state.pending?.kind !== "yesNo") throw new Error("Expected the first optional decision");

        const declinedFirst = submitAnswer(selectedFirst.state, {
            player: alice,
            decision: selectedFirst.state.pending.id,
            answer: { kind: "yesNo", value: false },
        });
        if (!declinedFirst.ok || declinedFirst.state.pending?.kind !== "yesNo") throw new Error("Expected the second optional decision");
        expect(declinedFirst.state.pending.prompt).toContain("counter");

        const declinedSecond = submitAnswer(declinedFirst.state, {
            player: alice,
            decision: declinedFirst.state.pending.id,
            answer: { kind: "yesNo", value: false },
        });
        if (!declinedSecond.ok) throw new Error(declinedSecond.error);
        const moved = declinedSecond.events.find((gameEvent) => gameEvent.type === "cardMoved" && gameEvent.oldId === creatureCard);
        if (!moved || moved.type !== "cardMoved") throw new Error("Expected the card to enter the battlefield");
        expect(moved.to).toBe("battlefield");
        expect(declinedSecond.state.objects[moved.newId]).toMatchObject({ tapped: false, counters: {} });
        expect(declinedSecond.events).not.toContainEqual(expect.objectContaining({ type: "replacementApplied" }));
    });

    test("asks the active player first when both players have replacement choices in one batch", () => {
        const first = replaceDrawWithLife("batch-draw-replacement-one", "Batch Draw Replacement One", 1);
        const second = replaceDrawWithLife("batch-draw-replacement-two", "Batch Draw Replacement Two", 2);
        const state = setupDrawState([first, second], 0);
        const activeBobState: GameState = { ...state, turn: { ...state.turn, activePlayer: bob } };

        const result = beginReplacement(
            activeBobState,
            [
                { kind: "draw", player: alice },
                { kind: "draw", player: bob },
            ],
            { kind: "spellResolved" },
        );

        if (!result.ok || result.status !== "waiting" || result.state.pending?.kind !== "choose") throw new Error("Expected a replacement choice");
        expect(result.state.pending.player).toBe(bob);
        const option = result.state.pending.options[0];
        if (!option) throw new Error("Expected a replacement option");
        const firstAnswered = submitAnswer(result.state, {
            player: bob,
            decision: result.state.pending.id,
            answer: { kind: "choose", selected: [option.id] },
        });
        if (!firstAnswered.ok || firstAnswered.state.pending?.kind !== "choose") throw new Error("Expected the other player's replacement choice");
        expect(firstAnswered.state.pending.player).toBe(alice);
    });

    test("asks whether to apply an optional replacement after it is selected from a choice", () => {
        const optionalTappedReplacement = replacementCard("optional-choice-enter-tapped", "Optional Enter Tapped", creaturesInAnyZone, {
            kind: "replace",
            when: { kind: "zoneChange", to: "battlefield" },
            action: { kind: "asEnters", do: [{ kind: "enterWith", changes: { tapped: true } }] },
            description: "It enters tapped.",
            isOptional: true,
        });
        const counterReplacement = enterWithReplacement("choice-enter-with-counter", "Enter With Counter", { counters: { "+1/+1": 1 } });
        const { state, creatureCard } = setupWithReplacements([optionalTappedReplacement, counterReplacement]);
        const snapshot = snapshotObject(state, creatureCard);
        if (!snapshot) throw new Error("Expected the entering card to have a snapshot");
        const event = proposeZoneChange(state, creatureCard, "battlefield", { kind: "effect" }, snapshot);
        if (!event) throw new Error("Expected the card to enter the battlefield");

        const prompted = beginReplacement(state, [event], { kind: "spellResolved" });
        if (!prompted.ok || prompted.state.pending?.kind !== "choose") throw new Error("Expected a replacement effect choice");
        const optionalChoice = prompted.state.pending.options.find((choice) => choice.label.includes("Optional Enter Tapped"));
        if (!optionalChoice) throw new Error("Expected the optional replacement to be offered");

        const selected = applyReplacementDecision(prompted.state, [optionalChoice]);
        if (!selected.ok) throw new Error(selected.error);
        expect(selected.state.pending).toMatchObject({ kind: "yesNo", then: { kind: "optionalReplacementEffect" } });

        const accepted = handleOptionalReplacementDecision(selected.state, true);
        if (!accepted.ok) throw new Error(accepted.error);
        const acceptedMove = accepted.events.find((gameEvent) => gameEvent.type === "cardMoved" && gameEvent.oldId === creatureCard);
        expect(acceptedMove).toMatchObject({ type: "cardMoved", to: "battlefield" });
        if (!acceptedMove || acceptedMove.type !== "cardMoved") throw new Error("Expected the creature to enter the battlefield");
        expect(accepted.state.objects[acceptedMove.newId]).toMatchObject({ zone: "battlefield", tapped: true, counters: { "+1/+1": 1 } });
        expect(accepted.events).toContainEqual(expect.objectContaining({ type: "replacementApplied", sourceName: "Optional Enter Tapped" }));
        expect(accepted.events).toContainEqual(expect.objectContaining({ type: "replacementApplied", sourceName: "Enter With Counter" }));

        const declined = handleOptionalReplacementDecision(selected.state, false);
        if (!declined.ok) throw new Error(declined.error);
        const declinedMove = declined.events.find((gameEvent) => gameEvent.type === "cardMoved" && gameEvent.oldId === creatureCard);
        expect(declinedMove).toMatchObject({ type: "cardMoved", to: "battlefield" });
        if (!declinedMove || declinedMove.type !== "cardMoved") throw new Error("Expected the creature to enter the battlefield");
        expect(declined.state.objects[declinedMove.newId]).toMatchObject({ zone: "battlefield", tapped: false, counters: { "+1/+1": 1 } });
        expect(declined.events).not.toContainEqual(expect.objectContaining({ type: "replacementApplied", sourceName: "Optional Enter Tapped" }));
        expect(declined.events).toContainEqual(expect.objectContaining({ type: "replacementApplied", sourceName: "Enter With Counter" }));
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

    test("holds an entering event while as-enters frames wait for a decision", () => {
        const enteringReplacement = replacementCard("choose-entering-state", "Choose Entering State", creaturesInAnyZone, {
            kind: "replace",
            when: { kind: "zoneChange", to: "battlefield" },
            action: {
                kind: "asEnters",
                do: [
                    { kind: "askYesNo", who: { kind: "player", who: "controller" }, prompt: "Enter tapped?", bindAs: "enterTapped" },
                    {
                        kind: "if",
                        condition: { kind: "flag", name: "enterTapped" },
                        then: [{ kind: "enterWith", changes: { tapped: true } }],
                        else: [{ kind: "enterWith", changes: { counters: { "+1/+1": 1 } } }],
                    },
                ],
            },
            description: "Choose how it enters.",
        });
        const { state, creatureCard } = setupWithReplacements([enteringReplacement]);
        const snapshot = snapshotObject(state, creatureCard);
        if (!snapshot) throw new Error("Expected the entering card to have a snapshot");
        const event = proposeZoneChange(state, creatureCard, "battlefield", { kind: "effect" }, snapshot);
        if (!event) throw new Error("Expected the creature to have a zone change");
        const result = beginReplacement(state, [event], { kind: "spellResolved" });

        if (!result.ok || result.status !== "waiting" || result.state.pending?.kind !== "yesNo") {
            throw new Error("Expected an enters-with decision");
        }
        expect(result.state.replacement?.entering?.event).toMatchObject({ kind: "zoneChange", object: creatureCard });

        const answered = submitAnswer(result.state, {
            player: alice,
            decision: result.state.pending.id,
            answer: { kind: "yesNo", value: true },
        });
        if (!answered.ok) throw new Error(answered.error);
        expect(answered.state.replacement).toBeUndefined();
        const moved = answered.events.find((event) => event.type === "cardMoved" && event.oldId === creatureCard);
        if (!moved || moved.type !== "cardMoved") throw new Error("Expected the creature to enter the battlefield");
        expect(answered.state.objects[moved.newId]).toMatchObject({ zone: "battlefield", tapped: true });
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
        const result = complete(performCardDraw(state, alice, { kind: "resolveEffect" }));

        expect(result.state.players[bob]?.life).toBe(23);
        expect(result.state.players[alice]?.life).toBe(20);
        expect(result.state.players[alice]?.hand).toHaveLength(0);
        expect(result.events).toContainEqual({ type: "lifeChanged", player: bob, delta: 3 });
        expect(result.events).not.toContainEqual(expect.objectContaining({ type: "cardDrawn", player: alice }));
    });

    test("draws exactly two cards when a draw is replaced with drawing two", () => {
        const drawTwoReplacement = replaceDrawWithEffects("replace-draw-with-two", "Draw Two Replacement", [{ kind: "draw", who: { kind: "player", who: "controller" }, count: 2 }]);
        const state = setupDrawState([drawTwoReplacement], 3);

        const result = complete(performCardDraw(state, alice, { kind: "spellResolved" }));

        expect(result.state.players[alice]?.hand).toHaveLength(2);
        expect(result.state.players[alice]?.library).toHaveLength(1);
        expect(result.events.filter((event) => event.type === "cardDrawn" && event.player === alice)).toHaveLength(2);
        expect(result.events.filter((event) => event.type === "replacementApplied" && event.sourceName === drawTwoReplacement.name)).toHaveLength(1);
    });

    test("applies the draw replacement separately to every card in a multi-card draw", () => {
        const drawReplacement = replaceDrawWithLife("replace-each-draw-with-life", "Draw for Life", 1);
        const drawSpell: CardDefinition = {
            ...bear,
            id: cardDefId("replacement-test-draw-two-spell"),
            name: "Draw Two Spell",
            types: ["Sorcery"],
            subtypes: [],
            power: null,
            toughness: null,
            abilities: [
                {
                    kind: "spell",
                    targets: [],
                    effects: [{ kind: "draw", who: { kind: "player", who: "controller" }, count: 2 }],
                    text: "Draw two cards.",
                },
            ],
        };
        const state = setupDrawState([drawReplacement], 2, [drawSpell]);
        const onStack = putSpellOnStack(state, drawSpell);

        const result = beginResolution(onStack.state);
        if (!result.ok || ("status" in result && result.status === "waiting")) throw new Error("Expected the draw spell to resolve");

        expect(result.state.players[alice]?.life).toBe(22);
        expect(result.state.players[alice]?.hand).toHaveLength(0);
        expect(result.state.players[alice]?.library).toHaveLength(2);
        expect(result.events.filter((event) => event.type === "replacementApplied" && event.sourceName === drawReplacement.name)).toHaveLength(2);
    });

    test("does not lose when an empty-library draw is replaced", () => {
        const drawReplacement = replaceDrawWithLife("replace-empty-draw-with-life", "Empty Draw Replacement", 1);
        const state = setupDrawState([drawReplacement], 0);

        const result = complete(performCardDraw(state, alice, { kind: "spellResolved" }));

        expect(result.state.players[alice]?.drewFromEmptyLibrary).toBe(false);
        expect(result.state.players[alice]?.life).toBe(21);
        expect(result.state.winner).toBeUndefined();
        expect(result.events).not.toContainEqual(expect.objectContaining({ type: "cardDrawn", player: alice }));
    });

    test("pauses for a draw-step replacement choice, then gives the active player priority", () => {
        const firstReplacement = replaceDrawWithLife("draw-step-life-one", "Draw Step Choice One", 1);
        const secondReplacement = replaceDrawWithLife("draw-step-life-two", "Draw Step Choice Two", 2);
        const state = setupDrawState([firstReplacement, secondReplacement], 1);
        const beforeDrawStep: GameState = {
            ...state,
            turn: { ...state.turn, number: 2, step: "upkeep" },
            priority: null,
            pending: null,
        };

        const waiting = advanceStep(beforeDrawStep, []);

        if (!waiting.ok || waiting.state.pending?.kind !== "choose") throw new Error("Expected a draw replacement choice");
        expect(waiting.state.turn.step).toBe("draw");
        const selected = waiting.state.pending.options.find((option) => option.label.includes(firstReplacement.name));
        if (!selected) throw new Error("Expected the first draw replacement to be offered");

        const resumed = submitAnswer(waiting.state, {
            player: alice,
            decision: waiting.state.pending.id,
            answer: { kind: "choose", selected: [selected.id] },
        });

        if (!resumed.ok) throw new Error(resumed.error);
        expect(resumed.state.turn.step).toBe("draw");
        expect(resumed.state.players[alice]?.life).toBe(21);
        expect(resumed.state.pending).toMatchObject({ kind: "priority", player: alice });
        expect(resumed.state.priority?.holder).toBe(alice);
    });

    test("tracks three nested replacement batches while followups wait for a decision", () => {
        const drawAgain: Effect[] = [{ kind: "draw", who: { kind: "player", who: "controller" }, count: 1 }];
        const first = replaceDrawWithEffects("nested-draw-first", "First Draw Replacement", drawAgain);
        const second = replaceDrawWithEffects("nested-draw-second", "Second Draw Replacement", drawAgain);
        const third = replaceDrawWithEffects("nested-draw-third", "Third Draw Replacement", [
            { kind: "askYesNo", who: { kind: "player", who: "controller" }, prompt: "Continue?", bindAs: "continue" },
            {
                kind: "if",
                condition: { kind: "flag", name: "continue" },
                then: [{ kind: "gainLife", who: { kind: "player", who: "controller" }, amount: 5 }],
            },
        ]);
        const { state } = setupWithReplacements([first, second, third]);

        const firstChoice = performCardDraw(state, alice, { kind: "spellResolved" });
        if (!firstChoice.ok || firstChoice.status !== "waiting" || firstChoice.state.pending?.kind !== "choose") throw new Error("Expected a choice among the first draw replacements");
        const firstOption = firstChoice.state.pending.options.find((option) => option.label.includes(first.name));
        if (!firstOption) throw new Error("Expected the first replacement to be offered");
        const secondChoice = submitAnswer(firstChoice.state, {
            player: alice,
            decision: firstChoice.state.pending.id,
            answer: { kind: "choose", selected: [firstOption.id] },
        });
        if (!secondChoice.ok || secondChoice.state.pending?.kind !== "choose") throw new Error("Expected a choice among the remaining draw replacements");
        const secondOption = secondChoice.state.pending.options.find((option) => option.label.includes(second.name));
        if (!secondOption) throw new Error("Expected the second replacement to be offered");
        const waiting = submitAnswer(secondChoice.state, {
            player: alice,
            decision: secondChoice.state.pending.id,
            answer: { kind: "choose", selected: [secondOption.id] },
        });

        if (!waiting.ok || !waiting.state.pending) throw new Error("Expected the nested replacement follow-up to wait for a decision");
        expect(waiting.state.pending).toMatchObject({ kind: "yesNo", then: { kind: "resolveReplacementEffect", bindAs: "continue" } });

        const nestedBatchIds = [];
        let currentBatch = waiting.state.replacement;
        while (currentBatch) {
            nestedBatchIds.push(currentBatch.replacementBatchId);
            expect(currentBatch.followUps).not.toHaveLength(0);
            currentBatch = currentBatch.parent;
        }
        expect(nestedBatchIds).toHaveLength(3);
        expect(new Set(nestedBatchIds).size).toBe(3);

        const resumed = submitAnswer(waiting.state, {
            player: alice,
            decision: waiting.state.pending.id,
            answer: { kind: "yesNo", value: true },
        });

        if (!resumed.ok) throw new Error(resumed.error);
        expect(resumed.state.players[alice]?.life).toBe(25);
        expect(resumed.state.replacement).toBeUndefined();
    });
});

describe("replacement flow coverage", () => {
    test.each([
        ["set", [{ op: "set", value: 5 }], 25],
        ["add", [{ op: "add", value: 3 }], 25],
        ["subtract", [{ op: "subtract", value: 3 }], 20],
        ["multiply", [{ op: "multiply", value: 2, round: "down" }], 24],
    ] satisfies [string, AmountOp<Amount>[], number][])("modifies gained life with %s", (_label, ops, expectedLife) => {
        const replacement = amountModificationReplacement(`modify-life-${_label}`, `${_label} Life`, ops);
        const { state } = setupWithReplacements([replacement]);
        const source = Object.values(state.objects).find((object) => object.definitionId === replacement.id);
        if (!source) throw new Error("Expected the replacement source");

        const result = resolvePrimitiveThroughReplacement(state, effectContext(state, source.id), {
            kind: "gainLife",
            who: { kind: "player", who: "controller" },
            amount: 2,
        });

        expect(result.state.players[alice]?.life).toBe(expectedLife);
        if (_label !== "subtract") {
            expect(result.events).toContainEqual(expect.objectContaining({ type: "lifeChanged", player: alice }));
            expect(result.events).toContainEqual(expect.objectContaining({ type: "replacementApplied", sourceName: replacement.name }));
        } else {
            expect(result.events).toContainEqual(expect.objectContaining({ type: "eventSkipped", sourceName: replacement.name }));
        }
    });

    test("applies amount modifications the resolved number of times", () => {
        const replacement = amountModificationReplacement("repeat-life", "Repeat Life", [{ op: "add", value: 2 }], 3);
        const { state } = setupWithReplacements([replacement]);
        const source = Object.values(state.objects).find((object) => object.definitionId === replacement.id);
        if (!source) throw new Error("Expected the replacement source");

        const result = resolvePrimitiveThroughReplacement(state, effectContext(state, source.id), {
            kind: "gainLife",
            who: { kind: "player", who: "controller" },
            amount: 2,
        });

        expect(result.state.players[alice]?.life).toBe(28);
    });

    test("rounds multiplied amounts up or down", () => {
        const roundDown = amountModificationReplacement("round-life-down", "Round Life Down", [{ op: "multiply", value: 1.5, round: "down" }]);
        const roundDownSetup = setupWithReplacements([roundDown]);
        const roundDownSource = Object.values(roundDownSetup.state.objects).find((object) => object.definitionId === roundDown.id);
        if (!roundDownSource) throw new Error("Expected the round-down replacement source");
        const downResult = resolvePrimitiveThroughReplacement(roundDownSetup.state, effectContext(roundDownSetup.state, roundDownSource.id), {
            kind: "gainLife",
            who: { kind: "player", who: "controller" },
            amount: 3,
        });
        expect(downResult.state.players[alice]?.life).toBe(24);

        const roundUp = amountModificationReplacement("round-life-up", "Round Life Up", [{ op: "multiply", value: 1.5, round: "up" }]);
        const roundUpSetup = setupWithReplacements([roundUp]);
        const roundUpSource = Object.values(roundUpSetup.state.objects).find((object) => object.definitionId === roundUp.id);
        if (!roundUpSource) throw new Error("Expected the round-up replacement source");
        const upResult = resolvePrimitiveThroughReplacement(roundUpSetup.state, effectContext(roundUpSetup.state, roundUpSource.id), {
            kind: "gainLife",
            who: { kind: "player", who: "controller" },
            amount: 3,
        });
        expect(upResult.state.players[alice]?.life).toBe(25);
    });

    test("clamps modified amounts to zero", () => {
        const replacement = amountModificationReplacement("clamp-life", "Clamp Life", [{ op: "subtract", value: 5 }]);
        const { state } = setupWithReplacements([replacement]);
        const source = Object.values(state.objects).find((object) => object.definitionId === replacement.id);
        if (!source) throw new Error("Expected the replacement source");

        const result = resolvePrimitiveThroughReplacement(state, effectContext(state, source.id), {
            kind: "gainLife",
            who: { kind: "player", who: "controller" },
            amount: 2,
        });

        expect(result.state.players[alice]?.life).toBe(20);
        expect(result.events).not.toContainEqual(expect.objectContaining({ type: "lifeChanged", player: alice }));
    });

    test("exiles a creature destroyed by an effect", () => {
        const { state, source, creature } = setup();
        const context = effectContext(state, source, [[{ kind: "object", id: creature }]]);
        const result = resolvePrimitiveThroughReplacement(state, context, { kind: "destroy", target: { kind: "target", spec: 0 } });

        expectExiled(result.state, creature, bear, result.events);
    });

    test("an indestructible creature survives a destroy effect without asking about exile replacement", () => {
        const { state, source, creature } = setup(indestructibleCreature);
        const context = effectContext(state, source, [[{ kind: "object", id: creature }]]);
        const result = resolvePrimitiveThroughReplacement(state, context, { kind: "destroy", target: { kind: "target", spec: 0 } });

        expect(result.state.objects[creature]).toMatchObject({ definitionId: indestructibleCreature.id, zone: "battlefield" });
        expect(result.events).toContainEqual(expect.objectContaining({ type: "eventSkipped", sourceName: indestructibleCreature.name }));
        expect(result.events).not.toContainEqual(expect.objectContaining({ type: "replacementApplied", sourceName: "Exile Replacer" }));
        expect(result.events).not.toContainEqual(expect.objectContaining({ type: "cardMoved", oldId: creature }));
    });

    test("an indestructible creature survives lethal damage", () => {
        const { state, source, creature } = setup(indestructibleCreature);
        const context = effectContext(state, source, [[{ kind: "object", id: creature }]]);
        const result = resolvePrimitiveThroughReplacement(state, context, {
            kind: "damage",
            to: { kind: "target", spec: 0 },
            amount: 2,
        });

        expect(result.state.objects[creature]).toMatchObject({ definitionId: indestructibleCreature.id, zone: "battlefield", damage: 2 });
        expect(result.events).not.toContainEqual(expect.objectContaining({ type: "cardMoved", oldId: creature }));
    });

    test("an indestructible creature is still exiled when sacrificed", () => {
        const { state, creature } = setup(indestructibleCreature);
        const event = proposeZoneChange(state, creature, "graveyard", { kind: "sacrifice", source: "an effect" });
        if (!event) throw new Error("Expected sacrifice to propose a zone change");

        const result = complete(beginReplacement(state, [event], { kind: "resolveEffect" }));

        expectExiled(result.state, creature, indestructibleCreature, result.events);
    });

    test("an indestructible creature with zero toughness is still exiled", () => {
        const { state, creature } = setup(zeroToughnessIndestructibleCreature);
        const result = performStateBasedActions(state);
        if (!result.ok) throw new Error(result.error);

        expectExiled(result.state, creature, zeroToughnessIndestructibleCreature, result.events);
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
        expect(result.events).toContainEqual(expect.objectContaining({ type: "replacementApplied", sourceName: "Enter Tapped", objectName: bear.name }));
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
                action: { kind: "asEnters", do: [{ kind: "enterWith", changes: { tapped: true } }] },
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

    test("does not trigger a dies ability when the destination is replaced", () => {
        const { state, source, creature } = setup(diesTriggerCreature);
        const context = effectContext(state, source, [[{ kind: "object", id: creature }]]);
        const destroyed = resolvePrimitiveThroughReplacement(state, context, { kind: "destroy", target: { kind: "target", spec: 0 } });
        const detected = detectTriggers(destroyed.state, destroyed.events);
        if (!detected.ok) throw new Error(detected.error);

        expectExiled(destroyed.state, creature, diesTriggerCreature, destroyed.events);
        expect(Object.values(detected.state.pendingTriggers).flat()).toHaveLength(0);
    });

    test.each([
        ["doubled", [{ op: "multiply", value: 2, round: "down" }], 14],
        ["reduced", [{ op: "subtract", value: 1 }], 18],
        ["set", [{ op: "set", value: 4 }], 16],
    ] satisfies [string, AmountOp<Amount>[], number][])("damage to a player can be %s", (_label, ops, expectedLife) => {
        const replacement = damageReplacement(
            `damage-player-${_label}`,
            `${_label} Player Damage`,
            { kind: "matchingPlayers", filter: { kind: "anyPlayer" } },
            { kind: "damagePlayer", target: { kind: "anyPlayer" } },
            { kind: "modifyAmount", ops },
        );
        const { state } = setupWithReplacements([replacement]);
        const source = Object.values(state.objects).find((object) => object.definitionId === replacement.id);
        if (!source) throw new Error("Expected a damage source");
        const sourceSnapshot = snapshotObject(state, source.id);
        if (!sourceSnapshot) throw new Error("Expected a source snapshot");

        const result = complete(
            beginReplacement(
                state,
                [
                    {
                        kind: "damagePlayer",
                        source: sourceSnapshot,
                        target: bob,
                        amount: 3,
                        isCombatDamage: false,
                    },
                ],
                { kind: "resolveEffect" },
            ),
        );

        expect(result.state.players[bob]?.life).toBe(expectedLife);
        expect(result.events).toContainEqual(
            expect.objectContaining({
                type: "damageDealt",
                amount: expectedLife === 14 ? 6 : expectedLife === 18 ? 2 : 4,
                target: { kind: "player", id: bob },
            }),
        );
    });

    test.each([
        ["doubled", [{ op: "multiply", value: 2, round: "down" }], 6],
        ["reduced", [{ op: "subtract", value: 1 }], 2],
        ["set", [{ op: "set", value: 4 }], 4],
    ] satisfies [string, AmountOp<Amount>[], number][])("damage to a creature can be %s", (_label, ops, expectedDamage) => {
        const replacement = damageReplacement(
            `damage-creature-${_label}`,
            `${_label} Creature Damage`,
            { kind: "matchingObjects", filter: { kind: "hasType", type: "Creature" } },
            { kind: "damageObject", target: { kind: "hasType", type: "Creature" } },
            { kind: "modifyAmount", ops },
        );
        const { state } = setupWithReplacements([replacement]);
        const target = putOnBattlefield(state, bear.id, alice);
        const source = Object.values(target.state.objects).find((object) => object.definitionId === replacement.id);
        if (!source) throw new Error("Expected a damage source");
        const sourceSnapshot = snapshotObject(target.state, source.id);
        const targetSnapshot = snapshotObject(target.state, target.object);
        if (!sourceSnapshot || !targetSnapshot) throw new Error("Expected damage snapshots");

        const result = complete(
            beginReplacement(
                target.state,
                [
                    {
                        kind: "damageObject",
                        source: sourceSnapshot,
                        target: targetSnapshot,
                        amount: 3,
                        isCombatDamage: false,
                    },
                ],
                { kind: "resolveEffect" },
            ),
        );

        expect(result.state.objects[target.object]?.damage).toBe(expectedDamage);
        expect(result.events).toContainEqual(
            expect.objectContaining({
                type: "damageDealt",
                amount: expectedDamage,
                target: { kind: "object", id: target.object },
            }),
        );
    });

    test.each([
        ["doubled", [{ op: "multiply", value: 2, round: "down" }], 6],
        ["reduced", [{ op: "subtract", value: 1 }], 2],
        ["set", [{ op: "set", value: 4 }], 4],
    ] satisfies [string, AmountOp<Amount>[], number][])("damage to planeswalker loyalty can be %s", (_label, ops, expectedLoss) => {
        const replacement = damageReplacement(
            `damage-planeswalker-${_label}`,
            `${_label} Planeswalker Damage`,
            { kind: "matchingObjects", filter: { kind: "hasType", type: "Planeswalker" } },
            { kind: "damageObject", target: { kind: "hasType", type: "Planeswalker" } },
            { kind: "modifyAmount", ops },
        );
        const initial = createGame(
            [replacement, planeswalker],
            [
                { id: alice, deck: [replacement.id] },
                { id: bob, deck: [planeswalker.id] },
            ],
        );
        const source = putOnBattlefield(initial, replacement.id, alice);
        const target = putOnBattlefield(source.state, planeswalker.id, bob);
        const withLoyalty = {
            ...target.state,
            objects: {
                ...target.state.objects,
                [target.object]: {
                    ...target.state.objects[target.object]!,
                    counters: { loyalty: 10 },
                },
            },
        };
        const sourceSnapshot = snapshotObject(withLoyalty, source.object);
        const targetSnapshot = snapshotObject(withLoyalty, target.object);
        if (!sourceSnapshot || !targetSnapshot) throw new Error("Expected damage snapshots");

        const result = complete(
            beginReplacement(
                withLoyalty,
                [
                    {
                        kind: "damageObject",
                        source: sourceSnapshot,
                        target: targetSnapshot,
                        amount: 3,
                        isCombatDamage: false,
                    },
                ],
                { kind: "resolveEffect" },
            ),
        );

        expect(result.state.objects[target.object]?.counters.loyalty).toBe(10 - expectedLoss);
        expect(result.events).toContainEqual(
            expect.objectContaining({
                type: "damageDealt",
                amount: expectedLoss,
                target: { kind: "object", id: target.object },
            }),
        );
    });

    test("damage reduced to 0 or skipped emits no damage, triggers, or deathtouch", () => {
        const preventReplacement = damageReplacement(
            "prevent-damage-zero",
            "Prevent Damage",
            { kind: "matchingObjects", filter: { kind: "hasType", type: "Creature" } },
            { kind: "damageObject", target: { kind: "hasType", type: "Creature" } },
            { kind: "modifyAmount", ops: [{ op: "subtract", value: 3 }] },
        );
        const skipReplacement = damageReplacement(
            "skip-damage",
            "Skip Damage",
            { kind: "matchingObjects", filter: { kind: "hasType", type: "Creature" } },
            { kind: "damageObject", target: { kind: "hasType", type: "Creature" } },
            { kind: "skip" },
        );

        for (const replacement of [preventReplacement, skipReplacement]) {
            const initial = createGame(
                [replacement, deathtouchSource, bear],
                [
                    { id: alice, deck: [replacement.id, deathtouchSource.id] },
                    { id: bob, deck: [bear.id] },
                ],
            );
            const replacementSource = putOnBattlefield(initial, replacement.id, alice);
            const source = putOnBattlefield(replacementSource.state, deathtouchSource.id, alice);
            const target = putOnBattlefield(source.state, bear.id, bob);
            const sourceSnapshot = snapshotObject(target.state, source.object);
            const targetSnapshot = snapshotObject(target.state, target.object);
            if (!sourceSnapshot || !targetSnapshot) throw new Error("Expected damage snapshots");

            const result = complete(
                beginReplacement(
                    target.state,
                    [
                        {
                            kind: "damageObject",
                            source: sourceSnapshot,
                            target: targetSnapshot,
                            amount: 3,
                            isCombatDamage: false,
                        },
                    ],
                    { kind: "resolveEffect" },
                ),
            );

            expect(result.events).not.toContainEqual(expect.objectContaining({ type: "damageDealt" }));
            expect(result.state.objects[target.object]?.damage).toBe(0);
            expect(result.state.objects[target.object]?.tookDeathtouchDamageThisTurn).toBeUndefined();
            const detected = detectTriggers(result.state, result.events);
            if (!detected.ok) throw new Error(detected.error);
            expect(Object.values(detected.state.pendingTriggers).flat()).toHaveLength(0);
        }
    });

    test("damage reduced to 0 reports eventSkipped", () => {
        const replacement = damageReplacement(
            "prevent-player-damage",
            "Prevent Player Damage",
            { kind: "matchingPlayers", filter: { kind: "anyPlayer" } },
            { kind: "damagePlayer", target: { kind: "anyPlayer" } },
            { kind: "modifyAmount", ops: [{ op: "subtract", value: 3 }] },
        );
        const { state } = setupWithReplacements([replacement]);
        const source = Object.values(state.objects).find((object) => object.definitionId === replacement.id);
        if (!source) throw new Error("Expected a damage source");
        const sourceSnapshot = snapshotObject(state, source.id);
        if (!sourceSnapshot) throw new Error("Expected a source snapshot");

        const result = complete(
            beginReplacement(
                state,
                [
                    {
                        kind: "damagePlayer",
                        source: sourceSnapshot,
                        target: bob,
                        amount: 3,
                        isCombatDamage: false,
                    },
                ],
                { kind: "resolveEffect" },
            ),
        );

        expect(result.events).toContainEqual(expect.objectContaining({ type: "eventSkipped" }));
        expect(result.state.players[bob]?.life).toBe(20);
    });

    test("combat-only prevention leaves spell damage alone, and the reverse", () => {
        const combatPrevent = damageReplacement(
            "combat-prevent",
            "Combat Prevent",
            { kind: "matchingPlayers", filter: { kind: "anyPlayer" } },
            { kind: "damagePlayer", target: { kind: "anyPlayer" }, isCombatDamage: true },
            { kind: "modifyAmount", ops: [{ op: "set", value: 0 }] },
        );
        const spellPrevent = damageReplacement(
            "spell-prevent",
            "Spell Prevent",
            { kind: "matchingPlayers", filter: { kind: "anyPlayer" } },
            { kind: "damagePlayer", target: { kind: "anyPlayer" }, isCombatDamage: false },
            { kind: "modifyAmount", ops: [{ op: "set", value: 0 }] },
        );

        for (const { replacement, combat, expectedLife } of [
            { replacement: combatPrevent, combat: true, expectedLife: 20 },
            { replacement: combatPrevent, combat: false, expectedLife: 17 },
            { replacement: spellPrevent, combat: false, expectedLife: 20 },
            { replacement: spellPrevent, combat: true, expectedLife: 17 },
        ] as const) {
            const { state } = setupWithReplacements([replacement]);
            const source = Object.values(state.objects).find((object) => object.definitionId === replacement.id);
            if (!source) throw new Error("Expected a damage source");
            const sourceSnapshot = snapshotObject(state, source.id);
            if (!sourceSnapshot) throw new Error("Expected a source snapshot");

            const result = complete(
                beginReplacement(
                    state,
                    [
                        {
                            kind: "damagePlayer",
                            source: sourceSnapshot,
                            target: bob,
                            amount: 3,
                            isCombatDamage: combat,
                        },
                    ],
                    { kind: "resolveEffect" },
                ),
            );

            expect(result.state.players[bob]?.life).toBe(expectedLife);
        }
    });

    test("instead on damage runs its effects and deals nothing", () => {
        const replacement = damageReplacement(
            "instead-damage",
            "Instead Damage",
            { kind: "matchingPlayers", filter: { kind: "anyPlayer" } },
            { kind: "damagePlayer", target: { kind: "anyPlayer" } },
            {
                kind: "instead",
                do: [{ kind: "gainLife", who: { kind: "player", who: "controller" }, amount: 3 }],
            },
        );
        const { state } = setupWithReplacements([replacement]);
        const source = Object.values(state.objects).find((object) => object.definitionId === replacement.id);
        if (!source) throw new Error("Expected a damage source");
        const sourceSnapshot = snapshotObject(state, source.id);
        if (!sourceSnapshot) throw new Error("Expected a source snapshot");

        const result = complete(
            beginReplacement(
                state,
                [
                    {
                        kind: "damagePlayer",
                        source: sourceSnapshot,
                        target: bob,
                        amount: 3,
                        isCombatDamage: false,
                    },
                ],
                { kind: "resolveEffect" },
            ),
        );

        expect(result.state.players[bob]?.life).toBe(20);
        expect(result.state.players[alice]?.life).toBe(23);
        expect(result.events).not.toContainEqual(expect.objectContaining({ type: "damageDealt" }));
        expect(result.events).toContainEqual(expect.objectContaining({ type: "lifeChanged", player: alice, delta: 3 }));
    });

    test("competing damage replacements give different totals depending on which is chosen", () => {
        const addReplacement = damageReplacement(
            "add-two-damage",
            "Add Two Damage",
            { kind: "matchingPlayers", filter: { kind: "anyPlayer" } },
            { kind: "damagePlayer", target: { kind: "anyPlayer" } },
            { kind: "modifyAmount", ops: [{ op: "add", value: 2 }] },
        );
        const doubleReplacement = damageReplacement(
            "double-damage",
            "Double Damage",
            { kind: "matchingPlayers", filter: { kind: "anyPlayer" } },
            { kind: "damagePlayer", target: { kind: "anyPlayer" } },
            { kind: "modifyAmount", ops: [{ op: "multiply", value: 2, round: "down" }] },
        );
        const { state } = setupWithReplacements([addReplacement, doubleReplacement]);
        const source = Object.values(state.objects).find((object) => object.definitionId === addReplacement.id);
        if (!source) throw new Error("Expected a damage source");
        const sourceSnapshot = snapshotObject(state, source.id);
        if (!sourceSnapshot) throw new Error("Expected a source snapshot");
        const event: ProposedEvent = {
            kind: "damagePlayer",
            source: sourceSnapshot,
            target: bob,
            amount: 3,
            isCombatDamage: false,
        };

        const prompted = beginReplacement(state, [event], { kind: "combatDamage" });
        if (!prompted.ok || prompted.status !== "waiting" || prompted.state.pending?.kind !== "choose") {
            throw new Error("Expected competing damage replacements");
        }

        const addChoice = prompted.state.pending.options.find((choice) => choice.label.includes(addReplacement.name));
        const doubleChoice = prompted.state.pending.options.find((choice) => choice.label.includes(doubleReplacement.name));
        if (!addChoice || !doubleChoice) throw new Error("Expected both damage replacements");

        const afterAdd = submitAnswer(prompted.state, {
            player: bob,
            decision: prompted.state.pending.id,
            answer: { kind: "choose", selected: [addChoice.id] },
        });
        if (!afterAdd.ok) throw new Error(afterAdd.error);
        expect(afterAdd.state.players[bob]?.life).toBe(10);

        const afterDouble = submitAnswer(prompted.state, {
            player: bob,
            decision: prompted.state.pending.id,
            answer: { kind: "choose", selected: [doubleChoice.id] },
        });
        if (!afterDouble.ok) throw new Error(afterDouble.error);
        expect(afterDouble.state.players[bob]?.life).toBe(12);
    });

    test("skip on a move leaves the object in its zone and emits eventSkipped", () => {
        const skipMove = replacementCard("skip-creature-move", "Skip Creature Move", creaturesInAnyZone, {
            kind: "replace",
            when: { kind: "zoneChange", to: "graveyard" },
            action: { kind: "skip" },
            description: "Prevent this creature from moving to the graveyard.",
        });
        const { state: withReplacement, creatureCard } = setupWithReplacements([skipMove]);
        const onBattlefield = moveObject(withReplacement, creatureCard, "battlefield");
        if (!onBattlefield) throw new Error("Unable to move creature to battlefield");
        const event = proposeZoneChange(onBattlefield.state, onBattlefield.newId, "graveyard", { kind: "effect" });
        if (!event) throw new Error("Expected the creature move to be proposed");

        const result = complete(beginReplacement(onBattlefield.state, [event], { kind: "resolveEffect" }));

        expect(result.state.objects[onBattlefield.newId]).toMatchObject({ zone: "battlefield" });
        expect(result.state.battlefield).toContain(onBattlefield.newId);
        expect(result.events).not.toContainEqual(expect.objectContaining({ type: "cardMoved", oldId: onBattlefield.newId }));
        expect(result.events).toContainEqual(
            expect.objectContaining({
                type: "eventSkipped",
                sourceName: skipMove.name,
                event: expect.objectContaining({ kind: "zoneChange", object: onBattlefield.newId, to: "graveyard" }),
            }),
        );
    });

    test.each(["resolving", "fizzling"] as const)("exiles a spell that would go to the graveyard when %s", (outcome) => {
        const exileSpell = replacementCard(
            `exile-spell-on-${outcome}`,
            "Exile Spells",
            { kind: "matchingObjects", filter: { kind: "hasType", type: "Instant" } },
            {
                kind: "replace",
                when: { kind: "zoneChange", from: "stack", to: "graveyard" },
                action: { kind: "changeDestination", to: "exile" },
                description: "Exile this spell instead.",
            },
        );
        const spell: CardDefinition = {
            ...bear,
            id: cardDefId(`replacement-${outcome}-spell`),
            name: `Replacement ${outcome} Spell`,
            types: ["Instant"],
            subtypes: [],
            power: null,
            toughness: null,
            abilities: [
                {
                    kind: "spell",
                    targets: outcome === "fizzling" ? [{ filter: { kind: "object", filter: { kind: "hasType", type: "Creature" } }, minCount: 1, maxCount: 1 }] : [],
                    effects: [],
                    text: "",
                },
            ],
        };
        const { state, creatureCard } = setupWithReplacements([exileSpell], spell);
        const spellStack = putSpellOnStack(state, spell, outcome === "fizzling" ? [[{ kind: "object", id: creatureCard }]] : []);

        const result = beginResolution(spellStack.state);

        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const moved = result.events.find((event) => event.type === "cardMoved" && event.oldId === spellStack.source);
        expect(moved).toMatchObject({ type: "cardMoved", from: "stack", to: "exile" });
        if (!moved || moved.type !== "cardMoved") throw new Error("Expected the spell to move to exile");
        expect(result.state.exile).toContain(moved.newId);
        expect(result.state.objects[moved.newId]).toMatchObject({ definitionId: spell.id, zone: "exile" });
        expect(result.events).toContainEqual(expect.objectContaining({ type: "replacementApplied", sourceName: exileSpell.name }));
        if (outcome === "fizzling") {
            expect(result.events).toContainEqual(expect.objectContaining({ type: "stackEntryFizzles", reason: "lackOfTargets" }));
        } else {
            expect(result.events).toContainEqual(expect.objectContaining({ type: "stackEntryResolved" }));
            expect(result.events).not.toContainEqual(expect.objectContaining({ type: "stackEntryFizzles" }));
        }
    });

    test("redirects discard from an effect to exile", () => {
        const redirectDiscard = replacementCard("redirect-effect-discard", "Redirect Discard", creaturesInAnyZone, {
            kind: "replace",
            when: { kind: "zoneChange", from: "hand", to: "graveyard", cause: ["discard"] },
            action: { kind: "changeDestination", to: "exile" },
            description: "Exile a discarded creature instead.",
        });
        const { state: withReplacement } = setupWithReplacements([redirectDiscard]);
        const discardCard = withReplacement.players[alice]?.library[0];
        if (!discardCard) throw new Error("Expected a creature in Alice's library");
        const inHand = moveObject(withReplacement, discardCard, "hand");
        if (!inHand) throw new Error("Unable to move creature to hand");
        const source = Object.values(inHand.state.objects).find((object) => object.definitionId === redirectDiscard.id);
        if (!source) throw new Error("Expected the discard replacement on the battlefield");
        const context = {
            ...effectContext(inHand.state, source.id),
            bindings: { discarded: [{ kind: "object" as const, id: inHand.newId }] },
        };

        const result = resolvePrimitiveThroughReplacement(inHand.state, context, {
            kind: "discard",
            cards: { kind: "bound", name: "discarded" },
        });

        const moved = result.events.find((event) => event.type === "cardMoved" && event.oldId === inHand.newId);
        expect(moved).toMatchObject({ type: "cardMoved", from: "hand", to: "exile" });
        if (!moved || moved.type !== "cardMoved") throw new Error("Expected the discarded creature to move");
        expect(result.state.exile).toContain(moved.newId);
        expect(result.events).toContainEqual(expect.objectContaining({ type: "replacementApplied", sourceName: redirectDiscard.name }));
    });

    test("redirects cleanup discard to exile", () => {
        const redirectDiscard = replacementCard("redirect-cleanup-discard", "Redirect Cleanup Discard", creaturesInAnyZone, {
            kind: "replace",
            when: { kind: "zoneChange", from: "hand", to: "graveyard", cause: ["discard"] },
            action: { kind: "changeDestination", to: "exile" },
            description: "Exile a discarded creature instead.",
        });
        const initial = createGame(
            [redirectDiscard, bear],
            [
                { id: alice, deck: [redirectDiscard.id, ...Array.from({ length: 8 }, () => bear.id)] },
                { id: bob, deck: [] },
            ],
        );
        let state = putOnBattlefield(initial, redirectDiscard.id).state;
        for (let i = 0; i < 8; i++) {
            const card = state.players[alice]?.library.find((id) => state.objects[id]?.definitionId === bear.id);
            if (!card) throw new Error("Expected enough cards to exceed the hand size");
            const moved = moveObject(state, card, "hand");
            if (!moved) throw new Error("Unable to move a creature to hand");
            state = moved.state;
        }
        state = { ...state, turn: { ...state.turn, activePlayer: alice, step: "end" } };

        const cleanup = advanceStep(state, []);

        expect(cleanup.ok).toBe(true);
        if (!cleanup.ok || cleanup.state.pending?.kind !== "choose") return;
        const discardedOption = cleanup.state.pending.options[0];
        if (!discardedOption || discardedOption.value.kind !== "object") throw new Error("Expected a cleanup discard choice");
        const discardedObject = discardedOption.value.id;
        const result = submitAnswer(cleanup.state, {
            player: alice,
            decision: cleanup.state.pending.id,
            answer: { kind: "choose", selected: [discardedOption.id] },
        });

        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.state.players[alice]?.hand).toHaveLength(7);
        const moved = result.events.find((event) => event.type === "cardMoved" && event.oldId === discardedObject);
        expect(moved).toMatchObject({ type: "cardMoved", from: "hand", to: "exile" });
        if (!moved || moved.type !== "cardMoved") throw new Error("Expected the cleanup discard to move");
        expect(result.state.exile).toContain(moved.newId);
        expect(result.events).toContainEqual(expect.objectContaining({ type: "replacementApplied", sourceName: redirectDiscard.name }));
    });

    test("a land played with an enters-tapped replacement enters tapped without a tap event", () => {
        const tappedLand = replacementCard(
            "enter-tapped-land-replacement",
            "Enter Lands Tapped",
            { kind: "matchingObjects", filter: { kind: "hasType", type: "Land" } },
            {
                kind: "replace",
                when: { kind: "zoneChange", to: "battlefield", cause: ["playLand"] },
                action: { kind: "asEnters", do: [{ kind: "enterWith", changes: { tapped: true } }] },
                description: "Lands enter tapped.",
            },
        );
        const land: CardDefinition = {
            ...bear,
            id: cardDefId("replacement-test-land"),
            name: "Replacement Test Land",
            types: ["Land"],
            subtypes: ["Forest"],
            power: null,
            toughness: null,
        };
        const { state: withReplacement, creatureCard } = setupWithReplacements([tappedLand], land);
        const inHand = moveObject(withReplacement, creatureCard, "hand");
        if (!inHand) throw new Error("Unable to move land to hand");
        const state = {
            ...inHand.state,
            turn: { ...inHand.state.turn, activePlayer: alice, step: "precombatMain" as const },
            priority: { holder: alice, consecutivePasses: 0 },
        };

        const result = playLand(state, alice, inHand.newId);

        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const moved = result.events.find((event) => event.type === "cardMoved" && event.oldId === inHand.newId);
        expect(moved).toMatchObject({ type: "cardMoved", from: "hand", to: "battlefield", after: { tapped: true } });
        if (!moved || moved.type !== "cardMoved") throw new Error("Expected the land to enter the battlefield");
        expect(result.state.players[alice]?.landsPlayedThisTurn).toBe(1);
        expect(result.events).toContainEqual(expect.objectContaining({ type: "landPlayed", player: alice }));
        expect(result.events).not.toContainEqual(expect.objectContaining({ type: "permanentTapped", object: moved.newId }));
        expect(result.events).toContainEqual(expect.objectContaining({ type: "replacementApplied", sourceName: tappedLand.name }));
    });

    test("an object's own enters-tapped replacement applies before it is on the battlefield", () => {
        const selfEnteringCreature: CardDefinition = {
            ...bear,
            id: cardDefId("self-enter-tapped-creature"),
            name: "Self Enter Tapped Creature",
            abilities: [
                {
                    kind: "static",
                    activeZones: ["battlefield"],
                    effect: {
                        affects: { kind: "self" },
                        modifications: [
                            {
                                kind: "replace",
                                when: { kind: "zoneChange", to: "battlefield" },
                                action: { kind: "asEnters", do: [{ kind: "enterWith", changes: { tapped: true } }] },
                                description: "This creature enters tapped.",
                            },
                        ],
                    },
                    text: "This creature enters tapped.",
                },
            ],
        };
        const initial = createGame(
            [selfEnteringCreature],
            [
                { id: alice, deck: [selfEnteringCreature.id] },
                { id: bob, deck: [] },
            ],
        );
        const card = initial.players[alice]?.library[0];
        if (!card) throw new Error("Expected the self-replacing creature in Alice's library");

        const result = enterFromLibrary(initial, card);

        expect(result.state.objects[result.newId]).toMatchObject({ zone: "battlefield", tapped: true });
        expect(result.events).toContainEqual(expect.objectContaining({ type: "replacementApplied", sourceName: selfEnteringCreature.name }));
    });

    test("an object's own enters-with-counters replacement applies before it is on the battlefield", () => {
        const selfEnteringCreature: CardDefinition = {
            ...bear,
            id: cardDefId("self-enter-with-counter-creature"),
            name: "Self Enter With Counter Creature",
            abilities: [
                {
                    kind: "static",
                    activeZones: ["battlefield"],
                    effect: {
                        affects: { kind: "self" },
                        modifications: [
                            {
                                kind: "replace",
                                when: { kind: "zoneChange", to: "battlefield" },
                                action: { kind: "asEnters", do: [{ kind: "enterWith", changes: { counters: { "+1/+1": 2 } } }] },
                                description: "This creature enters with counters.",
                            },
                        ],
                    },
                    text: "This creature enters with two +1/+1 counters.",
                },
            ],
        };
        const initial = createGame(
            [selfEnteringCreature],
            [
                { id: alice, deck: [selfEnteringCreature.id] },
                { id: bob, deck: [] },
            ],
        );
        const card = initial.players[alice]?.library[0];
        if (!card) throw new Error("Expected the self-replacing creature in Alice's library");

        const result = enterFromLibrary(initial, card);

        expect(result.state.objects[result.newId]).toMatchObject({ zone: "battlefield", counters: { "+1/+1": 2 } });
        expect(result.events).toContainEqual(expect.objectContaining({ type: "replacementApplied", sourceName: selfEnteringCreature.name }));
    });

    test("a self-replacement on a permanent already on the battlefield applies only once", () => {
        const selfExilingPermanent: CardDefinition = {
            ...bear,
            id: cardDefId("self-exiling-permanent"),
            name: "Self Exiling Permanent",
            abilities: [
                {
                    kind: "static",
                    activeZones: ["battlefield"],
                    effect: {
                        affects: { kind: "self" },
                        modifications: [
                            {
                                kind: "replace",
                                when: { kind: "zoneChange", from: "battlefield", to: "graveyard" },
                                action: { kind: "changeDestination", to: "exile" },
                                description: "Exile this permanent instead.",
                            },
                        ],
                    },
                    text: "If this would go to a graveyard, exile it instead.",
                },
            ],
        };
        const initial = createGame(
            [selfExilingPermanent],
            [
                { id: alice, deck: [selfExilingPermanent.id] },
                { id: bob, deck: [] },
            ],
        );
        const onBattlefield = putOnBattlefield(initial, selfExilingPermanent.id);
        const event = proposeZoneChange(onBattlefield.state, onBattlefield.object, "graveyard", { kind: "effect" });
        if (!event) throw new Error("Expected a move for the self-replacing permanent");

        const result = complete(beginReplacement(onBattlefield.state, [event], { kind: "resolveEffect" }));

        expect(result.events.filter((gameEvent) => gameEvent.type === "replacementApplied" && gameEvent.sourceName === selfExilingPermanent.name)).toHaveLength(1);
        expect(result.state.objects[onBattlefield.object]).toBeUndefined();
        const moved = result.events.find((gameEvent) => gameEvent.type === "cardMoved" && gameEvent.oldId === onBattlefield.object);
        expect(moved).toMatchObject({ type: "cardMoved", from: "battlefield", to: "exile" });
    });

    test("an entering object's self-replacement applies before another object's replacement", () => {
        const selfCounterCreature: CardDefinition = {
            ...bear,
            id: cardDefId("self-counter-creature"),
            name: "Self Counter Creature",
            abilities: [
                {
                    kind: "static",
                    activeZones: ["battlefield"],
                    effect: {
                        affects: { kind: "self" },
                        modifications: [
                            {
                                kind: "replace",
                                when: { kind: "zoneChange", to: "battlefield" },
                                action: { kind: "asEnters", do: [{ kind: "enterWith", changes: { counters: { "+1/+1": 1 } } }] },
                                description: "This creature enters with a counter.",
                            },
                        ],
                    },
                    text: "This creature enters with a +1/+1 counter.",
                },
            ],
        };
        const otherCounterReplacement = enterWithReplacement("other-counter-replacement", "Other Counter Replacement", { counters: { "+1/+1": 1 } });
        const { state, creatureCard } = setupWithReplacements([otherCounterReplacement], selfCounterCreature);

        const result = enterFromLibrary(state, creatureCard);

        expect(result.state.objects[result.newId]).toMatchObject({ counters: { "+1/+1": 2 } });
        expect(result.events.filter((event) => event.type === "replacementApplied").map((event) => event.sourceName)).toEqual([selfCounterCreature.name, otherCounterReplacement.name]);
    });

    test("evaluates an enters-with counter amount in the replacement source's context", () => {
        const dynamicCounterReplacement = replacementCard("source-context-counter-replacement", "Source Context Counter Replacement", creaturesInAnyZone, {
            kind: "replace",
            when: { kind: "zoneChange", to: "battlefield" },
            action: { kind: "asEnters", do: [{ kind: "enterWith", changes: { counters: { "+1/+1": { kind: "bound", name: "counterAmount" } } } }] },
            description: "Enter with a source-context number of counters.",
        });
        const { state, creatureCard } = setupWithReplacements([dynamicCounterReplacement], bear, bob);
        const source = Object.values(state.objects).find((object) => object.definitionId === dynamicCounterReplacement.id);
        if (!source) throw new Error("Expected Bob's replacement source on the battlefield");
        const event = proposeZoneChange(state, creatureCard, "battlefield", { kind: "effect" });
        if (!event) throw new Error("Expected the entering creature to have a zone change");
        const resolveAmountSpy = vi.spyOn(amounts, "evalAmount");

        try {
            const result = complete(beginReplacement(state, [{ ...event, bindings: { counterAmount: 4 } }], { kind: "resolveEffect" }));
            const amountContext = resolveAmountSpy.mock.calls.map(([, context]) => context).find((context) => context.bindings.counterAmount === 4);
            const moved = result.events.find((gameEvent) => gameEvent.type === "cardMoved" && gameEvent.oldId === creatureCard);

            expect(result.state.objects[creatureCard]).toBeUndefined();
            expect(moved).toMatchObject({ type: "cardMoved", to: "battlefield", after: { counters: { "+1/+1": 4 } } });
            expect(amountContext).toMatchObject({ source: source.id, controller: bob, bindings: { counterAmount: 4 } });
        } finally {
            resolveAmountSpy.mockRestore();
        }
    });

    test("does not offer a replacement again when its condition stops matching", () => {
        const exileFromGraveyard = replacementCard("graveyard-to-exile-replacement", "Exile From Graveyard", creaturesInAnyZone, {
            kind: "replace",
            when: { kind: "zoneChange", to: "graveyard" },
            action: { kind: "changeDestination", to: "exile" },
            description: "Exile this creature instead.",
        });
        const { state: withReplacement, creatureCard } = setupWithReplacements([exileFromGraveyard]);
        const onBattlefield = moveObject(withReplacement, creatureCard, "battlefield");
        if (!onBattlefield) throw new Error("Unable to move creature to battlefield");
        const event = proposeZoneChange(onBattlefield.state, onBattlefield.newId, "graveyard", { kind: "effect" });
        if (!event) throw new Error("Expected the creature move to be proposed");

        const result = complete(beginReplacement(onBattlefield.state, [event], { kind: "resolveEffect" }));

        expect(result.events.filter((gameEvent) => gameEvent.type === "replacementApplied" && gameEvent.sourceName === exileFromGraveyard.name)).toHaveLength(1);
        const moved = result.events.find((gameEvent) => gameEvent.type === "cardMoved" && gameEvent.oldId === onBattlefield.newId);
        expect(moved).toMatchObject({ type: "cardMoved", from: "battlefield", to: "exile" });
        if (!moved || moved.type !== "cardMoved") throw new Error("Expected the creature to move to exile");
        expect(result.state.exile).toContain(moved.newId);
    });
});
