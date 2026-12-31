import { type Result, goodResult } from "../core/result";
import { getCountBinding } from "./bindings";
import type { ObjectSnapshot } from "./characteristics";
import type { BindingRef } from "./effects";
import type { EvalScope, GameState, Target } from "./state";

export type Amount = number | BindingRef;

export interface AmountScope extends EvalScope {
    readonly targets?: readonly (readonly Target[])[];
    readonly legalTargets?: readonly (readonly boolean[])[];
    readonly sourceSnapshot?: ObjectSnapshot;
}

export function evalAmount(state: GameState, scope: AmountScope, amount: Amount): Result<number> {
    return typeof amount === "number" ? goodResult(amount) : getCountBinding(scope.bindings, amount.name);
}

