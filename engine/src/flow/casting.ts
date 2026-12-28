import { done, fail, ok, type ApplyResult, type FlowResult } from "../core/result";
import { assertNever, clearStateProperty, omitUndefined, withEntry } from "../core/util";
import { getCardName, getCharacteristics, snapshotObject } from "../model/characteristics";
import { abilityChoice, chooseMany, chooseOne, yesNo, type Choice } from "../model/decisions";
import { abilityText, type TargetSpec } from "../model/effects";
import type { GameEvent } from "../model/events";
import { type ObjectId, type PlayerId } from "../model/ids";
import { canPayMana, costStr } from "../model/mana";
import type { CastingInProgress, EvalScope, GameState, Target } from "../model/state";
import { openDecision } from "../rules/pending";
import { getAbilityForSpell, pushStackEntry, type NewStackEntry } from "../rules/stack";
import { buildTargetOptions, buildTargetPrompt, getLegalTargets } from "../rules/targeting";
import { changeZoneNoReplacement } from "../rules/zoneChange";
import { checkCastable, couldPayFinalCost, couldPayFinalNonManaCost, getReservedObjects } from "./castability";
import { buildCostDecision, validateCostChoices } from "./costChoices";
import { calculateFinalCost, getAbilityCost, startCostPayment } from "./costs";
import { activateManaAbility, getAllManaSources } from "./manaAbilities";
import { grantPriority } from "./priority";

//#region Cast begins

export function beginSpellCast(state: GameState, player: PlayerId, card: ObjectId): ApplyResult {
    const castable = checkCastable(state, player, card);
    if (!castable.ok) return castable;

    const rollback = state;
    const spellInfo = getCharacteristics(state, card);
    if (!spellInfo) return fail(`Unable to get characteristics of #${card}`);
    const spell = getAbilityForSpell(spellInfo);
    if (!spell) return fail("This card has no spell abilities to cast");

    const moveResult = changeZoneNoReplacement(state, card, "stack", { kind: "cast" });
    if (!moveResult || moveResult.destination !== "stack") return fail("Unable to move the spell to the stack");
    let casting: CastingInProgress = {
        player,
        card: moveResult.newId,
        originalCard: card,
        kind: spell.kind,
        ability: spell,
        bindings: {},
        rollback,
        events: moveResult.events,
    };
    if (spell.targets) {
        casting = { ...casting, targets: [], targetSpecsSelected: new Array(spell.targets.length).fill(false) };
    }

    let castingState: GameState = {
        ...moveResult.state,
        casting,
    };
    const castResult = continueCasting(castingState);
    if (!castResult.ok) return castResult;
    return ok(castResult.state, [{ type: "spellCastStart", player, card: moveResult.newId, cardName: spellInfo.name }, ...castResult.events]);
}

export function continueCasting(state: GameState): ApplyResult {
    if (!state.casting) return fail("No cast in progress");
    if (!state.casting.targetSpecsSelected || state.casting.targetSpecsSelected.length === 0) {
        // No targets, skip to optional cost selection step
        return chooseOptionalCosts(state);
    } else {
        return selectTargetOptions(state);
    }
}

//#endregion

//#region Select Targets

export function selectTargetOptions(state: GameState): ApplyResult {
    const casting = state.casting;
    if (!casting) return fail("No casting in progress to cancel");
    if (!casting.targetSpecsSelected || casting.targetSpecsSelected.length === 0 || !casting.ability.targets)
        return fail("Entered target selection with no target specification for the selected spell");
    const player = casting.player;
    const card = casting.card;
    const nextSpecIndex = casting.targetSpecsSelected.indexOf(false);
    if (nextSpecIndex === -1) {
        // Targets have all been selected, go to optional cost selection step
        return chooseOptionalCosts(state);
    }

    const nextSpec = casting.ability.targets[nextSpecIndex];
    if (!nextSpec) return fail("Invalid TargetSpec to select targets for");
    const scope: EvalScope = {
        controller: player,
        source: card,
        bindings: {},
    };
    const legalTargetsResult = getLegalTargets(state, scope, nextSpec);
    if (!legalTargetsResult.ok) return fail(legalTargetsResult.error);

    const targetCastName = getCastName(state, state.casting);
    const options = buildTargetOptions(state, targetCastName, legalTargetsResult.value);
    const maxAffordable = maxAffordableCount(state, casting, nextSpecIndex, nextSpec, legalTargetsResult.value.length);
    const nextState = openDecision(state, (id) =>
        chooseMany({
            id,
            options: options,
            prompt: buildTargetPrompt(targetCastName, nextSpec, maxAffordable),
            min: nextSpec.minCount,
            max: maxAffordable,
            player: player,
            then: { kind: "selectAbilityTargets" },
            onCancel: { kind: "cancelAbility" },
        }),
    );

    return ok(nextState, []);
}

function maxAffordableCount(state: GameState, casting: CastingInProgress, specIndex: number, spec: TargetSpec, legalCount: number): number {
    const cap = Math.min(spec.maxCount, legalCount); // legalCount guards "any number" specs
    for (let n = cap; n >= spec.minCount; n--) {
        let bindings = withEntry(casting.bindings, `target.${specIndex}`, n);
        if (casting.ability.targets) {
            for (let futureIndex = specIndex + 1; futureIndex < casting.ability.targets.length; futureIndex++) {
                const futureSpec = casting.ability.targets[futureIndex];
                if (futureSpec) bindings = withEntry(bindings, `target.${futureIndex}`, futureSpec.minCount);
            }
        }
        const scope = { controller: casting.player, source: casting.card, bindings };
        const cost = calculateFinalCost(state, scope, casting.ability);
        if (cost.ok && couldPayFinalCost({ ...state, casting: { ...casting, cost: cost.value } }, scope, cost.value, [])) return n;
    }
    return -1; // castability already passed at minCount, so this means a card-definition bug
}

export function applyTargetSelections(state: GameState, targets: Target[]): ApplyResult {
    const casting = state.casting;
    if (!casting) return fail("No casting in progress to set targets for");
    if (!casting.targetSpecsSelected || casting.targetSpecsSelected.length === 0 || !casting.targets) return fail("Selected targets with no target specification defined for the selected spell");
    const selectedSpecIndex = casting.targetSpecsSelected.indexOf(false);
    const newSpecs = [...casting.targetSpecsSelected.slice(0, selectedSpecIndex), true, ...casting.targetSpecsSelected.slice(selectedSpecIndex + 1)];
    const nextState: GameState = {
        ...state,
        casting: {
            ...casting,
            targetSpecsSelected: newSpecs,
            targets: [...casting.targets, targets],
            bindings: withEntry(casting.bindings, `target.${selectedSpecIndex}`, targets), // Inject targets as "target.#" bindings for costs and effects to refer to
        },
    };
    return selectTargetOptions(nextState);
}

export function applyTargetingDecision(state: GameState, answer: readonly Choice[]): ApplyResult {
    if (!state.casting) return fail("No spell is currently being cast");
    const targetsToAdd: Target[] = [];
    for (const choice of answer) {
        if (choice.value.kind !== "player" && choice.value.kind !== "object" && choice.value.kind !== "stackEntry") return fail("Invalid choice type for spell targeting");
        targetsToAdd.push(choice.value); // Don't need to revalidate target legality since state can't change between selectTargetOptions and now.
    }
    return applyTargetSelections(state, targetsToAdd);
}

//#endregion

//#region Decide on optional costs and lock total cost

function chooseOptionalCosts(state: GameState): ApplyResult {
    if (!state.casting) return fail("No casting in progress to cancel");
    let casting = { ...state.casting };
    if (!casting.optionalCostChoices) {
        const allCosts = getAbilityCost(state, state.casting.card, state.casting.ability);
        if (!allCosts) {
            // No costs to cast, continue to next step, skipping locking of costs
            return payManaOptions(state);
        }
        casting.optionalCostChoices = allCosts.filter((c) => c.kind === "optional");
    }
    const nextOptional = casting.optionalCostChoices[0];
    if (!nextOptional) {
        // All choices made, continue to next step
        delete casting["optionalCostChoices"];
        return lockTotalCost({ ...state, casting });
    }

    const nextState = { ...state, casting };

    const scope: EvalScope = {
        bindings: withEntry(casting.bindings, nextOptional.bindAs, true), // Check whether the final cost could be paid if this option was chosen
        controller: casting.player,
        source: casting.card,
    };
    const finalCost = calculateFinalCost(nextState, scope, casting.ability);
    if (!finalCost.ok) return fail(finalCost.error);
    // Need to include the final cost in casting temporarily so that the mana payment forecasting that calls into payManaOptions doesn't error
    if (!couldPayFinalCost({ ...nextState, casting: { ...casting, cost: finalCost.value } }, scope, finalCost.value, [])) {
        return applyOptionalCostDecision(nextState, nextOptional.bindAs, false); // If we wouldn't be able to pay for this optional cost, bind it as false and move onto the next one
    }

    const decisionState = openDecision(nextState, (id) =>
        yesNo({
            id: id,
            player: casting.player,
            prompt: nextOptional.prompt,
            then: { kind: "chooseOptionalCosts", bindAs: nextOptional.bindAs },
            onCancel: { kind: "cancelAbility" },
        }),
    );
    return ok(decisionState, []);
}

export function applyOptionalCostDecision(state: GameState, bindAs: string, answer: boolean): ApplyResult {
    if (!state.casting) return fail("No casting in progress to cancel");
    if (!state.casting.optionalCostChoices) return fail("No optional costs are being chosen for this cast");
    let choices = [...state.casting.optionalCostChoices];
    const currentChoice = choices[0];
    if (!currentChoice) return fail("No optional costs are left to choose for this cast");
    choices = answer ? [...currentChoice.cost.filter((c) => c.kind === "optional"), ...choices.slice(1)] : choices.slice(1); // If there are any nested optional costs (unlikely), append them to the start so they get chosen next
    const nextState = { ...state, casting: { ...state.casting, bindings: withEntry(state.casting.bindings, bindAs, answer), optionalCostChoices: choices } };
    return chooseOptionalCosts(nextState);
}

function lockTotalCost(state: GameState): ApplyResult {
    if (!state.casting) return fail("No casting in progress to cancel");
    if (state.casting.optionalCostChoices) return fail("There are still optional costs that have yet to be decided on");
    const scope: EvalScope = {
        bindings: state.casting.bindings,
        controller: state.casting.player,
        source: state.casting.card,
    };
    const finalCost = calculateFinalCost(state, scope, state.casting.ability);
    if (!finalCost.ok) return fail(finalCost.error);
    return makeCostChoices({ ...state, casting: { ...state.casting, cost: finalCost.value } }); // Lock in final cost, then move on to cost choices
}

//#endregion

//#region Cost choices

function makeCostChoices(state: GameState): ApplyResult {
    if (!state.casting) return fail("No casting in progress to cancel");
    let casting = { ...state.casting };
    if (!casting.cost) return fail("Casting cost has not been locked in yet");
    if (casting.cost.components.length === 0) {
        return payManaOptions(state); // If no costs need decisions, move on to mana payment
    }

    const player = casting.player;
    const card = casting.card;
    if (!casting.costChoicesSelected || !casting.costChoices) {
        casting.costChoicesSelected = new Array(casting.cost.components.length).fill(false);
        casting.costChoices = [];
    }
    let nextState: GameState = { ...state, casting };
    const nextChoiceIndex = casting.costChoicesSelected.indexOf(false);
    if (nextChoiceIndex === -1) {
        return payManaOptions(nextState); // Finished selecting cost choices, move on to mana payment
    }

    const decisionState = buildCostDecision(
        nextState,
        {
            controller: player,
            source: card,
            bindings: casting.bindings,
        },
        getCastName(nextState, casting),
        casting.cost.components,
        nextChoiceIndex,
        casting.costChoices,
        new Set(),
        "selectCostChoices",
        { kind: "cancelAbility" },
    );
    if (!decisionState.ok || decisionState.status === "waiting") return decisionState;
    else return applyCostChoiceDecision(decisionState.state, undefined, []); // If the cost doesn't require a decision, push [] into the cost choices. TODO: This currently drops the spellCastStart event if it reaches here.
}

export function applyCostChoiceDecision(state: GameState, bindAs: string | undefined, selection: readonly Choice[]): ApplyResult {
    if (!state.casting) return fail("No casting in progress to cancel");
    if (!state.casting.cost) return fail("Casting cost has not been locked in yet");
    if (!state.casting.costChoicesSelected || !state.casting.costChoices) return fail("No cost choices need to be made for this cast");
    const nextChoiceIndex = state.casting.costChoicesSelected.indexOf(false);
    const newSelected = [...state.casting.costChoicesSelected.slice(0, nextChoiceIndex), true, ...state.casting.costChoicesSelected.slice(nextChoiceIndex + 1)];
    const newChoices = selection.flatMap((s) => (s.value.kind === "object" ? s.value.id : []));
    const newBindings =
        bindAs && selection.length > 0
            ? withEntry(
                  state.casting.bindings,
                  bindAs,
                  selection.map((s) => s.value),
              )
            : state.casting.bindings;
    const nextState: GameState = { ...state, casting: { ...state.casting, costChoices: [...state.casting.costChoices, newChoices], costChoicesSelected: newSelected, bindings: newBindings } };
    return makeCostChoices(nextState);
}

//#endregion

//#region Pay mana

export function payManaOptions(state: GameState): ApplyResult {
    if (!state.casting) return fail("No casting in progress to pay for");
    const casting = state.casting;
    if (!casting.cost) return fail("Casting cost has not been locked in yet");
    const player = casting.player;
    const card = casting.card;
    const castName = getCastName(state, casting);
    if (!casting.cost?.mana) {
        if (casting.kind === "spell") return fail("Invalid mana cost for spell");
        else {
            const decisionState = openDecision(state, (id) =>
                yesNo({
                    id,
                    player,
                    prompt: `Activate ${castName}?`,
                    then: { kind: "costPayment" },
                }),
            );
            return ok(decisionState, []); // Null mana costs on activated abilities are fine, just skip this step
        }
    }

    const p = state.players[player];
    if (!p) return fail("Invalid player");
    let prompt = "";
    if (casting.kind === "spell") {
        prompt = `Pay ${costStr(casting.cost.mana)} to cast ${castName}?`;
    } else {
        prompt = `Pay ${costStr(casting.cost.mana)} to activate ${castName}?`;
    }
    if (canPayMana(p.manaPool, casting.cost.mana)) {
        const decisionState = openDecision(state, (id) =>
            yesNo({
                id: id,
                player: player,
                prompt,
                then: { kind: "costPayment" },
            }),
        );
        return ok(decisionState, []);
    }

    const manaAbilities = getAllManaSources(state, player).filter((s) => {
        const sourceScope = { controller: player, bindings: {}, source: s.source };
        const cost = calculateFinalCost(state, sourceScope, s.ability);
        if (!cost.ok) return false;
        if (cost.value.mana && state.players[player] && !canPayMana(state.players[player].manaPool, cost.value.mana)) return false;
        if (!couldPayFinalNonManaCost(state, sourceScope, cost.value.components, [], getReservedObjects(state))) return false;
        return true;
    });
    if (manaAbilities.length === 0) return fail("Not enough mana abilities left to pay for this spell");
    const options = manaAbilities.map((ability) => abilityChoice(ability.source, ability.ref, getCardName(state, ability.source)));

    prompt =
        casting.kind === "spell" ? `Add mana to cast ${castName}?\n(total cost is ${costStr(casting.cost.mana)})` : `Add mana to activate ${castName}? (total cost is ${costStr(casting.cost.mana)})`;

    const decisionState = openDecision(state, (id) =>
        chooseOne({
            id,
            options,
            player,
            prompt,
            then: { kind: "costPayment" },
            onCancel: { kind: "cancelAbility" },
        }),
    );
    return ok(decisionState, []);
}

export function applyAddManaDecision(state: GameState, answer: readonly Choice[]): ApplyResult {
    if (!state.casting) return fail("No spell is currently being cast");
    if (answer.length !== 1) return fail("Can only select one mana ability to use at a time");
    const choice = answer[0]!;
    if (choice.value.kind !== "ability") return fail("Adding mana while casting has to be via an ability");
    const activatedResult = activateManaAbility(state, state.casting.player, choice.value.id, choice.value.ref);
    if (!activatedResult.ok) return activatedResult;
    const casting = activatedResult.state.casting;
    if (!casting) return fail("No spell is currently being cast");
    const nextState: GameState = {
        ...activatedResult.state,
        casting: {
            ...casting,
            events: [...casting.events, ...activatedResult.events],
        },
    };
    if (activatedResult.status === "waiting") return ok(nextState, []); // waiting for a decision; return as is

    return payManaOptions(nextState);
}

//#endregion

//#region Cast commit or cancel

export function applyCommitSpellDecision(state: GameState, answer: boolean): ApplyResult {
    if (answer) {
        return commitCast(state);
    } else {
        return cancelCast(state);
    }
}

export function cancelCast(state: GameState): ApplyResult {
    if (!state.casting) return fail("No casting in progress to cancel");
    const event: GameEvent =
        state.casting.kind === "spell"
            ? {
                  type: "spellCastCancelled",
                  player: state.casting.player,
                  card: state.casting.originalCard,
                  cardName: getCardName(state.casting.rollback, state.casting.originalCard),
              }
            : {
                  type: "abilityActivateCancelled",
                  player: state.casting.player,
                  abilitySource: state.casting.sourceSnapshot.id,
                  description: abilityText(state.casting.ability, state.casting.sourceSnapshot.chars.name),
                  sourceName: state.casting.sourceSnapshot.chars.name,
              };
    return ok(state.casting.rollback, [event]);
}

export function commitCast(state: GameState): ApplyResult {
    const castingInfo = state.casting;
    if (!castingInfo) return fail("No spell is being cast");

    const p = state.players[castingInfo.player];
    if (!p) return fail("Invalid player");

    const playerPaid = payCastingCost(state, castingInfo);
    if (!playerPaid.ok || playerPaid.status === "waiting") return playerPaid;
    return finishCastCommit(playerPaid.state, playerPaid.events);
}

export function payCastingCost(state: GameState, casting: CastingInProgress): FlowResult {
    if (!casting.cost) return done(state, []);
    const snapshot = casting.kind === "spell" ? snapshotObject(state, casting.card) : casting.sourceSnapshot;
    if (!snapshot) return fail("Unable to locate spell");
    const validationResult = validateCostChoices(state, casting.player, casting.cost, casting.costChoices ?? []);
    if (!validationResult.ok) return fail("Casting cost validation failed: " + validationResult.error);

    return startCostPayment(state, casting.player, snapshot, casting.ability, casting.cost, casting.costChoices, casting.bindings, "cast", casting.events);
}

export function finishCastCommit(state: GameState, events: readonly GameEvent[]) {
    const castingInfo = state.casting;
    if (!castingInfo) return fail("No spell is being cast");
    let entry: NewStackEntry | null = null;
    const out: GameEvent[] = [...events];
    switch (castingInfo.kind) {
        case "spell": {
            entry = {
                controller: castingInfo.player,
                kind: castingInfo.kind,
                ability: castingInfo.ability,
                source: castingInfo.card,
                bindings: castingInfo.bindings,
            };
            entry = { ...entry, ...omitUndefined({ targets: castingInfo.targets }) };
            const spellLki = snapshotObject(state, castingInfo.card);
            if (!spellLki) return fail("Unable to snapshot spell on the stack");
            out.push({
                type: "spellCast",
                card: castingInfo.card,
                player: castingInfo.player,
                targets: castingInfo.targets ? castingInfo.targets.flat() : null, //TODO: Consider making event layered too
                spellLki: spellLki,
            });
            const stackState = pushStackEntry(state, entry);
            return grantPriority(clearStateProperty(stackState, "casting"), out, castingInfo.player, 0);
        }
        case "activated": {
            entry = {
                controller: castingInfo.player,
                kind: "ability",
                ability: castingInfo.ability,
                source: castingInfo.sourceSnapshot.id,
                bindings: castingInfo.bindings,
                sourceSnapshot: castingInfo.sourceSnapshot,
            };
            entry = { ...entry, ...omitUndefined({ targets: castingInfo.targets }) };
            out.push({
                type: "abilityActivated",
                abilitySourceLki: entry.sourceSnapshot,
                player: castingInfo.player,
                targets: castingInfo.targets ? castingInfo.targets.flat() : null, //TODO: Consider making event layered too
                description: abilityText(entry.ability, entry.sourceSnapshot.chars.name),
            });
            const stackState = pushStackEntry(state, entry);
            return grantPriority(clearStateProperty(stackState, "casting"), out, castingInfo.player, 0);
        }
        default:
            return assertNever(castingInfo);
    }
}

//#endregion

//#region Helpers

function getCastName(state: GameState, casting: CastingInProgress): string {
    if (casting.kind === "spell") return `spell ${getCardName(state, casting.card, true)}`;
    else if (casting.kind === "activated") return `${casting.sourceSnapshot.chars.name}'s ability`;
    return assertNever(casting);
}

//#endregion
