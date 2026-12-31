import { describe, expect, test } from "vitest";
import { clearStateProperty } from "../../src";
import { submitAnswer } from "../../src/engine";
import { beginCombat, beginDeclareBlockers, processCombatDamage, startCombatDamage } from "../../src/flow/combat";
import { beginResolution } from "../../src/flow/resolution";
import type { CardDefinition } from "../../src/model/characteristics";
import { hasKeyword, snapshotObject } from "../../src/model/characteristics";
import type { StaticEffect } from "../../src/model/continuous";
import type { ProposedEventPredicate } from "../../src/model/evaluation/predicates";
import type { GameEvent } from "../../src/model/events";
import { cardDefId, nextID, playerId, type ObjectId, type StackId } from "../../src/model/ids";
import type { ReplacementModification } from "../../src/model/replacement";
import type { GameState, Target } from "../../src/model/state";
import { createGame } from "../../src/setup";
import { makeContinuousEffect, moveObjectForTest as moveObject } from "../helpers";

const alice = playerId("alice");
const bob = playerId("bob");

const creature = (id: string, power: number, toughness: number, abilities: CardDefinition["abilities"] = []): CardDefinition => ({
    id: cardDefId(id),
    name: id,
    cost: [{ kind: "mana", cost: { generic: 0, pips: [] } }],
    colors: [],
    supertypes: [],
    types: ["Creature"],
    subtypes: [],
    power,
    toughness,
    abilities,
});

function damageReplacement(id: string, name: string, affects: StaticEffect["affects"], when: ProposedEventPredicate, action: ReplacementModification["action"], isOptional = false): CardDefinition {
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
                effect: {
                    affects,
                    modifications: [
                        {
                            kind: "replace",
                            when,
                            action,
                            description: name,
                            ...(isOptional ? { isOptional: true } : {}),
                        },
                    ],
                },
                text: name,
            },
        ],
    };
}

function mustMoveToBattlefield(state: GameState, id: ObjectId) {
    const moved = moveObject(state, id, "battlefield");
    if (moved === null) throw new Error(`Could not move object ${id} to battlefield`);
    return moved;
}

function damageSummary(events: readonly GameEvent[]) {
    return events.filter((event): event is Extract<GameEvent, { type: "damageDealt" }> => event.type === "damageDealt").map((event) => [event.target, event.amount, event.isCombatDamage] as const);
}

function expectDamageSummary(events: readonly GameEvent[], expected: (readonly [Target, number, boolean])[]) {
    const actual = damageSummary(events);
    expect(actual).toHaveLength(expected.length);
    expect(actual).toEqual(expect.arrayContaining(expected));
}

function combatState(
    attackerDefinition: CardDefinition,
    blockerDefinitions: readonly CardDefinition[] = [],
    replacementDefinitions: readonly CardDefinition[] = [],
): { readonly state: GameState; readonly attacker: ObjectId; readonly blockers: readonly ObjectId[] } {
    const initial = createGame(
        [attackerDefinition, ...blockerDefinitions, ...replacementDefinitions],
        [
            { id: alice, deck: [attackerDefinition.id, ...replacementDefinitions.map((definition) => definition.id)] },
            { id: bob, deck: blockerDefinitions.map((definition) => definition.id) },
        ],
    );
    const attackerCard = initial.players[alice]?.library[0];
    if (attackerCard === undefined) throw new Error("Expected attacker in Alice's library");
    const attackerOnBattlefield = mustMoveToBattlefield(initial, attackerCard);

    let state = attackerOnBattlefield.state;
    const blockers: ObjectId[] = [];
    for (const _definition of blockerDefinitions) {
        const blockerCard = state.players[bob]?.library[0];
        if (blockerCard === undefined) throw new Error("Expected blocker in Bob's library");
        const blockerOnBattlefield = mustMoveToBattlefield(state, blockerCard);
        state = blockerOnBattlefield.state;
        blockers.push(blockerOnBattlefield.newId);
    }

    for (const definition of replacementDefinitions) {
        const replacementCard = state.players[alice]?.library.find((id) => state.objects[id]?.definitionId === definition.id);
        if (replacementCard === undefined) throw new Error(`Expected ${definition.name} in Alice's library`);
        state = mustMoveToBattlefield(state, replacementCard).state;
    }

    state = {
        ...state,
        players: {
            ...state.players,
            [alice]: { ...state.players[alice]!, life: 20 },
            [bob]: { ...state.players[bob]!, life: 20 },
        },
        turn: { ...state.turn, activePlayer: alice, step: "combatDamage" },
        combat: {
            rollback: null,
            attackers: {
                [attackerOnBattlefield.newId]: {
                    id: attackerOnBattlefield.newId,
                    attackTarget: { kind: "player", id: bob },
                    ...(blockers.length > 0 ? { blockingPlayer: bob, blockedBy: blockers } : {}),
                },
            },
        },
    };

    return { state, attacker: attackerOnBattlefield.newId, blockers };
}

describe("combat damage", () => {
    test("an unblocked attacker deals combat damage to the defending player", () => {
        const { state, attacker } = combatState(creature("attacker", 3, 2));

        const result = processCombatDamage(state);

        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.state.players[bob]?.life).toBe(17);
        expect(result.events).toEqual([
            {
                type: "damageDealt",
                source: attacker,
                sourceLki: snapshotObject(state, attacker),
                amount: 3,
                target: { kind: "player", id: bob },
                targetName: "bob",
                isCombatDamage: true,
            },
        ]);
    });

    describe("declare attackers", () => {
        test("a resolved spell preventing creatures from attacking also restricts creatures that enter later that turn", () => {
            const lateCreature = creature("late-creature", 2, 2, [{ kind: "keyword", keyword: "haste" }]);
            const restrictionSpell: CardDefinition = {
                id: cardDefId("no-attacks-this-turn"),
                name: "No Attacks This Turn",
                cost: [{ kind: "mana", cost: { generic: 0, pips: [] } }],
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
                                    modifications: [{ kind: "cantAttack" }],
                                    duration: "untilEndOfTurn",
                                },
                            },
                        ],
                        text: "Creatures can't attack this turn.",
                    },
                ],
            };
            const spellAbility = restrictionSpell.abilities[0];
            if (spellAbility?.kind !== "spell") throw new Error("Expected a spell ability");
            const initialState = createGame(
                [restrictionSpell, lateCreature],
                [
                    { id: alice, deck: [restrictionSpell.id, lateCreature.id] },
                    { id: bob, deck: [] },
                ],
            );
            const spellCard = initialState.players[alice]?.library.find((id) => initialState.objects[id]?.definitionId === restrictionSpell.id);
            if (spellCard === undefined) throw new Error("Expected the restriction spell in Alice's library");
            const spellOnStack = moveObject(initialState, spellCard, "stack");
            if (spellOnStack === null) throw new Error("Expected the spell to move to the stack");
            const [stackState, stackId] = nextID<StackId>(spellOnStack.state);
            const spellState: GameState = {
                ...stackState,
                stack: [
                    {
                        kind: "spell",
                        id: stackId,
                        controller: alice,
                        source: spellOnStack.newId,
                        targets: [],
                        ability: spellAbility,
                        bindings: {},
                    },
                ],
                priority: null,
            };

            const resolved = beginResolution(spellState);

            expect(resolved.ok).toBe(true);
            if (!resolved.ok) return;
            const lateCreatureCard = resolved.state.players[alice]?.library.find((id) => resolved.state.objects[id]?.definitionId === lateCreature.id);
            if (lateCreatureCard === undefined) throw new Error("Expected the late creature in Alice's library");
            const creatureOnBattlefield = mustMoveToBattlefield(resolved.state, lateCreatureCard);
            const state: GameState = clearStateProperty(
                {
                    ...creatureOnBattlefield.state,
                    turn: { ...creatureOnBattlefield.state.turn, activePlayer: alice, step: "declareAttackers" },
                    pending: null,
                },
                "combat",
            );

            const result = beginCombat(state);

            expect(result.ok).toBe(true);
            if (!result.ok) return;
            expect(result.state.combat).toBeUndefined();
            expect(result.state.pending).toBeNull();
        });

        test("a creature with a static ability that prevents attacking is not offered as an attacker", () => {
            const attackerDefinition = creature("restricted-attacker", 2, 2, [
                { kind: "keyword", keyword: "haste" },
                {
                    kind: "static",
                    activeZones: ["battlefield"],
                    text: "This creature can't attack.",
                    effect: {
                        affects: { kind: "self" },
                        modifications: [{ kind: "cantAttack" }],
                    },
                },
            ]);
            const { state: initialState } = combatState(attackerDefinition);
            const state: GameState = clearStateProperty(
                {
                    ...initialState,
                    turn: { ...initialState.turn, step: "declareAttackers" },
                    pending: null,
                },
                "combat",
            );

            const result = beginCombat(state);

            expect(result.ok).toBe(true);
            if (!result.ok) return;
            expect(result.state.combat).toBeUndefined();
            expect(result.state.pending).toBeNull();
        });
    });

    describe("declare blockers", () => {
        test("a creature with a static ability that prevents blocking can't block", () => {
            const restrictedBlocker = creature("restricted-blocker", 2, 2, [
                {
                    kind: "static",
                    activeZones: ["battlefield"],
                    text: "This creature can't block.",
                    effect: {
                        affects: { kind: "self" },
                        modifications: [{ kind: "cantBlock" }],
                    },
                },
            ]);
            const { state: initialState, attacker, blockers } = combatState(creature("attacker", 2, 2), [restrictedBlocker]);
            const blocker = blockers[0]!;
            const state: GameState = {
                ...initialState,
                turn: { ...initialState.turn, step: "declareBlockers" },
                combat: {
                    rollback: null,
                    attackers: {
                        [attacker]: { id: attacker, attackTarget: { kind: "player", id: bob } },
                    },
                },
            };

            const result = beginDeclareBlockers(state);

            expect(result.ok).toBe(true);
            if (!result.ok) return;
            expect(result.state.combat?.attackers[attacker]?.blockedBy).toBeUndefined();
            expect(result.events.some((event) => event.type === "blockDeclared" && event.blockerLki.id === blocker)).toBe(false);
        });

        test.each(["static", "continuous"] as const)("a creature whose flying is removed by a %s effect can be blocked without flying or reach", (effectKind) => {
            const flyingAttacker = creature("flying-attacker", 2, 2, [{ kind: "keyword", keyword: "flying" }]);
            const staticAbility = {
                kind: "static" as const,
                activeZones: ["battlefield" as const],
                effect: {
                    affects: {
                        kind: "matchingObjects" as const,
                        filter: { kind: "hasKeyword" as const, keyword: "flying" as const },
                    },
                    modifications: [{ kind: "removeKeywords" as const, keywords: ["flying" as const] }],
                },
                text: "",
            };
            const blockerDefinition = creature("ground-blocker", 2, 2, effectKind === "static" ? [staticAbility] : []);
            const { state: initialState, attacker, blockers } = combatState(flyingAttacker, [blockerDefinition]);
            const blocker = blockers[0]!;
            let state: GameState = {
                ...initialState,
                turn: { ...initialState.turn, step: "declareBlockers" },
                combat: {
                    rollback: null,
                    attackers: {
                        [attacker]: { id: attacker, attackTarget: { kind: "player", id: bob } },
                    },
                },
            };

            if (effectKind === "continuous") {
                const [nextState, effect] = makeContinuousEffect(state, {
                    source: blocker,
                    controller: bob,
                    affects: { kind: "objects", ids: [attacker] },
                    modification: { kind: "removeKeywords", keywords: ["flying"] },
                    duration: "permanent",
                    sourceName: "blocker",
                });
                state = { ...nextState, continuousEffects: [...nextState.continuousEffects, effect] };
            }

            expect(hasKeyword(state, attacker, "flying")).toBe(false);
            expect(hasKeyword(state, blocker, "flying")).toBe(false);

            const blockDecisionResult = beginDeclareBlockers(state);
            expect(blockDecisionResult.ok).toBe(true);
            if (!blockDecisionResult.ok) return;
            const decision = blockDecisionResult.state.pending;
            expect(decision?.kind).toBe("choose");
            if (decision?.kind !== "choose") return;
            const blockOption = decision.options.find((option) => option.value.kind === "object" && option.value.id === attacker);
            expect(blockOption).toBeDefined();
            if (!blockOption) return;

            const result = submitAnswer(blockDecisionResult.state, {
                player: bob,
                decision: decision.id,
                answer: { kind: "choose", selected: [blockOption.id] },
            });

            expect(result.ok).toBe(true);
            if (!result.ok) return;
            expect(result.state.combat?.attackers[attacker]?.blockedBy).toContain(blocker);
        });
    });

    test("a blocked attacker without trample damages its blocker but not the player", () => {
        const { state, attacker, blockers } = combatState(creature("attacker", 3, 4), [creature("blocker", 2, 2)]);
        const blocker = blockers[0]!;

        const result = processCombatDamage(state);

        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.state.objects[blocker]).toBeUndefined();
        const blockerMoved = result.events.find((event) => event.type === "cardMoved" && event.oldId === blocker);
        expect(blockerMoved).toMatchObject({
            type: "cardMoved",
            from: "battlefield",
            to: "graveyard",
            before: { id: blocker, damage: 3, zone: "battlefield" },
        });
        if (blockerMoved?.type !== "cardMoved") throw new Error("Expected the blocker to die");
        expect(result.state.players[bob]?.graveyard).toContain(blockerMoved.newId);
        expect(result.state.objects[attacker]?.damage).toBe(2);
        expect(result.state.players[bob]?.life).toBe(20);
        expectDamageSummary(result.events, [
            [{ kind: "object", id: blocker }, 3, true],
            [{ kind: "object", id: attacker }, 2, true],
        ]);
    });

    test("a zero-power blocked attacker takes damage from its blocker without dealing damage", () => {
        const { state, attacker, blockers } = combatState(creature("attacker", 0, 4), [creature("blocker", 2, 2)]);
        const blocker = blockers[0]!;

        const result = processCombatDamage(state);

        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.state.objects[attacker]?.damage).toBe(2);
        expect(result.state.objects[blocker]?.damage).toBe(0);
        expectDamageSummary(result.events, [[{ kind: "object", id: attacker }, 2, true]]);
    });

    test("a trampling attacker assigns lethal damage to its blocker and excess to the player", () => {
        const { state, attacker, blockers } = combatState(creature("trampler", 5, 5, [{ kind: "keyword", keyword: "trample" }]), [creature("blocker", 2, 2)]);
        const blocker = blockers[0]!;

        const result = processCombatDamage(state);

        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.state.objects[blocker]).toBeUndefined();
        const blockerMoved = result.events.find((event) => event.type === "cardMoved" && event.oldId === blocker);
        expect(blockerMoved).toMatchObject({
            type: "cardMoved",
            from: "battlefield",
            to: "graveyard",
            before: { id: blocker, damage: 2, zone: "battlefield" },
        });
        if (blockerMoved?.type !== "cardMoved") throw new Error("Expected the blocker to die");
        expect(result.state.players[bob]?.graveyard).toContain(blockerMoved.newId);
        expect(result.state.objects[attacker]?.damage).toBe(2);
        expect(result.state.players[bob]?.life).toBe(17);
        expectDamageSummary(result.events, [
            [{ kind: "object", id: blocker }, 2, true],
            [{ kind: "object", id: attacker }, 2, true],
            [{ kind: "player", id: bob }, 3, true],
        ]);
    });

    test("an attacker deals damage to only as many blockers as its power allows", () => {
        const { state, blockers } = combatState(creature("attacker", 3, 5), [creature("first-blocker", 0, 2), creature("second-blocker", 0, 2), creature("third-blocker", 0, 2)]);
        const result = startCombatDamage(state);

        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const decision = result.state.pending;
        expect(decision?.kind).toBe("order");
        if (decision?.kind !== "order") return;

        const ordered = submitAnswer(result.state, {
            player: alice,
            decision: decision.id,
            answer: { kind: "order", order: [0, 1, 2] },
        });

        expect(ordered.ok).toBe(true);
        if (!ordered.ok) return;
        expect(ordered.state.objects[blockers[0]!]).toBeUndefined();
        const firstBlockerMoved = ordered.events.find((event) => event.type === "cardMoved" && event.oldId === blockers[0]);
        expect(firstBlockerMoved).toMatchObject({
            type: "cardMoved",
            from: "battlefield",
            to: "graveyard",
            before: { id: blockers[0], damage: 2, zone: "battlefield" },
        });
        expect(ordered.state.objects[blockers[1]!]?.damage).toBe(1);
        expect(ordered.state.objects[blockers[2]!]?.damage).toBe(0);
        expectDamageSummary(ordered.events, [
            [{ kind: "object", id: blockers[0]! }, 2, true],
            [{ kind: "object", id: blockers[1]! }, 1, true],
        ]);
    });

    test("an attacker orders damage to multiple blockers and assigns remaining damage to the last", () => {
        const { state, attacker, blockers } = combatState(creature("attacker", 5, 5), [creature("first-blocker", 1, 2), creature("second-blocker", 1, 2)]);
        const result = startCombatDamage(state);

        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const decision = result.state.pending;
        expect(decision?.kind).toBe("order");
        if (decision?.kind !== "order") return;

        const ordered = submitAnswer(result.state, {
            player: alice,
            decision: decision.id,
            answer: { kind: "order", order: [1, 0] },
        });

        expect(ordered.ok).toBe(true);
        if (!ordered.ok) return;
        const firstBlockerMoved = ordered.events.find((event) => event.type === "cardMoved" && event.oldId === blockers[0]);
        const secondBlockerMoved = ordered.events.find((event) => event.type === "cardMoved" && event.oldId === blockers[1]);
        expect(ordered.state.objects[blockers[0]!]).toBeUndefined();
        expect(ordered.state.objects[blockers[1]!]).toBeUndefined();
        expect(firstBlockerMoved).toMatchObject({
            type: "cardMoved",
            from: "battlefield",
            to: "graveyard",
            before: { id: blockers[0], damage: 3, zone: "battlefield" },
        });
        expect(secondBlockerMoved).toMatchObject({
            type: "cardMoved",
            from: "battlefield",
            to: "graveyard",
            before: { id: blockers[1], damage: 2, zone: "battlefield" },
        });
        if (firstBlockerMoved?.type !== "cardMoved" || secondBlockerMoved?.type !== "cardMoved") {
            throw new Error("Expected both blockers to die");
        }
        expect(ordered.state.players[bob]?.graveyard).toContain(firstBlockerMoved.newId);
        expect(ordered.state.players[bob]?.graveyard).toContain(secondBlockerMoved.newId);
        expect(ordered.state.objects[attacker]?.damage).toBe(2);
        expectDamageSummary(ordered.events, [
            [{ kind: "object", id: blockers[1]! }, 2, true],
            [{ kind: "object", id: attacker }, 1, true],
            [{ kind: "object", id: blockers[0]! }, 3, true],
            [{ kind: "object", id: attacker }, 1, true],
        ]);
    });

    test("preventing damage to the attacker leaves the rest of the combat damage batch intact", () => {
        const attackerDefinition = { ...creature("attacker", 3, 4), subtypes: ["Attacker"] };
        const replacement = damageReplacement(
            "prevent-attacker-damage",
            "Prevent Attacker Damage",
            { kind: "matchingObjects", filter: { kind: "hasType", type: "Creature" } },
            { kind: "damageObject", target: { kind: "hasSubtype", type: "Attacker" }, isCombatDamage: true },
            { kind: "modifyAmount", ops: [{ op: "set", value: 0 }] },
        );
        const { state, attacker, blockers } = combatState(attackerDefinition, [creature("blocker", 2, 4)], [replacement]);
        const blocker = blockers[0]!;

        const result = processCombatDamage(state);

        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.state.objects[attacker]?.damage).toBe(0);
        expect(result.state.objects[blocker]?.damage).toBe(3);
        expectDamageSummary(result.events, [[{ kind: "object", id: blocker }, 3, true]]);
    });

    test("combat damage pauses for a replacement choice and resumes with priority after combat is cleared", () => {
        const affectsPlayers: StaticEffect["affects"] = { kind: "matchingPlayers", filter: { kind: "anyPlayer" } };
        const prevent = damageReplacement(
            "prevent-player-combat-damage",
            "Prevent Combat Damage",
            affectsPlayers,
            { kind: "damagePlayer", target: { kind: "anyPlayer" }, isCombatDamage: true },
            { kind: "modifyAmount", ops: [{ op: "set", value: 0 }] },
        );
        const convert = damageReplacement(
            "convert-player-combat-damage",
            "Convert Combat Damage",
            affectsPlayers,
            { kind: "damagePlayer", target: { kind: "anyPlayer" }, isCombatDamage: true },
            {
                kind: "instead",
                do: [{ kind: "gainLife", who: { kind: "player", who: "controller" }, amount: 1 }],
            },
        );
        const { state } = combatState(creature("attacker", 3, 2), [], [prevent, convert]);

        const waiting = processCombatDamage(state);

        expect(waiting.ok).toBe(true);
        if (!waiting.ok || waiting.state.pending?.kind !== "choose") return;
        expect(waiting.state.combat).toBeUndefined();
        const prevention = waiting.state.pending.options.find((option) => option.label.includes(prevent.name));
        expect(prevention).toBeDefined();
        if (!prevention) return;

        const resumed = submitAnswer(waiting.state, {
            player: bob,
            decision: waiting.state.pending.id,
            answer: { kind: "choose", selected: [prevention.id] },
        });

        expect(resumed.ok).toBe(true);
        if (!resumed.ok) return;
        expect(resumed.state.combat).toBeUndefined();
        expect(resumed.state.pending?.kind).toBe("priority");
        expect(resumed.state.pending?.player).toBe(alice);
        expect(resumed.state.replacement).toBeUndefined();
        expect(resumed.state.priority?.holder).toBe(alice);
        expect(resumed.state.players[bob]?.life).toBe(20);
    });

    test("reports each combat damage event once after the final replacement choice", () => {
        const attackerDefinition = { ...creature("attacker", 3, 4), subtypes: ["Attacker"] };
        const replacement = damageReplacement(
            "optionally-reduce-attacker-damage",
            "Optionally Reduce Attacker Damage",
            { kind: "matchingObjects", filter: { kind: "hasType", type: "Creature" } },
            { kind: "damageObject", target: { kind: "hasSubtype", type: "Attacker" }, isCombatDamage: true },
            { kind: "modifyAmount", ops: [{ op: "set", value: 1 }] },
            true,
        );
        const { state, attacker, blockers } = combatState(attackerDefinition, [creature("blocker", 2, 4)], [replacement]);
        const blocker = blockers[0]!;

        const waiting = processCombatDamage(state);

        expect(waiting.ok).toBe(true);
        if (!waiting.ok || waiting.state.pending?.kind !== "yesNo") return;
        expect(damageSummary(waiting.events)).toHaveLength(0);

        const resumed = submitAnswer(waiting.state, {
            player: alice,
            decision: waiting.state.pending.id,
            answer: { kind: "yesNo", value: true },
        });

        expect(resumed.ok).toBe(true);
        if (!resumed.ok) return;
        expect(damageSummary(resumed.events)).toEqual([
            [{ kind: "object", id: attacker }, 1, true],
            [{ kind: "object", id: blocker }, 3, true],
        ]);
        expect(resumed.state.objects[blocker]?.damage).toBe(3);
        expect(resumed.state.objects[attacker]?.damage).toBe(1);
    });

    test("runs both instead follow-ups in a batch when the first follow-up asks a question", () => {
        const attackerDefinition = { ...creature("attacker", 3, 4), subtypes: ["Attacker"] };
        const blockerDefinition = { ...creature("blocker", 2, 2), subtypes: ["Blocker"] };
        const firstReplacement = damageReplacement(
            "ask-before-gaining-life",
            "Ask Before Gaining Life",
            { kind: "matchingObjects", filter: { kind: "hasType", type: "Creature" } },
            { kind: "damageObject", target: { kind: "hasSubtype", type: "Attacker" }, isCombatDamage: true },
            {
                kind: "instead",
                do: [
                    { kind: "askYesNo", who: { kind: "player", who: "controller" }, prompt: "Gain life?", bindAs: "gainLife" },
                    {
                        kind: "if",
                        condition: { kind: "flag", name: "gainLife" },
                        then: [{ kind: "gainLife", who: { kind: "player", who: "controller" }, amount: 4 }],
                    },
                ],
            },
        );
        const secondReplacement = damageReplacement(
            "gain-life-after-question",
            "Gain Life After Question",
            { kind: "matchingObjects", filter: { kind: "hasType", type: "Creature" } },
            { kind: "damageObject", target: { kind: "hasSubtype", type: "Blocker" }, isCombatDamage: true },
            {
                kind: "instead",
                do: [{ kind: "gainLife", who: { kind: "player", who: "controller" }, amount: 6 }],
            },
        );
        const { state } = combatState(attackerDefinition, [blockerDefinition], [firstReplacement, secondReplacement]);

        const waiting = processCombatDamage(state);

        expect(waiting.ok).toBe(true);
        if (!waiting.ok || waiting.state.pending?.kind !== "yesNo") return;
        expect(waiting.state.players[alice]?.life).toBe(20);
        expect(waiting.events).toHaveLength(0);

        const resumed = submitAnswer(waiting.state, {
            player: alice,
            decision: waiting.state.pending.id,
            answer: { kind: "yesNo", value: true },
        });

        expect(resumed.ok).toBe(true);
        if (!resumed.ok) return;
        expect(resumed.state.players[alice]?.life).toBe(30);
        expect(resumed.state.replacement).toBeUndefined();
        expect(resumed.state.combat).toBeUndefined();
        expect(resumed.events.filter((event) => event.type === "lifeChanged")).toEqual([
            { type: "lifeChanged", player: alice, delta: 4 },
            { type: "lifeChanged", player: alice, delta: 6 },
        ]);
        expect(damageSummary(resumed.events)).toHaveLength(0);
    });

    test("trample damage to the player can be prevented without preventing damage to the blocker", () => {
        const replacement = damageReplacement(
            "prevent-trample-player-damage",
            "Prevent Trample Player Damage",
            { kind: "matchingPlayers", filter: { kind: "anyPlayer" } },
            { kind: "damagePlayer", target: { kind: "anyPlayer" }, isCombatDamage: true },
            { kind: "modifyAmount", ops: [{ op: "set", value: 0 }] },
        );
        const { state, attacker, blockers } = combatState(creature("trampler", 5, 5, [{ kind: "keyword", keyword: "trample" }]), [creature("blocker", 2, 2)], [replacement]);
        const blocker = blockers[0]!;

        const result = processCombatDamage(state);

        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.state.objects[blocker]).toBeUndefined();
        expect(result.events).toContainEqual(
            expect.objectContaining({
                type: "cardMoved",
                oldId: blocker,
                from: "battlefield",
                to: "graveyard",
                before: expect.objectContaining({ id: blocker, damage: 2, zone: "battlefield" }),
            }),
        );
        expect(result.state.players[bob]?.life).toBe(20);
        expectDamageSummary(result.events, [
            [{ kind: "object", id: attacker }, 2, true],
            [{ kind: "object", id: blocker }, 2, true],
        ]);
    });
});
