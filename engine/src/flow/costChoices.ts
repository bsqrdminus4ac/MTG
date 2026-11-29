import { badResult, fail, goodResult, type Result } from "../core/result";
import { getCardName } from "../model/characteristics";
import { costHasChoice, type ResolvedCost } from "../model/costs";
import { chooseMany, objectChoice, type Continuation } from "../model/decisions";
import type { ObjectId, PlayerId } from "../model/ids";
import type { EvalScope, GameState } from "../model/state";
import type { TotalCost } from "../rules/costs";
import { openDecision } from "../rules/pending";
import { buildDemands, safePicks } from "./castability";
import { ask, done, type StepResult } from "./effects";

type CostContinuation = "selectCostChoices" | "selectManaCostChoices";

export function buildCostDecision(state: GameState, scope: EvalScope, abilityName: string, costComponents: ResolvedCost, nextChoiceIndex: number, choicesSoFar: readonly (readonly ObjectId[])[], reserved: ReadonlySet<ObjectId>, then: CostContinuation, onCancel: Continuation): StepResult {
    let nextState: GameState = {...state, pending: null};
    const nextChoice = costComponents[nextChoiceIndex];
    if (!nextChoice) return fail("Invalid cost to make selections for");

    if (nextChoice.kind === "discard") {
        const demands = buildDemands(nextState, scope, "discard", costComponents, choicesSoFar, reserved);
        const legalChoices = safePicks(demands, nextChoiceIndex);
        if (legalChoices.length < nextChoice.amount) return fail("Ended up with an illegal cost choice selection");
        nextState = openDecision(nextState, (id) =>
            chooseMany({
                id,
                min: nextChoice.amount,
                max: nextChoice.amount,
                player: scope.controller,
                prompt: `Choose ${nextChoice.amount} cards to discard to pay for ${abilityName}`,
                options: legalChoices.map((o) => objectChoice(o, getCardName(nextState, o, true))),
                then: nextChoice.bindAs ? {kind: then, bindAs: nextChoice.bindAs } : {kind: then },
                onCancel,
            }),
        );
        return ask(nextState, []);
    } else if (nextChoice.kind === "sacrifice") {
        const demands = buildDemands(nextState, scope, "sacrifice", costComponents, choicesSoFar, reserved);
        const legalChoices = safePicks(demands, nextChoiceIndex);
        if (legalChoices.length < nextChoice.amount) return fail("Ended up with an illegal cost choice selection");
        nextState = openDecision(nextState, (id) =>
            chooseMany({
                id,
                min: nextChoice.amount,
                max: nextChoice.amount,
                player: scope.controller,
                prompt: `Choose ${nextChoice.amount} permanents to sacrifice to pay for ${abilityName}`,
                options: legalChoices.map((o) => objectChoice(o, getCardName(nextState, o, true))),
                then: nextChoice.bindAs ? {kind: then, bindAs: nextChoice.bindAs } : {kind: then },
                onCancel,
            }),
        );
        return ask(nextState, []);
    }
    
    return done(nextState, []);
}

export function validateCostChoices(state: GameState, player: PlayerId, cost: TotalCost, costChoices: readonly (readonly ObjectId[])[]): Result<null> {
    for (const [i, c] of cost.components.entries()) {
        if (!costHasChoice(c.kind)) continue;
        if (c.kind === "sacrifice") {
            if (c.amount !== costChoices[i]?.length) return badResult(`Cost #${i} (sacrifice) did not have the correct number of choices`);
            if (
                costChoices[i].some((o) => {
                    const obj = state.objects[o];
                    if (!obj) return true;
                    if (obj.controller !== player) return true;
                    if (obj.zone !== "battlefield") return true;
                    return false;
                })
            )
                return badResult(`Cost #${i} had at least one permanent selected that was no longer sacrificable`);
        } else if (c.kind === "discard") {
            if (c.amount !== costChoices[i]?.length) return badResult(`Cost #${i} (discard) did not have the correct number of choices`);
            if (costChoices[i].some((o) => !state.players[player]?.hand.includes(o))) return badResult(`Cost #${i} had at least one card selected that was no longer in hand`);
        }
    }
    return goodResult(null);
}