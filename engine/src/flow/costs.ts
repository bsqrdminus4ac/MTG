import { done, doneFromApply, fail, goodResult, isTrue, ok, type ApplyResult, type FlowResult, type Result } from "../core/result";
import { assertNever, withEntry } from "../core/util";
import type { AbilityOfKind } from "../model/abilities";
import { getCharacteristics, snapshotObject } from "../model/characteristics";
import type { Cost, CostComponent, NonManaCost, ResolvedCostComponent, TotalCost } from "../model/costs";
import type { EffectContext } from "../model/effects";
import { evalObjectPredicate } from "../model/evalPredicates";
import type { GameEvent, ProposedEvent } from "../model/events";
import type { ObjectId, PlayerId } from "../model/ids";
import { combineManaCosts, payMana, type ManaCost } from "../model/mana";
import type { ObjectPredicate } from "../model/predicates";
import type { Bindings, CostPaymentInProgress, EvalScope, GameState, ObjectSnapshot } from "../model/state";
import { getFlagBinding } from "../rules/bindings";
import { resolveAmount } from "../rules/conditions";
import { loseLife, tapPermanent } from "../rules/primitives";
import { getTotalCostModifications } from "../rules/rulesModifications";
import { proposeZoneChange } from "../rules/zoneChange";
import { runManaAbilityResolution } from "./manaAbilities";
import { beginReplacement } from "./replacement";

export function getAbilityCost(state: GameState, source: ObjectId, ability: AbilityOfKind<"spell" | "activated">): Cost | null {
    return ability.kind === "spell" ? (getCharacteristics(state, source)?.cost ?? null) : ability.cost;
}

export function calculateFinalCost(state: GameState, scope: EvalScope, ability: AbilityOfKind<"spell" | "activated">): Result<TotalCost> {
    const allCosts = getAbilityCost(state, scope.source, ability);
    if (!allCosts) return goodResult({ mana: null, components: [], changes: [] });
    const flattenedCosts = resolveOptionals(state, scope, allCosts);

    let nonMana: Exclude<NonManaCost, { kind: "optional" }>[] = [];
    let mana: ManaCost | null = null;
    for (const cost of flattenedCosts) {
        if (cost.kind === "mana") mana = combineManaCosts(mana, cost.cost);
        else {
            nonMana.push(cost);
        }
    }

    const [finalMana, additionalCosts, changes] = getTotalCostModifications(state, scope, ability, mana);
    const resolvedAdditional = resolveOptionals(state, scope, additionalCosts).filter((c) => c.kind !== "mana");
    const finalNonMana: ResolvedCostComponent[] = [];
    for (const cost of [...nonMana, ...resolvedAdditional]) {
        const resolved = resolveCost(state, scope, cost);
        if (!resolved.ok) return resolved;
        finalNonMana.push(resolved.value);
    }
    return goodResult({ mana: finalMana, components: finalNonMana, changes });
}

function resolveOptionals(state: GameState, scope: EvalScope, costs: Cost): Exclude<CostComponent, { kind: "optional" }>[] {
    return costs.flatMap((cost) => {
        if (cost.kind === "optional") {
            return isTrue(getFlagBinding(scope.bindings, cost.bindAs)) ? resolveOptionals(state, scope, cost.cost) : [];
        }
        return cost;
    });
}

function resolveCost(state: GameState, scope: EvalScope, cost: Exclude<CostComponent, { kind: "optional" | "mana" }>): Result<ResolvedCostComponent> {
    if (cost.kind === "payLife" || cost.kind === "sacrifice" || cost.kind === "discard") {
        const amount = resolveAmount(state, scope, cost.amount);
        return amount.ok ? goodResult({ ...cost, amount: amount.value }) : amount;
    }
    return goodResult(cost);
}

export function getLegalSacrificeChoices(state: GameState, scope: EvalScope, filter?: ObjectPredicate | undefined): readonly ObjectId[] {
    const check: ObjectPredicate = {
        kind: "all",
        of: [{ kind: "inZone", zone: "battlefield" }, { kind: "controlledBy", who: "you" }, ...(filter ? [filter] : [])],
    }; // Include battlefield check in case card writer didn't - only permanents on battlefield you control can be sacrificed
    const legalChoices: ObjectId[] = [];
    for (const objId of state.battlefield) {
        const snapshot = snapshotObject(state, objId);
        if (!snapshot) continue;
        if (isTrue(evalObjectPredicate(scope, snapshot, check))) legalChoices.push(objId);
    }
    return legalChoices;
}

export function getLegalDiscardChoices(state: GameState, scope: EvalScope, filter?: ObjectPredicate | undefined): readonly ObjectId[] {
    const p = state.players[scope.controller];
    if (!p) return [];
    const legalChoices: ObjectId[] = [];

    for (const objId of p.hand) {
        const snapshot = snapshotObject(state, objId);
        if (!snapshot) continue;
        if (!filter || isTrue(evalObjectPredicate(scope, snapshot, filter))) legalChoices.push(objId);
    }
    return legalChoices;
}

export function startCostPayment(
    state: GameState,
    player: PlayerId,
    sourceSnapshot: ObjectSnapshot,
    ability: AbilityOfKind<"spell" | "activated">,
    cost: TotalCost,
    costChoices: readonly (readonly ObjectId[])[],
    bindings: Bindings,
    resume: "cast" | "mana",
    priorEvents: readonly GameEvent[]
): FlowResult {
    let currentState = state;
    let events: readonly GameEvent[] = [...priorEvents];
    if (cost.mana) {
        const manaPaid = payManaCost(state, player, cost.mana);
        if (!manaPaid.ok) return manaPaid;
        currentState = manaPaid.state;
        events = [...events, ...manaPaid.events];
    }
    if (cost.components.length > 0) {
        const costPayment: CostPaymentInProgress = {
            payer: player,
            cost,
            ability,
            costChoices,
            currentCostIndex: 0,
            bufferedEvents: events,
            sourceSnapshot,
            bindings,
            resume,
        };
        return payCosts({ ...currentState, costPayment });
    } else {
        return resume === "mana" ? runManaAbilityResolution(currentState, events) : done(currentState, events);
    }
}

export function payCosts(state: GameState): FlowResult {
    if (!state.costPayment) return fail("No cost payment in progress");
    if (state.costPayment.currentCostIndex >= state.costPayment.cost.components.length) {
        return resumeAfterCostPayment(state);
    }
    const currentCost = state.costPayment.cost.components[state.costPayment.currentCostIndex];
    if (!currentCost) return fail("Invalid cost to pay for");
    
    const payResult = paySingleCost(state, currentCost, state.costPayment);
    if (!payResult.ok || payResult.status === "waiting") return payResult;

    return continueCostPayment(payResult.state, payResult.events);
}

export function paySingleCost(state: GameState, cost: ResolvedCostComponent, costPayment: CostPaymentInProgress): FlowResult {
    switch (cost.kind) {
        case "tapSelf": {
            if (costPayment.ability.kind !== "activated") return done(state, []);
            return doneFromApply(tapPermanent(state, costPayment.sourceSnapshot.id));
        }
        case "sacrificeSelf": {
            if (costPayment.ability.kind !== "activated") return done(state, []);
            const sacEvent = proposeZoneChange(state, costPayment.sourceSnapshot.id, "graveyard", {
                kind: "sacrifice",
                source: `to pay for the ${costPayment.ability.kind} ability of ${costPayment.sourceSnapshot.chars.name}`,
            });
            if (!sacEvent) return fail("Unable to locate object to sacrifice");
            const ctx: EffectContext = {
                source: costPayment.sourceSnapshot.id,
                controller: costPayment.sourceSnapshot.controller,
                bindings: costPayment.bindings,
                targets: [],
                legalTargets: [],
                resumeAs: "replacement",
                sourceSnapshot: costPayment.sourceSnapshot,
                sourceDescription: costPayment.sourceSnapshot.chars.name,
            };
            return beginReplacement(state, [{ event: sacEvent, ctx }], { kind: "payCosts" });
        }
        case "payLife": {
            return doneFromApply(loseLife(state, costPayment.payer, cost.amount, true));
        }
        case "sacrifice": {
            const selected = costPayment.costChoices[costPayment.currentCostIndex];
            if (!selected) return done(state, []);
            const desc = `to pay for ${costPayment.ability.kind === "spell" ? "" : `the ${costPayment.ability.kind} ability of `} ${costPayment.sourceSnapshot.chars.name}`;
            const sacEvents: { event: ProposedEvent; ctx: EffectContext }[] = [];
            for (const choice of selected) {
                const snapshot = snapshotObject(state, choice);
                if (!snapshot) return fail("Unable to identify object to sacrifice " + desc);
                const event = proposeZoneChange(state, choice, "graveyard", { kind: "sacrifice", source: desc });
                if (!event) return fail("Unable to identify object to sacrifice " + desc);
                sacEvents.push({
                    event,
                    ctx: {
                        source: choice,
                        controller: snapshot.controller,
                        bindings: {},
                        targets: [],
                        legalTargets: [],
                        resumeAs: "replacement",
                        sourceSnapshot: snapshot,
                        sourceDescription: snapshot.chars.name,
                    },
                });
            }
            return beginReplacement(state, sacEvents, { kind: "payCosts" });
        }
        case "discard": {
            const selected = costPayment.costChoices[costPayment.currentCostIndex];
            const desc = `to pay for ${costPayment.ability.kind === "spell" ? "" : `the ${costPayment.ability.kind} ability of `} ${costPayment.sourceSnapshot.chars.name}`;
            if (!selected) return done(state, []);
            const discardEvents: { event: ProposedEvent; ctx: EffectContext }[] = [];
            for (const choice of selected) {
                const snapshot = snapshotObject(state, choice);
                if (!snapshot) return fail("Unable to identify object to sacrifice " + desc);
                const event = proposeZoneChange(state, choice, "graveyard", { kind: "discard", source: desc });
                if (!event) return fail("Unable to identify object to sacrifice " + desc);
                discardEvents.push({
                    event,
                    ctx: {
                        source: choice,
                        controller: snapshot.controller,
                        bindings: {},
                        targets: [],
                        legalTargets: [],
                        resumeAs: "replacement",
                        sourceSnapshot: snapshot,
                        sourceDescription: snapshot.chars.name,
                    },
                });
            }
            return beginReplacement(state, discardEvents, { kind: "payCosts" });
        }
        default:
            assertNever(cost);
    }
}

export function continueCostPayment(state: GameState, events: readonly GameEvent[]): FlowResult {
    if (!state.costPayment) return fail("No cost payment in progress");
    return payCosts({
        ...state,
        costPayment: {
            ...state.costPayment,
            currentCostIndex: state.costPayment.currentCostIndex + 1,
            bufferedEvents: [...state.costPayment.bufferedEvents, ...events],
        },
    });
}

function resumeAfterCostPayment(state: GameState): FlowResult {
    if (!state.costPayment) return fail("No cost payment in progress");
    switch (state.costPayment.resume) {
        case "cast":
            return done({ ...state, costPayment: null }, state.costPayment.bufferedEvents);
        case "mana":
            return runManaAbilityResolution({...state, costPayment: null}, state.costPayment.bufferedEvents);
    }
}

function payManaCost(state: GameState, player: PlayerId, cost: ManaCost): ApplyResult {
    const p = state.players[player];
    if (!p) return fail("Invalid player");
    const result = payMana(p, cost);
    if (!result) return fail("Unable to pay cost for spell");
    return ok({ ...state, players: withEntry(state.players, player, result) }, []);
}
