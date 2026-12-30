import { type Result, goodResult, isTrue } from "../core/result";
import { assertNever } from "../core/util";
import { getCountBinding, getFlagBinding } from "../model/bindings";
import type { Amount, Condition } from "../model/effects";
import { evalEventPredicate } from "../model/evalPredicates";
import { compareNumbers } from "../model/predicates";
import type { EvalScope, GameState } from "../model/state";

export const resolveAmount = (state: GameState, ctx: EvalScope, amount: Amount): Result<number> => {
    return typeof amount === "number" ? goodResult(amount) : getCountBinding(ctx.bindings, amount.name);
};

export function evalCondition(state: GameState, scope: EvalScope, c: Condition): Result<boolean> {
    switch (c.kind) {
        case "flag":
            return getFlagBinding(scope.bindings, c.name);
        case "compare": {
            const left = resolveAmount(state, scope, c.left);
            if (!left.ok) return left;
            const right = resolveAmount(state, scope, c.right);
            if (!right.ok) return right;
            return goodResult(compareNumbers(left.value, c.op, right.value));
        }
        case "not": {
            const inner = evalCondition(state, scope, c.of);
            return inner.ok ? goodResult(!inner.value) : inner;
        }
        case "all":
        case "any": {
            const values: boolean[] = [];
            for (const sub of c.of) {
                // evaluate every one; no short-circuit (see below)
                const v = evalCondition(state, scope, sub);
                if (!v.ok) return v;
                values.push(v.value);
            }
            return goodResult(c.kind === "all" ? values.every(Boolean) : values.some(Boolean));
        }
        case "canPayLife": {
            const a = resolveAmount(state, scope, c.amount);
            if (!a.ok) return a;
            return goodResult((state.players[scope.controller]?.life ?? 0) >= a.value);
        }
        case "numMatchingEventsThisTurn": {
            const num = resolveAmount(state, scope, c.num);
            if (!num.ok) return num;
            if (num.value <= 0 || !state.turnHistory.events) return goodResult(true);
            return goodResult(compareNumbers(state.turnHistory.events.filter((event) => isTrue(evalEventPredicate(state, scope, event, c.matching))).length, c.op, num.value));
        }
        default:
            return assertNever(c);
    }
}
