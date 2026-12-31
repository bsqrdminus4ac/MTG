import { applySequentially, fail, type ApplyResult } from "./core/result";
import { assertNever } from "./core/util";
import { activateAbilityForPriority } from "./flow/abilities";
import { applyAddManaDecision, applyCommitSpellDecision, applyCostChoiceDecision, applyOptionalCostDecision, applyTargetingDecision, beginSpellCast, cancelCast } from "./flow/casting";
import {
    applyAttackSelectionDecision,
    applyAttackTargetDecision,
    applyChooseBlocksDecision,
    applyDamageOrderingDecision,
    beginCombat,
    beginDeclareBlockers,
    cancelAttacks,
    cancelBlocks,
} from "./flow/combat";
import { applyManaCostChoiceDecision, cancelManaAbility, handleManaAbilityDecision } from "./flow/manaAbilities";
import { passPriority, playLand } from "./flow/priority";
import { applyReplacementDecision, handleOptionalReplacementDecision, handleReplacementResolutionDecision } from "./flow/replacement";
import { handleResolutionDecision } from "./flow/resolution";
import { applyLegendarySacDecision } from "./flow/stateBasedActions";
import { applyTriggerOrderingDecision, applyTriggerTargetingDecision } from "./flow/triggers";
import { finishDiscard } from "./flow/turn";
import type { Action } from "./model/actions";
import { resolveChooseAnswer, resolveOrderingAnswer, resolvePriorityAnswer, resolveYesNoAnswer, type Continuation, type ResolvedAnswer, type Submission } from "./model/decisions";
import type { PlayerId } from "./model/ids";
import { type GameState } from "./model/state";

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

/**
 * Answer the question the engine is waiting on. UIs and AIs should only ever call this:
 * the engine decides what is legal (by building the decision), and this validates the reply.
 */
export function submitAnswer(state: GameState, submission: Submission): ApplyResult {
    if (state.winner) return fail("The game is over");

    const d = state.pending;
    if (!d) return fail("No decision is waiting");
    if (d.id !== submission.decision) return fail("That decision is no longer current");
    if (d.player !== submission.player) return fail("It isn't your decision");

    if (submission.answer.kind === "cancel") {
        if (!d.onCancel) {
            return fail("This decision cannot be canceled");
        }
        return resume(state, d.onCancel, d.player, { kind: "cancel" });
    }

    switch (d.kind) {
        case "priority": {
            const r = resolvePriorityAnswer(d, submission.answer);
            return r.ok ? applyAction(state, r.value.action) : fail(r.error);
        }
        case "yesNo": {
            const r = resolveYesNoAnswer(d, submission.answer);
            return r.ok ? resume(state, d.then, d.player, { kind: "yesNo", value: r.value }) : fail(r.error);
        }
        case "choose": {
            const r = resolveChooseAnswer(d, submission.answer);
            return r.ok ? resume(state, d.then, d.player, { kind: "choose", chosen: r.value }) : fail(r.error);
        }
        case "order": {
            const r = resolveOrderingAnswer(d, submission.answer);
            return r.ok ? resume(state, d.then, d.player, { kind: "order", options: d.options, order: r.value }) : fail(r.error);
        }
        default:
            return assertNever(d);
    }
}

/**
 * Executes one rules-level command. Lower level than submitAnswer: priority options carry
 * an Action, and answering a priority decision ends up here. Useful for tests and scripted play.
 */
export function applyAction(state: GameState, action: Action): ApplyResult {
    if (state.winner) return fail("The game is over");
    if (state.pending && state.pending.kind !== "priority") return fail("A decision must be answered first");

    switch (action.type) {
        case "passPriority":
            return passPriority(state, action.player);
        case "playLand":
            return playLand(state, action.player, action.card);
        case "castSpell":
            return beginSpellCast(state, action.player, action.card);
        case "activateAbility":
            return activateAbilityForPriority(state, action.player, action.source, action.abilityRef);
        default:
            return assertNever(action);
    }
}

// ---------------------------------------------------------------------------
// Resuming after a yesNo / choose decision
// ---------------------------------------------------------------------------

function resume(state: GameState, then: Continuation, player: PlayerId, answer: ResolvedAnswer): ApplyResult {
    switch (then.kind) {
        case "discardToHandSize": {
            if (answer.kind !== "choose") return fail("Expected a selection");
            return finishDiscard(state, answer.chosen);
        }
        case "cancelAbility": {
            if (answer.kind !== "cancel") return fail("Expected a cancel answer");
            return cancelCast(state);
        }
        case "selectAbilityTargets": {
            if (answer.kind !== "choose") return fail("Expected a selection");
            return applyTargetingDecision(state, answer.chosen);
        }
        case "costPayment": {
            if (answer.kind === "choose") {
                return applyAddManaDecision(state, answer.chosen);
            } else if (answer.kind === "yesNo") {
                return applyCommitSpellDecision(state, answer.value);
            } else {
                return fail("Expected a selection or yes/no");
            }
        }
        case "resolveEffect":
            return handleResolutionDecision(state, then.bindAs, answer);
        case "resolveManaEffect":
            return handleManaAbilityDecision(state, then.bindAs, answer);

        case "selectAttackers":
            if (answer.kind === "cancel") return cancelAttacks(state, player);
            if (answer.kind !== "choose") return fail("Expected a selection");
            return applyAttackSelectionDecision(state, answer.chosen);
        case "selectAttackTargets":
            if (answer.kind !== "choose") return fail("Expected a selection");
            return applyAttackTargetDecision(state, answer.chosen);
        case "cancelAttacks":
            return applySequentially(state, [(currentState) => cancelAttacks(currentState, player), beginCombat]);
        case "selectBlockers":
            if (answer.kind === "cancel") return cancelBlocks(state, player);
            if (answer.kind !== "choose") return fail("Expected a selection");
            return applyChooseBlocksDecision(state, player, then.blocker, answer.chosen);
        case "cancelBlocks":
            return applySequentially(state, [(currentState) => cancelBlocks(currentState, player), beginDeclareBlockers]);
        case "selectDamageOrder":
            if (answer.kind !== "order") return fail("Expected an ordering decision");
            return applyDamageOrderingDecision(state, then.attacker, answer.order);
        case "orderTriggers":
            if (answer.kind !== "order") return fail("Expected an ordering decision");
            return applyTriggerOrderingDecision(state, then.player, answer.order);
        case "selectTriggerTargets":
            if (answer.kind !== "choose") return fail("expected a selection");
            return applyTriggerTargetingDecision(state, answer.chosen);
        case "chooseOptionalCosts":
            if (answer.kind !== "yesNo") return fail("exepcted a yes/no decision");
            return applyOptionalCostDecision(state, then.bindAs, answer.value);
        case "selectCostChoices":
            if (answer.kind !== "choose") return fail("expected a selection");
            return applyCostChoiceDecision(state, then.bindAs, answer.chosen);
        case "selectManaCostChoices":
            if (answer.kind !== "choose") return fail("expected a selection");
            return applyManaCostChoiceDecision(state, then.bindAs, answer.chosen);
        case "cancelManaAbility":
            if (answer.kind !== "cancel") return fail("Expected a cancel answer");
            return cancelManaAbility(state);
        case "chooseReplacementEffect":
            if (answer.kind !== "choose") return fail("expected a selection");
            return applyReplacementDecision(state, answer.chosen);
        case "optionalReplacementEffect":
            if (answer.kind !== "yesNo") return fail("expected a yes/no decision");
            return handleOptionalReplacementDecision(state, answer.value);
        case "resolveReplacementEffect":
            return handleReplacementResolutionDecision(state, then.bindAs, answer);
        case "dupeLegendaryChoice":
            if (answer.kind !== "choose") return fail("expected a selection");
            return applyLegendarySacDecision(state, answer.chosen, then.dupes);
        default:
            return assertNever(then); // narrows to never once every continuation kind has a case
    }
}
