import type { GameEvent } from "../model/events";
import type { GameState } from "../model/state";

export type Failure = Readonly<{ ok: false; error: string }>;

export type Result<T> = Readonly<{ ok: true; value: T }> | Failure;
export const goodResult = <T>(value: T): Result<T> => ({ ok: true, value });
export const badResult = (error: string): Result<never> => ({ ok: false, error });

export const isTrue = (result: Result<boolean>): result is Readonly<{ ok: true; value: true }> => result.ok && result.value === true;

export type ApplyResult = Readonly<{ ok: true; state: GameState; events: readonly GameEvent[]; changesMade?: boolean }> | Failure;

export const fail = (error: string): Failure => ({ ok: false, error });
export const ok = (state: GameState, events: readonly GameEvent[], changesMade?: boolean): ApplyResult =>
    changesMade === undefined ? { ok: true, state, events } : { ok: true, state, events, changesMade };

export function applySequentially(state: GameState, steps: readonly ((state: GameState) => ApplyResult)[]): ApplyResult {
    let currentState = state;
    const events: GameEvent[] = [];
    let changesMade = false;
    for (const step of steps) {
        const result = step(currentState);
        if (!result.ok) return result;
        currentState = result.state;
        events.push(...result.events);
        if (result.changesMade) changesMade = true;
        if (currentState.winner) break; // Stop processing if a winner has been determined
    }
    return ok(currentState, events, changesMade);
}

export function tryMap<T, U>(arr: readonly T[], fn: (item: T) => Result<U>): Result<U[]> {
    const results: U[] = [];
    for (const item of arr) {
        const result = fn(item);
        if (!result.ok) return result;
        results.push(result.value);
    }
    return goodResult(results);
}

export type FlowResult<T extends object = {}> =
    | (Readonly<{ ok: true; status: "completed"; state: GameState; events: readonly GameEvent[] }> & T)
    | Readonly<{ ok: true; status: "waiting"; state: GameState; events: readonly GameEvent[] }>
    | Failure;

export function done(state: GameState, events?: readonly GameEvent[]): FlowResult;
export function done<T extends object>(
    state: GameState,
    events: readonly GameEvent[],
    extras: T,
): FlowResult<T>;
export function done(
    state: GameState,
    events: readonly GameEvent[] = [],
    extras: object = {},
): FlowResult<object> {
    return { ok: true, status: "completed", state, events, ...extras };
}
export function doneFromApply<T extends object>(result: ApplyResult): FlowResult<T> {
    return result.ok ? done(result.state, result.events) : result;
}


export function ask<T extends object>(state: GameState, events: readonly GameEvent[] = []): FlowResult<T> {
    if (!state.pending) return { ok: false, error: "ask() requires a pending decision" };
    return { ok: true, status: "waiting", state, events };
};
