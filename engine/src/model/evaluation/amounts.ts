import { badResult, goodResult, isTrue, type Result } from "../../core/result";
import { assertNever } from "../../core/util";
import { getCountBinding } from "../bindings";
import { snapshotObject, snapshotOrLastKnown, type NumericCharacteristic, type ObjectSnapshot } from "../characteristics";
import { totalManaValue } from "../costs";
import type { BindingRef, EffectTarget, PlayerRef } from "../effects";
import type { ObjectId } from "../ids";
import { getAllObjectsInZone, type EvalScope, type GameState, type Target } from "../state";
import type { Zone } from "../vocabulary";
import { evalEventPredicate, evalObjectPredicate } from "./evalPredicates";
import type { EventPredicate, ObjectPredicate } from "./predicates";
import { resolveEffectTargets, resolvePlayers } from "./references";

export type AmountRef = EffectTarget | { kind: "object"; snapshot: ObjectSnapshot } | { kind: "affected" };

export type Amount =
    | number
    | BindingRef
    | { kind: "count"; filter: ObjectPredicate; zones?: readonly Zone[] } // default: battlefield
    | { kind: "characteristic"; of: AmountRef; which: NumericCharacteristic }
    | { kind: "counters"; on: AmountRef; counter?: string } // omitted: all counters
    | { kind: "playerValue"; who: PlayerRef; which: "life" | "handSize" | "graveyardSize" }
    | { kind: "eventCount"; matching: EventPredicate } // this turn
    | { kind: "sum" | "product" | "min" | "max"; of: readonly Amount[] }
    | { kind: "divide"; of: Amount; by: number; round: "up" | "down" };

export interface AmountScope extends EvalScope {
    readonly targets?: readonly (readonly Target[])[];
    readonly legalTargets?: readonly (readonly boolean[])[];
    readonly sourceSnapshot?: ObjectSnapshot;
    readonly affected?: ObjectId;
}

export type Comparison = ">" | ">=" | "==" | "<" | "<=" | "!=";

export type NumberTest = { op: Comparison; value: Amount };

export function compareNumbers(a: number, op: Comparison, b: number): boolean {
    switch (op) {
        case "<":
            return a < b;
        case "<=":
            return a <= b;
        case "==":
            return a === b;
        case "!=":
            return a !== b;
        case ">=":
            return a >= b;
        case ">":
            return a > b;
        default:
            return assertNever(op);
    }
}

export function evalNumberTest(state: GameState, scope: AmountScope, amount: Amount, test: NumberTest): Result<boolean> {
    const a = evalAmount(state, scope, amount);
    if (!a.ok) return a;
    const b = evalAmount(state, scope, test.value);
    if (!b.ok) return b;
    return goodResult(compareNumbers(a.value, test.op, b.value));
}

export function evalAmount(state: GameState, scope: AmountScope, amount: Amount, clampNegatives?: boolean): Result<number> {
    const num = evalAmountInt(state, scope, amount);
    return num.ok && clampNegatives ? goodResult(Math.max(0, num.value)) : num;
}

function evalAmountInt(state: GameState, scope: AmountScope, amount: Amount): Result<number> {
    if (typeof amount === "number") return goodResult(amount);
    switch (amount.kind) {
        case "bound":
            return getCountBinding(scope.bindings, amount.name);
        case "count":
            return goodResult(
                (amount.zones ?? ["battlefield"]).flatMap((zone) =>
                    getAllObjectsInZone(state, zone).flatMap((objId) => {
                        const snap = scope.read?.(objId) ?? snapshotObject(state, objId);
                        return snap && isTrue(evalObjectPredicate(state, scope, snap, amount.filter)) ? objId : [];
                    }),
                ).length,
            );
        case "characteristic": {
            const ref = resolveAmountRef(state, scope, amount.of);
            if (!ref.ok) return goodResult(0);
            switch (amount.which) {
                case "manaValue":
                    return goodResult(totalManaValue(ref.value.chars.cost));
                case "power":
                    return goodResult(ref.value.chars.power ?? 0);
                case "toughness":
                    return goodResult(ref.value.chars.toughness ?? 0);
                default:
                    return assertNever(amount);
            }
        }
        case "counters": {
            const ref = resolveAmountRef(state, scope, amount.on);
            if (!ref.ok) return goodResult(0);
            if (amount.counter) return goodResult(ref.value.counters[amount.counter] ?? 0);
            return goodResult(Object.values(ref.value.counters).reduce((a, b) => a + b, 0));
        }
        case "playerValue": {
            const players = resolvePlayers(state, scope, amount.who);
            if (players.length !== 1) return badResult("Player value amount references must point to a single player");
            const player = players[0];
            if (!player) return badResult("Invalid player to evaluate amount for");
            const p = state.players[player];
            if (!p) return badResult("Invalid player to evaluate amount for");
            switch (amount.which) {
                case "life":
                    return goodResult(p.life);
                case "handSize":
                    return goodResult(p.hand.length);
                case "graveyardSize":
                    return goodResult(p.graveyard.length);
                default:
                    return assertNever(amount);
            }
        }
        case "eventCount": {
            if (!state.turnHistory.events) return goodResult(0);
            return goodResult(state.turnHistory.events.map((e) => isTrue(evalEventPredicate(state, scope, e, amount.matching))).length);
        }
        case "sum":
            return amount.of.reduce((total, next) => {
                if (!total.ok) return total;
                const nextResult = evalAmount(state, scope, next);
                return nextResult.ok ? goodResult(total.value + nextResult.value) : nextResult;
            }, goodResult(0));
        case "product":
            return amount.of.reduce((total, next) => {
                if (!total.ok) return total;
                const nextResult = evalAmount(state, scope, next);
                return nextResult.ok ? goodResult(total.value * nextResult.value) : nextResult;
            }, goodResult(1));
        case "min":
            return amount.of.reduce((min, next) => {
                if (!min.ok) return min;
                const nextResult = evalAmount(state, scope, next);
                return nextResult.ok ? goodResult(Math.min(min.value, nextResult.value)) : nextResult;
            }, goodResult(Number.MAX_SAFE_INTEGER));
        case "max":
            return amount.of.reduce((max, next) => {
                if (!max.ok) return max;
                const nextResult = evalAmount(state, scope, next);
                return nextResult.ok ? goodResult(Math.max(max.value, nextResult.value)) : nextResult;
            }, goodResult(Number.MIN_SAFE_INTEGER));
        case "divide": {
            const numerator = evalAmount(state, scope, amount.of);
            if (!numerator.ok) return numerator;
            const value = numerator.value / amount.by;
            return goodResult(amount.round === "down" ? Math.floor(value) : Math.ceil(value));
        }
        default:
            return assertNever(amount);
    }
}

function resolveAmountRef(state: GameState, scope: AmountScope, ref: AmountRef): Result<ObjectSnapshot> {
    if (ref.kind === "affected") {
        const snap = scope.affected === undefined ? undefined : scope.read?.(scope.affected);
        return snap ? goodResult(snap) : badResult("No affected object");
    } else if (ref.kind === "object") {
        return goodResult(ref.snapshot);
    } else {
        const of = resolveEffectTargets(state, scope, ref);
        if (!of.ok) return of;
        if (of.value.length > 1) return badResult("Characteristic amount references must point to a single object");
        const obj = of.value[0];
        if (!obj) return badResult("Invalid object to evaluate amount for");
        if (obj.kind === "object") {
            const snap = scope.read?.(obj.id) ?? snapshotOrLastKnown(state, obj.id) ?? (ref.kind === "self" ? scope.sourceSnapshot : undefined);
            if (!snap) return badResult("Invalid object to evalute amount for");
            return goodResult(snap);
        } else if (obj.kind === "stackEntry") {
            const entry = state.stack.find((s) => s.id === obj.id);
            if (!entry) return badResult("Invalid object to evaluate amount for");
            const snap = scope.read?.(entry.source) ?? snapshotOrLastKnown(state, entry.source);
            if (!snap) return badResult("Invalid object to evalute amount for");
            return goodResult(snap);
        } else return badResult("Invalid object to evaluate amount for");
    }
}
