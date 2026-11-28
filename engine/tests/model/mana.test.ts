import { describe, expect, test } from "vitest";
import type { PlayerState } from "../../src/model/state";
import { canPayMana, combineManaCosts, costStr, emptyPool, payMana, subtractManaCosts, type ManaPool } from "../../src/model/mana";
import { playerId } from "../../src/model/ids";

const player = playerId("mana-test-player");

function playerWithMana(manaPool: ManaPool): PlayerState {
    return {
        id: player,
        life: 20,
        manaPool,
        library: [],
        hand: [],
        graveyard: [],
        landsPlayedThisTurn: 0,
        counters: {},
        drewFromEmptyLibrary: false,
    };
}

describe("combineManaCosts", () => {
    test("sorts pips and handles null costs", () => {
        expect(combineManaCosts({ generic: 1, pips: ["C", "R"] }, { generic: 2, pips: ["W", "B"] })).toEqual({
            generic: 3,
            pips: ["W", "B", "R", "C"],
        });
        expect(combineManaCosts(null, { generic: 1, pips: ["G"] })).toEqual({ generic: 1, pips: ["G"] });
        expect(combineManaCosts({ generic: 1, pips: ["U"] }, null)).toEqual({ generic: 1, pips: ["U"] });
        expect(combineManaCosts(null, null)).toBeNull();
    });
});

describe("subtractManaCosts", () => {
    test("clamps generic at zero, removes matching pips by count, and ignores absent pips", () => {
        expect(subtractManaCosts({ generic: 1, pips: ["R", "G", "R"] }, { generic: 3, pips: ["R", "W", "R"] })).toEqual({
            generic: 0,
            pips: ["G"],
        });
    });

    test("removes no more copies of a pip than the reduction contains", () => {
        expect(subtractManaCosts({ generic: 2, pips: ["U", "U", "U"] }, { generic: 0, pips: ["U"] })).toEqual({
            generic: 2,
            pips: ["U", "U"],
        });
    });
});

describe("canPayMana and payMana", () => {
    test.each([
        [1, { W: 0, U: 1, B: 1, R: 1, G: 1, C: 1 }],
        [2, { W: 0, U: 0, B: 1, R: 1, G: 1, C: 1 }],
        [3, { W: 0, U: 0, B: 0, R: 1, G: 1, C: 1 }],
        [4, { W: 0, U: 0, B: 0, R: 0, G: 1, C: 1 }],
        [5, { W: 0, U: 0, B: 0, R: 0, G: 0, C: 1 }],
        [6, { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 }],
    ] as const)("pays %i generic mana in W, U, B, R, G, C order", (generic, remainingMana) => {
        const manaPool: ManaPool = { W: 1, U: 1, B: 1, R: 1, G: 1, C: 1 };
        const cost = { generic, pips: [] };

        expect(canPayMana(manaPool, cost)).toBe(true);
        expect(payMana(playerWithMana(manaPool), cost)?.manaPool).toEqual(remainingMana);
    });

    test("requires colorless mana for a colorless pip, then uses WUBRGC order for generic mana", () => {
        const manaPool: ManaPool = { ...emptyPool(), W: 1, U: 1, C: 1 };
        const cost = { generic: 1, pips: ["C"] as const };

        expect(canPayMana(manaPool, cost)).toBe(true);
        expect(payMana(playerWithMana(manaPool), cost)?.manaPool).toEqual({ W: 0, U: 1, B: 0, R: 0, G: 0, C: 0 });
        expect(canPayMana({ ...manaPool, C: 0 }, cost)).toBe(false);
        expect(payMana(playerWithMana({ ...manaPool, C: 0 }), cost)).toBeNull();
    });

    test("cannot pay a generic cost when the remaining pool is insufficient", () => {
        const manaPool: ManaPool = { ...emptyPool(), G: 1 };
        const cost = { generic: 2, pips: [] };

        expect(canPayMana(manaPool, cost)).toBe(false);
        expect(payMana(playerWithMana(manaPool), cost)).toBeNull();
    });
});

describe("costStr", () => {
    test("formats generic and pip costs", () => {
        expect(costStr({ generic: 2, pips: ["W", "C"] })).toBe("2WC");
        expect(costStr({ generic: 0, pips: ["R", "G"] })).toBe("RG");
        expect(costStr({ generic: 0, pips: [] })).toBe("");
    });
});
