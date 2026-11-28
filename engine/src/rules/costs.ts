import { applySequentially, fail, goodResult, isTrue, ok, type ApplyResult, type Result } from "../core/result";
import { assertNever, withEntry } from "../core/util";
import type { AbilityOfKind } from "../model/abilities";
import { getCharacteristics, snapshotObject } from "../model/characteristics";
import type { Cost, CostComponent, NonManaCost, ResolvedCost, ResolvedCostComponent } from "../model/costs";
import { evalObjectPredicate } from "../model/evalPredicates";
import type { ObjectId, PlayerId } from "../model/ids";
import { combineManaCosts, payMana, type ManaCost } from "../model/mana";
import type { ObjectPredicate } from "../model/predicates";
import type { EvalScope, GameState, ObjectSnapshot } from "../model/state";
import { getFlagBinding } from "./bindings";
import { resolveAmount } from "./conditions";
import { discardCard, loseLife, sacrificePermanent, tapPermanent } from "./primitives";
import { getTotalCostModifications } from "./restrictions";

export type TotalCost = Readonly<{
    mana: ManaCost | null;
    components: ResolvedCost;
    changes: readonly { source: ObjectId; sourceName: string }[]; // which effects altered it
}>;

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

export function getLegalDiscardChoices(state: GameState, scope: EvalScope, excludeSource: boolean, filter?: ObjectPredicate | undefined): readonly ObjectId[] {
    const p = state.players[scope.controller];
    if (!p) return [];
    const legalChoices: ObjectId[] = [];

    for (const objId of p.hand) {
        const snapshot = snapshotObject(state, objId);
        if (!snapshot) continue;
        if (excludeSource && objId === scope.source) continue;
        if (!filter || isTrue(evalObjectPredicate(scope, snapshot, filter))) legalChoices.push(objId);
    }
    return legalChoices;
}

export function payCosts(
    state: GameState,
    player: PlayerId,
    sourceSnapshot: ObjectSnapshot,
    ability: AbilityOfKind<"spell" | "activated">,
    cost: TotalCost,
    costChoices: readonly (readonly ObjectId[])[],
): ApplyResult {
    let steps: ((state: GameState) => ApplyResult)[] = [];
    if (cost.mana) {
        const currentCost = cost.mana;
        steps.push((currentState: GameState) => payManaCost(currentState, player, currentCost));
    }
    for (const [i, c] of cost.components.entries()) {
        switch (c.kind) {
            case "tapSelf": {
                if (ability.kind === "activated") steps.push((currentState: GameState) => tapPermanent(currentState, sourceSnapshot.id));
                break;
            }
            case "sacrificeSelf": {
                if (ability.kind === "activated")
                    steps.push((currentState: GameState) =>
                        sacrificePermanent(currentState, sourceSnapshot.id, sourceSnapshot, `to pay for the ${ability.kind} ability of ${sourceSnapshot.chars.name}`),
                    );
                break;
            }
            case "payLife": {
                steps.push((currentState: GameState) => loseLife(currentState, player, c.amount, true));
                break;
            }
            case "sacrifice": {
                const selected = costChoices[i];
                const desc = `to pay for ${ability.kind === "spell" ? "" : `the ${ability.kind} ability of `} ${sourceSnapshot.chars.name}`;
                if (selected) steps.push(...selected.map((sac) => (currentState: GameState) => sacrificePermanent(currentState, sac, sourceSnapshot, desc)));
                break;
            }
            case "discard": {
                const selected = costChoices[i];
                const desc = `to pay for ${ability.kind === "spell" ? "" : `the ${ability.kind} ability of `} ${sourceSnapshot.chars.name}`;
                if (selected) steps.push(...selected.map((discard) => (currentState: GameState) => discardCard(currentState, discard, desc)));
                break;
            }
            default:
                assertNever(c);
        }
    }
    return applySequentially(state, steps);
}

function payManaCost(state: GameState, player: PlayerId, cost: ManaCost): ApplyResult {
    const p = state.players[player];
    if (!p) return fail("Invalid player");
    const result = payMana(p, cost);
    if (!result) return fail("Unable to pay cost for spell");
    return ok({ ...state, players: withEntry(state.players, player, result) }, []);
}
