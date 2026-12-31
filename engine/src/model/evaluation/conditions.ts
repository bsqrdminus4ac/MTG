import { goodResult, isTrue, type Result } from "../../core/result";
import { assertNever } from "../../core/util";
import { getFlagBinding } from "../bindings";
import type { EvalScope, GameState } from "../state";
import { compareNumbers, evalAmount, type Amount, type Comparison } from "./amounts";
import { evalEventPredicate } from "./evalPredicates";
import { type EventPredicate, type Predicate } from "./predicates";

export type ConditionLeaf =
    | { kind: "flag"; name: string }
    | { kind: "compare"; left: Amount; op: Comparison; right: Amount }
    | { kind: "canPayLife"; amount: Amount }
    | { kind: "numMatchingEventsThisTurn"; op: Comparison; num: Amount; matching: EventPredicate };

export type Condition = Predicate<ConditionLeaf>;

export function evalCondition(state: GameState, scope: EvalScope, c: Condition): Result<boolean> {
    switch (c.kind) {
        case "flag":
            return getFlagBinding(scope.bindings, c.name);
        case "compare": {
            const left = evalAmount(state, scope, c.left);
            if (!left.ok) return left;
            const right = evalAmount(state, scope, c.right);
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
            const a = evalAmount(state, scope, c.amount);
            if (!a.ok) return a;
            return goodResult((state.players[scope.controller]?.life ?? 0) >= a.value);
        }
        case "numMatchingEventsThisTurn": {
            const num = evalAmount(state, scope, c.num);
            if (!num.ok) return num;
            if (num.value <= 0 || !state.turnHistory.events) return goodResult(true);
            return goodResult(compareNumbers(state.turnHistory.events.filter((event) => isTrue(evalEventPredicate(state, scope, event, c.matching))).length, c.op, num.value));
        }
        default:
            return assertNever(c);
    }
}
