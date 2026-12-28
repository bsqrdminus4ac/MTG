import { ask, done, fail, ok, type ApplyResult, type FlowResult } from "../core/result";
import { clearStateProperty, withEntry } from "../core/util";
import type { AbilityRef, ActivatableAbilityInfo } from "../model/abilities";
import type { Binding } from "../model/bindings";
import { snapshotObject } from "../model/characteristics";
import type { Choice, Decision, ResolvedAnswer } from "../model/decisions";
import { abilityText, type EffectContext } from "../model/effects";
import type { GameEvent } from "../model/events";
import type { ObjectId, PlayerId } from "../model/ids";
import { refKey } from "../model/layers";
import { canPayMana, MANA_TYPES, manaValue, type ManaCost, type ManaPool } from "../model/mana";
import type { EvalScope, Frame, GameState, ManaResolutionInProgress } from "../model/state";
import { findActivatableAbility, getAllActivatableAbilities } from "../rules/abilityQueries";
import { couldPayFinalNonManaCost, getReservedObjects } from "./castability";
import { payManaOptions } from "./casting";
import { buildCostDecision, validateCostChoices } from "./costChoices";
import { calculateFinalCost, startCostPayment } from "./costs";
import { runFrames, type StepResult } from "./effects";
import { grantPriority } from "./priority";
import { applyReplacementDecision, handleOptionalReplacementDecision, handleReplacementResolutionDecision } from "./replacement";

export function getAllManaSources(state: GameState, player: PlayerId, reserved: ReadonlySet<ObjectId> = new Set()): ActivatableAbilityInfo[] {
    return getAllActivatableAbilities(state, player).filter(({ ability, source }) => !reserved.has(source) && ability.isManaAbility && ability.effects.some((effect) => effect.kind === "addMana"));
}

function hashManaSearchState(state: GameState, player: PlayerId, cost: ManaCost, pool: ManaPool, abilities: ActivatableAbilityInfo[], reserved: ReadonlySet<ObjectId>) {
    const playerState = state.players[player];
    return JSON.stringify({
        cost,
        pool: Object.fromEntries(MANA_TYPES.map((type) => [type, Math.min(pool[type], manaValue(cost))])),
        abilities: abilities.map((a) => refKey(a.source, a.ref)),
        reserved: [...reserved].sort(),
        life: playerState?.life,
        battlefield: state.battlefield.map((id) => snapshotObject(state, id)),
        hand: playerState?.hand.map((id) => snapshotObject(state, id)),
    });
}

export function couldHaveManaToPayCost(
    state: GameState,
    player: PlayerId,
    cost: ManaCost,
    searchedStates: { [searchState: string]: boolean },
    reserved: ReadonlySet<ObjectId> = new Set(),
    inProgress: Set<string> = new Set(),
): boolean {
    const playerState = state.players[player];
    if (!playerState) return false;
    const currentPool = playerState.manaPool;
    const availableManaAbilities = getAllManaSources(state, player, reserved);
    const currentSearchState = hashManaSearchState(state, player, cost, currentPool, availableManaAbilities, reserved);
    if (currentSearchState in searchedStates) return searchedStates[currentSearchState]!;
    if (inProgress.has(currentSearchState)) return false;

    inProgress.add(currentSearchState);
    try {
        let couldHaveMana = canPayMana(currentPool, cost);
        if (!couldHaveMana) {
            for (const ability of availableManaAbilities) {
                const stateToCheck = activateManaAbility(state, player, ability.source, ability.ref, reserved);
                if (canFinishManaAbility(stateToCheck, player, cost, searchedStates, reserved, inProgress)) {
                    couldHaveMana = true;
                    break;
                }
            }
        }
        searchedStates[currentSearchState] = couldHaveMana;
        return couldHaveMana;
    } finally {
        inProgress.delete(currentSearchState);
    }
}

function canFinishManaAbility(
    result: FlowResult,
    player: PlayerId,
    cost: ManaCost,
    searchedStates: { [searchState: string]: boolean },
    reserved: ReadonlySet<ObjectId>,
    inProgress: Set<string>,
): boolean {
    if (!result.ok) return false;

    if (result.status === "completed") {
        return couldHaveManaToPayCost(result.state, player, cost, searchedStates, reserved, inProgress);
    }

    const decision = result.state.pending;
    if (!decision || (decision.kind !== "choose" && decision.kind !== "yesNo")) return false;

    if (decision.then.kind === "resolveManaEffect") {
        for (const answer of answersFor(decision)) {
            if (canFinishManaAbility(handleManaAbilityDecision(result.state, decision.then.bindAs, answer), player, cost, searchedStates, reserved, inProgress)) {
                return true;
            }
        }
    } else if (decision.then.kind === "selectManaCostChoices") {
        for (const answer of answersFor(decision)) {
            if (answer.kind !== "choose") continue;
            if (canFinishManaAbility(applyManaCostChoiceDecision(result.state, decision.then.bindAs, answer.chosen), player, cost, searchedStates, reserved, inProgress)) {
                return true;
            }
        }
    } else if (decision.then.kind === "chooseReplacementEffect") {
        for (const answer of answersFor(decision)) {
            if (answer.kind !== "choose") continue;
            if (canFinishManaAbility(applyReplacementDecision(result.state, answer.chosen) as FlowResult, player, cost, searchedStates, reserved, inProgress)) {
                return true;
            }
        }
    } else if (decision.then.kind === "optionalReplacementEffect") {
        for (const answer of answersFor(decision)) {
            if (answer.kind !== "yesNo") continue;
            if (canFinishManaAbility(handleOptionalReplacementDecision(result.state, answer.value) as FlowResult, player, cost, searchedStates, reserved, inProgress)) {
                return true;
            }
        }
    } else if (decision.then.kind === "resolveReplacementEffect") {
        for (const answer of answersFor(decision)) {
            if (canFinishManaAbility(handleReplacementResolutionDecision(result.state, decision.then.bindAs, answer) as FlowResult, player, cost, searchedStates, reserved, inProgress)) {
                return true;
            }
        }
    }
    return false;
}

function* answersFor(decision: Decision): Generator<ResolvedAnswer> {
    if (decision.kind === "choose") {
        const options = decision.options;
        function* combinations(size: number, start = 0, selected: Choice[] = []): Generator<readonly Choice[]> {
            if (selected.length === size) {
                yield [...selected];
                return;
            }

            const remaining = size - selected.length;
            for (let i = start; i <= options.length - remaining; i++) {
                const option = options[i];
                if (!option) continue;
                selected.push(option);
                yield* combinations(size, i + 1, selected);
                selected.pop();
            }
        }

        for (let size = decision.min; size <= decision.max; size++) {
            for (const chosen of combinations(size)) yield { kind: "choose", chosen };
        }
    } else if (decision.kind === "yesNo") {
        yield { kind: "yesNo", value: true };
        yield { kind: "yesNo", value: false };
    }
}

export function activateManaAbility(state: GameState, player: PlayerId, source: ObjectId, abilityRef: AbilityRef, reserved: ReadonlySet<ObjectId> = getReservedObjects(state)): FlowResult {
    const found = findActivatableAbility(state, player, source, abilityRef);
    if (!found.ok) return fail(found.error);
    const { ability } = found.value;
    if (!ability.isManaAbility) return fail("That isn't a mana ability");
    if (ability.targets && ability.targets.length > 0) return fail("Mana abilities can't have targets");

    const sourceSnapshot = snapshotObject(state, source); // BEFORE costs: sacrifice moves the source
    if (!sourceSnapshot) return fail("That object is gone");
    const scope: EvalScope = { controller: player, source: source, bindings: {} };

    // Mana abilities don't use the stack (CR 605). We just resolve it immediately.
    const finalCost = calculateFinalCost(state, scope, ability);
    if (!finalCost.ok) return fail(finalCost.error);
    if (!couldPayFinalNonManaCost(state, scope, finalCost.value.components, [], reserved)) return fail("Unable to pay the cost for this mana ability");
    const resolving: ManaResolutionInProgress = {
        player,
        source,
        sourceSnapshot,
        frames: [{ effects: ability.effects, pc: 0 }],
        bindings: {},
        ability,
        events: [],
        cost: finalCost.value,
        costChoices: [],
        costChoicesSelected: [],
        rollback: state,
    };

    const manaResult = makeManaCostChoices({ ...state, resolvingMana: resolving });
    if (!manaResult.ok) return manaResult;
    return {
        ...manaResult,
        events: [
            { type: "abilityActivateStart", player, abilitySource: source, sourceName: sourceSnapshot.chars.name, description: abilityText(ability, sourceSnapshot.chars.name) },
            ...manaResult.events,
        ],
    };
}

export function cancelManaAbility(state: GameState): ApplyResult {
    if (!state.resolvingMana) return fail("No mana ability is resolving");
    const event: GameEvent = {
        type: "abilityActivateCancelled",
        player: state.resolvingMana.player,
        abilitySource: state.resolvingMana.sourceSnapshot.id,
        description: abilityText(state.resolvingMana.ability, state.resolvingMana.sourceSnapshot.chars.name),
        sourceName: state.resolvingMana.sourceSnapshot.chars.name,
    };
    return ok(state.resolvingMana.rollback, [event]);
}

export function makeManaCostChoices(state: GameState): FlowResult {
    let resolving = state.resolvingMana;
    if (!resolving) return fail("No mana ability is resolving");
    if (!resolving.cost) return fail("Mana ability cost has not been locked in yet (should never happen)");
    if (resolving.cost.components.length === 0) {
        // Move on to payment
        return payManaAbilityCosts(state);
    }

    if (resolving.costChoicesSelected.length === 0) {
        resolving.costChoicesSelected = new Array(resolving.cost.components.length).fill(false);
    }
    let nextState: GameState = { ...state, resolvingMana: resolving };
    const nextChoiceIndex = resolving.costChoicesSelected.indexOf(false);
    if (nextChoiceIndex === -1) {
        // Move on to payment
        return payManaAbilityCosts(nextState);
    }

    const decisionState = buildCostDecision(
        nextState,
        { controller: resolving.player, source: resolving.source, bindings: resolving.bindings },
        `${resolving.sourceSnapshot.chars.name}'s mana ability`,
        resolving.cost.components,
        nextChoiceIndex,
        resolving.costChoices,
        getReservedObjects(state),
        "selectManaCostChoices",
        { kind: "cancelManaAbility" },
    );
    if (!decisionState.ok || decisionState.status === "waiting") return decisionState;
    else return applyManaCostChoiceDecision(decisionState.state, undefined, []);
}

export function applyManaCostChoiceDecision(state: GameState, bindAs: string | undefined, selection: readonly Choice[]): FlowResult {
    if (!state.resolvingMana) return fail("No mana ability is resolving");
    if (!state.resolvingMana.cost) return fail("Mana ability cost has not been locked in yet");
    if (state.resolvingMana.costChoicesSelected.length === 0) return fail("No cost choices need to be made for this mana ability");
    const nextChoiceIndex = state.resolvingMana.costChoicesSelected.indexOf(false);
    const newSelected = [...state.resolvingMana.costChoicesSelected.slice(0, nextChoiceIndex), true, ...state.resolvingMana.costChoicesSelected.slice(nextChoiceIndex + 1)];
    const newChoices = selection.flatMap((s) => (s.value.kind === "object" ? s.value.id : []));
    const newBindings =
        bindAs && selection.length > 0
            ? withEntry(
                  state.resolvingMana.bindings,
                  bindAs,
                  selection.map((s) => s.value),
              )
            : state.resolvingMana.bindings;
    const nextState: GameState = {
        ...state,
        resolvingMana: { ...state.resolvingMana, costChoices: [...state.resolvingMana.costChoices, newChoices], costChoicesSelected: newSelected, bindings: newBindings },
    };
    return makeManaCostChoices(nextState);
}

function payManaAbilityCosts(state: GameState): StepResult {
    if (!state.resolvingMana) return fail("No mana ability is resolving");
    if (!state.resolvingMana.cost) return fail("Mana ability cost has not been locked in yet");
    const validationResult = validateCostChoices(state, state.resolvingMana.player, state.resolvingMana.cost, state.resolvingMana.costChoices);
    if (!validationResult.ok) return fail("Mana ability cost validation failed: " + validationResult.error);
    return startCostPayment(
        state,
        state.resolvingMana.player,
        state.resolvingMana.sourceSnapshot,
        state.resolvingMana.ability,
        state.resolvingMana.cost,
        state.resolvingMana.costChoices,
        state.resolvingMana.bindings,
        "mana",
        [],
    );
}

export function runManaAbilityResolution(state: GameState, events?: readonly GameEvent[]): StepResult {
    let currentState: GameState = { ...state, pending: null };
    let resolving = currentState.resolvingMana;
    if (!resolving || !resolving.frames) return fail("No mana ability is resolving");

    const ctx: EffectContext = {
        controller: resolving.player,
        targets: [],
        legalTargets: [],
        source: resolving.source,
        sourceSnapshot: resolving.sourceSnapshot,
        resumeAs: "mana",
        sourceDescription: `the mana ability of ${resolving.sourceSnapshot.chars.name}`,
        bindings: {},
    };

    const result = runFrames(currentState, ctx, resolving.frames, resolving.bindings);
    if (!result.ok) return result;
    resolving = { ...resolving, events: [...resolving.events, ...(events ?? []), ...result.events] };
    if (result.waiting) {
        return ask({ ...result.state, resolvingMana: { ...resolving, frames: result.frames, bindings: result.bindings ?? resolving.bindings } });
    } else {
        const finishResult = finishManaAbilityResolution({ ...result.state, resolvingMana: resolving });
        if (!finishResult.ok) return finishResult;
        return done(finishResult.state, finishResult.events);
    }
}

export function handleManaAbilityDecision(state: GameState, bindAs: string, answer: ResolvedAnswer): StepResult {
    const resolving = state.resolvingMana;
    if (!resolving || !resolving.frames) return fail("No mana ability is resolving");
    let binding: Binding;
    if (answer.kind === "choose") binding = answer.chosen.map((c) => c.value);
    else if (answer.kind === "yesNo") binding = answer.value;
    else return fail("Unsupported answer for a mana ability resolution decision");
    const topFrame = getTopFrame(state);
    if (!topFrame) return fail("No effect frame to bind decision to");
    const advanced = [...resolving.frames.slice(0, -1), { ...topFrame, pc: topFrame.pc + 1 }];
    return runManaAbilityResolution({ ...state, resolvingMana: { ...resolving, frames: advanced, bindings: withEntry(resolving.bindings, bindAs, binding) } });
}

export function finishManaAbilityResolution(state: GameState): ApplyResult {
    const resolving = state.resolvingMana;
    if (!resolving) return fail("No mana ability is resolving");
    const event: GameEvent = {
        type: "abilityActivated",
        player: resolving.player,
        abilitySourceLki: resolving.sourceSnapshot,
        description: abilityText(resolving.ability, resolving.sourceSnapshot.chars.name),
        targets: [],
    };
    let events = [...resolving.events, event];
    const next = resolveTriggeredManaAbilities(state);
    if (!next.ok) return next;
    events.push(...next.events);

    if (next.state.casting) {
        return payManaOptions({ ...clearStateProperty(next.state, "resolvingMana"), casting: { ...next.state.casting, events: [...next.state.casting.events, ...events] } });
    } else {
        return grantPriority({ ...clearStateProperty(next.state, "resolvingMana"), priority: { holder: resolving.player, consecutivePasses: 0 } }, events, resolving.player, 0);
    }
}

function resolveTriggeredManaAbilities(state: GameState): ApplyResult {
    // TODO: triggered mana abilities (CR 605.1b) resolve inline instead of going on the stack
    return ok(state, []);
}

const getTopFrame = (state: GameState): Frame | undefined => (state.resolvingMana?.frames ? state.resolvingMana.frames[state.resolvingMana.frames.length - 1] : undefined);
