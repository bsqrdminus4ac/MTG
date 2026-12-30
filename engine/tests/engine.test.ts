import { describe, expect, test, vi } from "vitest";
import { applySequentially, fail, ok } from "../src/core/result";
import { applyAction, submitAnswer } from "../src/engine";
import type { AbilityOfKind } from "../src/model/abilities";
import type { CardDefinition } from "../src/model/characteristics";
import { getCharacteristics, snapshotObject } from "../src/model/characteristics";
import { anyTarget, permanentOfType, type TargetFilter } from "../src/model/effects";
import { cardDefId, playerId, type StackId } from "../src/model/ids";
import { getCachedCharacteristics, getMatchingObjects } from "../src/model/layers";
import type { GameState, StackEntry, Target } from "../src/model/state";
import { moveObject } from "../src/model/zones";
import { getLegalTargets } from "../src/rules/targeting";
import { createGame } from "../src/setup";
import { drawCard, makeContinuousEffect, moveObjectForTest } from "./helpers";

const alice = playerId("alice");
const bob = playerId("bob");

const bear: CardDefinition = {
  id: cardDefId("bear"),
  name: "Grizzly Bears",
  cost: [{ kind: "mana", cost: { generic: 1, pips: ["G"] } }],
  colors: ["G"],
  supertypes: [],
  types: ["Creature"],
  subtypes: ["Bear"],
  power: 2,
  toughness: 2,
  abilities: [],
};

const targetSpellAbility: AbilityOfKind<"spell"> = {
    kind: "spell",
    targets: [
        {
            filter: {
                kind: "player",
                filter: { kind: "anyPlayer" },
            },
            minCount: 1,
            maxCount: 1,
            targetName: "player",
        },
    ],
    effects: [],
    text: "",
};

const targetSpell: CardDefinition = {
    ...bear,
    id: cardDefId("target-spell"),
    name: "Target Spell",
    cost: [{ kind: "mana", cost: { generic: 0, pips: [] } }],
    types: ["Instant"],
    subtypes: [],
    power: null,
    toughness: null,
    abilities: [targetSpellAbility],
};

function newGame(): GameState {
  const deck = Array.from({ length: 5 }, () => bear.id);
  return createGame([bear], [{ id: alice, deck }, { id: bob, deck }]);
}

describe("setup", () => {
  test("builds libraries, life totals, and gives the first player priority", () => {
    const g = newGame();
    expect(g.players[alice]?.library).toHaveLength(5);
    expect(g.players[bob]?.life).toBe(20);
    expect(g.priority?.holder).toBe(alice);
  });
});

describe("applySequentially", () => {
  test("passes each resulting state forward and combines events", () => {
    const initial = newGame();
    const result = applySequentially(initial, [
      (state) => ok({ ...state, nextId: state.nextId + 1 }, [{ type: "lifeChanged", player: alice, delta: -1 }]),
      (state) => ok({ ...state, nextId: state.nextId + 1 }, [{ type: "lifeChanged", player: bob, delta: -1 }]),
    ]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.nextId).toBe(initial.nextId + 2);
    expect(result.events).toEqual([
      { type: "lifeChanged", player: alice, delta: -1 },
      { type: "lifeChanged", player: bob, delta: -1 },
    ]);
  });

  test("returns the first failure without invoking later steps", () => {
    const afterFailure = vi.fn(() => ok(newGame(), []));
    const result = applySequentially(newGame(), [
      () => fail("stop"),
      afterFailure,
    ]);

    expect(result).toEqual({ ok: false, error: "stop" });
    expect(afterFailure).not.toHaveBeenCalled();
  });
});

describe("zones", () => {
  test("moving an object issues a new id and removes the old one", () => {
    const g = newGame();
    const top = g.players[alice]!.library.at(-1)!;
    const moved = moveObject(g, top, "hand", { kind: "effect" })!;
    expect(moved.newId).not.toBe(top);
    expect(moved.state.objects[top]).toBeUndefined();
    expect(moved.state.players[alice]?.hand).toEqual([moved.newId]);
    expect(moved.state.players[alice]?.library).toHaveLength(4);
  });

  test("drawing from an empty library flags the player", () => {
    let g = newGame();
    for (let i = 0; i < 6; i++) g = drawCard(g, bob).state;
    expect(g.players[bob]?.hand).toHaveLength(5);
    expect(g.players[bob]?.drewFromEmptyLibrary).toBe(true);
  });
});

describe("layers", () => {
  test("a +1/+1 effect modifies a creature on the battlefield", () => {
    const g = newGame();
    const top = g.players[alice]!.library.at(-1)!;
    const { state, newId } = moveObjectForTest(g, top, "battlefield");
    const [nextState, buff] = makeContinuousEffect(state, {
        source: newId,
        controller: alice,
        affects: { kind: "objects", ids: [newId] },
        modification: { kind: "modifyPT", power: 1, toughness: 1 },
        duration: "untilEndOfTurn",
        sourceName: "",
    });
    const buffed = { ...nextState, continuousEffects: [buff] };
    expect(getCharacteristics(buffed, newId)).toMatchObject({ power: 3, toughness: 3 });
    expect(getCharacteristics(nextState, newId)).toMatchObject({ power: 2, toughness: 2 });
  });
});

describe("priority and turn structure", () => {
  test("only the priority holder can pass", () => {
    const result = applyAction(newGame(), { type: "passPriority", player: bob });
    expect(result.ok).toBe(false);
  });

  test("both players passing advances the step", () => {
    let g = newGame();
    for (const player of [alice, bob]) {
      const r = applyAction(g, { type: "passPriority", player });
      if (!r.ok) throw new Error(r.error);
      g = r.state;
    }
    expect(g.turn.step).toBe("draw");
  });

  test("passing through a full turn starts turn 2, where bob draws", () => {
    let g = newGame();
    for (let i = 0; i < 100 && g.turn.number === 1; i++) {
      const holder = g.priority!.holder;
      const r = applyAction(g, { type: "passPriority", player: holder });
      if (!r.ok) throw new Error(r.error);
      g = r.state;
    }
    expect(g.turn.number).toBe(2);
    expect(g.turn.activePlayer).toBe(bob);
    expect(g.turn.step).toBe("upkeep");
    // Walk to the draw step and confirm bob drew.
    for (let i = 0; i < 2; i++) {
      const r = applyAction(g, { type: "passPriority", player: g.priority!.holder });
      if (!r.ok) throw new Error(r.error);
      g = r.state;
    }
    expect(g.turn.step).toBe("draw");
    expect(g.players[bob]?.hand).toHaveLength(1);
  });
});

describe("spell targeting", () => {
    function targetingGame() {
        const game = createGame(
            [bear, targetSpell],
            [
                { id: alice, deck: [bear.id, targetSpell.id] },
                { id: bob, deck: [bear.id] },
            ],
        );
        const aliceBear = moveObjectForTest(game, game.players[alice]!.library[0]!, "battlefield");
        const bobBear = moveObjectForTest(aliceBear.state, aliceBear.state.players[bob]!.library[0]!, "battlefield");
        const spellCard = bobBear.state.players[alice]!.library[0]!;
        const spell = moveObjectForTest(bobBear.state, spellCard, "stack");
        const spellEntry: StackEntry = {
            kind: "spell" as const,
            id: 1000 as StackId,
            controller: alice,
            source: spell.newId,
            targets: [],
            ability: targetSpellAbility,
            bindings: {},
        };
        const abilityEntry: StackEntry = {
            kind: "ability" as const,
            id: 1001 as StackId,
            controller: bob,
            source: spell.newId,
            targets: [],
            ability: {
                kind: "triggered",
                trigger: { event: "lifeChanged", when: { kind: "lifeChanged", player: { kind: "anyPlayer" } } },
                targets: [],
                effects: [],
                triggerableZones: ["battlefield"],
                text: "",
            },
            sourceSnapshot: snapshotObject(spell.state, spell.newId)!,
            bindings: {},
        };
        return {
            state: { ...spell.state, stack: [spellEntry, abilityEntry] },
            aliceBear: aliceBear.newId,
            bobBear: bobBear.newId,
            spellEntryId: spellEntry.id,
            abilityEntryId: abilityEntry.id,
            scope: { controller: alice, source: spell.newId, bindings: {} },
        };
    }

    const legalTargets = (state: GameState, scope: ReturnType<typeof targetingGame>["scope"], filter: TargetFilter) => {
        const result = getLegalTargets(state, scope, { filter, minCount: 1, maxCount: 1 });
        if (!result.ok) throw new Error(result.error);
        return result.value;
    };

    test("player filters select you, opponents, or any player", () => {
        const game = targetingGame();

        expect(legalTargets(game.state, game.scope, { kind: "player", filter: { kind: "you" } })).toEqual([
            { kind: "player", id: alice },
        ]);
        expect(legalTargets(game.state, game.scope, { kind: "player", filter: { kind: "opponent" } })).toEqual([
            { kind: "player", id: bob },
        ]);
        expect(legalTargets(game.state, game.scope, { kind: "player", filter: { kind: "anyPlayer" } })).toEqual([
            { kind: "player", id: alice },
            { kind: "player", id: bob },
        ]);
    });

    test("object filters use predicates and permanentOfType restricts to matching battlefield objects", () => {
        const game = targetingGame();

        expect(legalTargets(game.state, game.scope, {
            kind: "object",
            filter: { kind: "controlledBy", who: "opponent" },
        })).toEqual([{ kind: "object", id: game.bobBear }]);
        expect(legalTargets(game.state, game.scope, permanentOfType(["Creature"]))).toEqual([
            { kind: "object", id: game.aliceBear },
            { kind: "object", id: game.bobBear },
        ]);
    });

    test("stack-entry filters distinguish spells and abilities and can match the spell card", () => {
        const game = targetingGame();

        expect(legalTargets(game.state, game.scope, {
            kind: "stackEntry",
            filter: { kind: "isSpell" },
        })).toEqual([{ kind: "stackEntry", id: game.spellEntryId }]);
        expect(legalTargets(game.state, game.scope, {
            kind: "stackEntry",
            filter: { kind: "isAbility" },
        })).toEqual([{ kind: "stackEntry", id: game.abilityEntryId }]);
        expect(legalTargets(game.state, game.scope, {
            kind: "stackEntry",
            filter: { kind: "controlledBy", who: "opponent" },
        })).toEqual([{ kind: "stackEntry", id: game.abilityEntryId }]);
        expect(legalTargets(game.state, game.scope, {
            kind: "stackEntry",
            filter: {
                kind: "spellMatches",
                of: { kind: "hasType", type: "Instant" },
            },
        })).toEqual([{ kind: "stackEntry", id: game.spellEntryId }]);
    });

    test("anyTarget combines players and damageable permanents without duplicates", () => {
        const game = targetingGame();
        const targets: readonly Target[] = legalTargets(game.state, game.scope, anyTarget());

        expect(targets).toEqual([
            { kind: "player", id: alice },
            { kind: "player", id: bob },
            { kind: "object", id: game.aliceBear },
            { kind: "object", id: game.bobBear },
        ]);
        expect(new Set(targets.map((target) => `${target.kind}:${target.id}`)).size).toBe(targets.length);
    });

    test("canceling a targeting decision rolls back the spell cast", () => {
        const g = createGame(
            [bear, targetSpell],
            [
                { id: alice, deck: [targetSpell.id] },
                { id: bob, deck: [bear.id] },
            ],
        );
        const card = g.players[alice]!.library[0]!;
        const moved = moveObjectForTest(g, card, "hand");
        const cast = applyAction(moved.state, {
            type: "castSpell",
            player: alice,
            card: moved.newId,
        });
        if (!cast.ok) throw new Error(cast.error);
        const stackId = cast.state.casting?.card;
        if (stackId === undefined) throw new Error("Expected the spell to be in progress");
        const decision = cast.state.pending;
        if (!decision) throw new Error("Expected a target decision");

        const canceled = submitAnswer(cast.state, {
            player: alice,
            decision: decision.id,
            answer: { kind: "cancel" },
        });

        if (!canceled.ok) throw new Error(canceled.error);
        expect(canceled.state.casting).toBeUndefined();
        expect(canceled.state.players[alice]?.hand).toContain(moved.newId);
        expect(canceled.state.objects[moved.newId]?.zone).toBe("hand");
        expect(canceled.state.objects[stackId]).toBeUndefined();
        expect(canceled.events.filter((event) => event.type === "cardMoved")).toEqual([]);
        expect(canceled.events).toContainEqual({
            type: "spellCastCancelled",
            player: alice,
            card: moved.newId,
            cardName: "Target Spell",
        });
    });

    test("the spell card stays in the stack zone during targeting and payment", () => {
        const g = createGame(
            [bear, targetSpell],
            [
                { id: alice, deck: [targetSpell.id] },
                { id: bob, deck: [bear.id] },
            ],
        );
        const card = g.players[alice]!.library[0]!;
        const moved = moveObjectForTest(g, card, "hand");
        const cast = applyAction(moved.state, {
            type: "castSpell",
            player: alice,
            card: moved.newId,
        });
        if (!cast.ok) throw new Error(cast.error);
        const stackId = cast.state.casting?.card;
        if (stackId === undefined) throw new Error("Expected the spell to be in progress");

        expect(cast.state.objects[stackId]?.zone).toBe("stack");
        expect(cast.state.players[alice]?.hand).not.toContain(moved.newId);

        const targetDecision = cast.state.pending;
        if (!targetDecision || targetDecision.kind !== "choose") throw new Error("Expected a target decision");
        const payment = submitAnswer(cast.state, {
            player: alice,
            decision: targetDecision.id,
            answer: { kind: "choose", selected: ["player:bob"] },
        });
        if (!payment.ok) throw new Error(payment.error);

        expect(payment.state.objects[stackId]?.zone).toBe("stack");
        expect(payment.state.pending?.kind).toBe("yesNo");
    });

    test("committing a spell leaves exactly one stack entry for its card", () => {
        const g = createGame(
            [bear, targetSpell],
            [
                { id: alice, deck: [targetSpell.id] },
                { id: bob, deck: [bear.id] },
            ],
        );
        const card = g.players[alice]!.library[0]!;
        const moved = moveObjectForTest(g, card, "hand");
        const cast = applyAction(moved.state, {
            type: "castSpell",
            player: alice,
            card: moved.newId,
        });
        if (!cast.ok) throw new Error(cast.error);
        const stackId = cast.state.casting?.card;
        const targetDecision = cast.state.pending;
        if (stackId === undefined || !targetDecision || targetDecision.kind !== "choose") {
            throw new Error("Expected the spell to be awaiting target selection");
        }

        const payment = submitAnswer(cast.state, {
            player: alice,
            decision: targetDecision.id,
            answer: { kind: "choose", selected: ["player:bob"] },
        });
        if (!payment.ok) throw new Error(payment.error);
        const payDecision = payment.state.pending;
        if (!payDecision || payDecision.kind !== "yesNo") throw new Error("Expected a payment decision");

        const committed = submitAnswer(payment.state, {
            player: alice,
            decision: payDecision.id,
            answer: { kind: "yesNo", value: true },
        });
        if (!committed.ok) throw new Error(committed.error);

        expect(committed.state.stack.filter((entry) => entry.kind === "spell" && entry.source === stackId)).toHaveLength(1);
        expect(committed.state.objects[stackId]?.zone).toBe("stack");
    });

    test('a matching-objects filter with zones ["stack"] sees the spell during targeting', () => {
        const g = createGame(
            [bear, targetSpell],
            [
                { id: alice, deck: [targetSpell.id] },
                { id: bob, deck: [bear.id] },
            ],
        );
        const card = g.players[alice]!.library[0]!;
        const moved = moveObjectForTest(g, card, "hand");
        const cast = applyAction(moved.state, {
            type: "castSpell",
            player: alice,
            card: moved.newId,
        });
        if (!cast.ok) throw new Error(cast.error);
        const stackId = cast.state.casting?.card;
        if (stackId === undefined) throw new Error("Expected the spell to be in progress");

        const matching = getMatchingObjects(
            cast.state,
            getCachedCharacteristics(cast.state),
            { controller: alice, source: stackId, bindings: {} },
            {
                kind: "matchingObjects",
                filter: { kind: "hasType", type: "Instant" },
                zones: ["stack"],
            },
        );

        expect(matching.has(stackId)).toBe(true);
    });

    test("replaying a targeting answer from the same state does not duplicate its target", () => {
        const g = createGame(
            [bear, targetSpell],
            [
                { id: alice, deck: [targetSpell.id] },
                { id: bob, deck: [bear.id] },
            ],
        );
        const card = g.players[alice]!.library[0]!;
        const moved = moveObjectForTest(g, card, "hand");
        const inHand = moved.state;
        const cardInHand = moved.newId;
        const cast = applyAction(inHand, {
            type: "castSpell",
            player: alice,
            card: cardInHand,
        });
        if (!cast.ok) throw new Error(cast.error);
        const decision = cast.state.pending;
        if (!decision || decision.kind !== "choose")
            throw new Error("Expected a target decision");
        const submission = {
            player: alice,
            decision: decision.id,
            answer: { kind: "choose" as const, selected: ["player:bob"] },
        };

        const first = submitAnswer(cast.state, submission);
        const second = submitAnswer(cast.state, submission);

        if (!first.ok) throw new Error(first.error);
        if (!second.ok) throw new Error(second.error);
        if (!first.state.casting?.targets) throw new Error("Expected first to have targets");
        if (!second.state.casting?.targets) throw new Error("Expected second to have targets");
        expect(cast.state.casting?.targets).toEqual([]);
        expect(first.state.casting?.targets[0]).toEqual([{ kind: "player", id: bob }]);
        expect(second.state.casting?.targets[0]).toEqual([{ kind: "player", id: bob }]);
    });
});
