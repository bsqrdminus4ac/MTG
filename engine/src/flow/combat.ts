import { applySequentially, fail, ok, type ApplyResult } from "../core/result";
import { clearStateProperty, withEntry } from "../core/util";
import type { ObjectSnapshot } from "../model/characteristics";
import { getCardName, hasCardType, hasKeyword, snapshotObject } from "../model/characteristics";
import { chooseMany, chooseOne, nullChoice, objectChoice, orderingDecision, playerChoice, type Choice } from "../model/decisions";
import type { GameEvent, ProposedEvent } from "../model/events";
import type { ObjectId, PlayerId } from "../model/ids";
import type { AttackableTarget, CombatInfo, CombatInProgress, GameState } from "../model/state";
import { openDecision } from "../rules/pending";
import { tapPermanent } from "../rules/primitives";
import { cantAttackDueToRestriction, cantBeBlockedByDueToRestriction, cantBlockDueToRestriction } from "../rules/rulesModifications";
import { givePriorityToActivePlayer } from "./priority";
import { beginReplacement } from "./replacement";

export const isAttacking = (state: GameState, object: ObjectId): boolean => state.combat !== undefined && state.combat.attackers[object]?.attackTarget !== undefined;
export const isBlocking = (state: GameState, object: ObjectId): boolean => {
    if (!state.combat) return false;
    for (const info of Object.values(state.combat.attackers)) {
        if (info.blockedBy && info.blockedBy.includes(object)) return true;
    }
    return false;
};
export const isBlocked = (state: GameState, object: ObjectId): boolean => state.combat !== undefined && (state.combat.attackers[object]?.blockedBy?.length ?? 0) > 0;

//#region Declare Attackers

export function beginCombat(state: GameState): ApplyResult {
    if (state.combat) return fail("Combat already in progress");
    if (state.turn.step !== "declareAttackers") return fail("Combat can only begin during the declare attackers step");

    const creaturesThatCanAttack: ObjectId[] = [];
    for (const objId of state.battlefield) {
        if (hasCardType(state, objId, "Creature") && canCreatureAttack(state, objId)) {
            creaturesThatCanAttack.push(objId);
        }
    }
    const creaturesWithLegalTargets = creaturesThatCanAttack.filter((c) => getAttackableTargets(state, c).length > 0);
    if (creaturesWithLegalTargets.length === 0) return ok(state, []);

    const options: Choice[] = creaturesWithLegalTargets.map((obj) => objectChoice(obj, getCardName(state, obj)));
    const combatProgress: CombatInProgress = { rollback: state, attackers: {} };
    return ok(
        openDecision({ ...state, combat: combatProgress }, (id) =>
            chooseMany({
                id,
                min: 0,
                max: options.length,
                options,
                player: state.turn.activePlayer,
                prompt: "Choose attackers",
                then: { kind: "selectAttackers" },
            }),
        ),
        [],
    );
}

export function applyAttackSelectionDecision(state: GameState, selection: readonly Choice[]): ApplyResult {
    if (state.turn.step !== "declareAttackers") return fail("Attackers can only be selected during the declare attackers step");
    if (!state.combat) return fail("Can't select attackers before combat has started");
    if (selection.length === 0) {
        return givePriorityToActivePlayer(clearStateProperty(state, "combat"), []);
    }
    const attackers: Record<ObjectId, CombatInfo> = {};
    for (const choice of selection) {
        if (choice.value.kind !== "object") continue;
        const objId = choice.value.id;
        const attackableTargets = getAttackableTargets(state, objId);
        if (attackableTargets.length === 0) continue;
        attackers[objId] =
            attackableTargets.length === 1
                ? {
                      id: objId,
                      attackTarget: attackableTargets[0]!,
                  }
                : {
                      id: objId,
                      attackableTargets: attackableTargets,
                  };
    }
    if (Object.keys(attackers).length === 0) {
        return givePriorityToActivePlayer(clearStateProperty(state, "combat"), []);
    }
    return chooseAttackTargets({ ...state, combat: { ...state.combat, attackers } });
}

export function chooseAttackTargets(state: GameState): ApplyResult {
    if (state.turn.step !== "declareAttackers") return fail("Attackers can only be selected during the declare attackers step");
    if (!state.combat) return fail("Can't select attack targets before combat has started");
    if (!state.combat.attackers || Object.keys(state.combat.attackers).length === 0) return fail("No legal attackers have been declared");
    for (const attacker of Object.values(state.combat.attackers)) {
        if (attacker.attackableTargets) {
            const options: Choice[] = attacker.attackableTargets.flatMap((target) => {
                if (target.kind === "object") {
                    const obj = state.objects[target.id];
                    if (!obj) return [];
                    return objectChoice(target.id, `Attack ${obj.controller}'s ${getCardName(state, target.id)} (#${target.id})`);
                } else {
                    return playerChoice(target.id, `Attack ${target.id}`);
                }
            });
            if (options.length === 0) {
                // roll back to before attackers were chosen
                return fail("Invalid attack, rollback not yet implemented");
            } else if (options.length > 1) {
                const next = { ...state, combat: { ...state.combat, currentTargetDecision: attacker.id } };
                return ok(
                    openDecision(next, (id) =>
                        chooseOne({
                            id,
                            options,
                            player: next.turn.activePlayer,
                            prompt: `Select target to attack with ${getCardName(next, attacker.id)} (#${attacker.id})`,
                            then: { kind: "selectAttackTargets" },
                            onCancel: { kind: "cancelAttacks" },
                        }),
                    ),
                    [],
                );
            }
        }
    }
    return declareAttacks(state);
}

export function applyAttackTargetDecision(state: GameState, selection: readonly Choice[]): ApplyResult {
    if (state.turn.step !== "declareAttackers") return fail("Attackers can only be selected during the declare attackers step");
    if (!state.combat) return fail("Can't select attack targets before combat has started");
    if (!state.combat.attackers || Object.keys(state.combat.attackers).length === 0) return fail("No legal attackers have been declared");
    if (!state.combat.currentTargetDecision || !(state.combat.currentTargetDecision in state.combat.attackers)) return fail("No attack targeting decision is in progress");
    if (selection.length !== 1 || selection[0] === undefined) return fail("Must select exactly one target to attack");
    const attackers = { ...state.combat.attackers };
    let target: AttackableTarget;
    if (selection[0].value.kind === "object") {
        target = { kind: "object", id: selection[0].value.id };
    } else if (selection[0].value.kind === "player") {
        target = { kind: "player", id: selection[0].value.id };
    } else return fail("Invalid type of target to attack");
    const blockingPlayer = target.kind === "player" ? target.id : state.objects[target.id]?.controller;
    attackers[state.combat.currentTargetDecision] = {
        ...attackers[state.combat.currentTargetDecision],
        attackTarget: target,
        attackableTargets: undefined,
        id: state.combat.currentTargetDecision,
        blockingPlayer,
    };
    return chooseAttackTargets({ ...state, combat: { ...state.combat, attackers, currentTargetDecision: undefined } });
}

export function declareAttacks(state: GameState): ApplyResult {
    if (state.turn.step !== "declareAttackers") return fail("Attackers can only be declared during the declare attackers step");
    if (!state.combat) return fail("Can't select attack targets before combat has started");
    if (!state.combat.attackers || Object.keys(state.combat.attackers).length === 0) return fail("No legal attackers have been declared");
    if (state.combat.currentTargetDecision) return fail("An attack targeting decision is still in progress");
    if (Object.values(state.combat.attackers).some((a) => !a.attackTarget)) return fail("Not all attackers have a chosen target");
    const result = applySequentially(
        state,
        Object.values(state.combat.attackers).map((a) => (currentState: GameState) => tapPermanent(currentState, a.id)),
    );
    if (!result.ok) return result;
    const attackEvents: GameEvent[] = Object.values(state.combat.attackers).flatMap((a) => {
        const attackerLki = snapshotObject(result.state, a.id);
        if (!attackerLki) return [];
        if (!a.attackTarget) return [];
        if (a.attackTarget.kind === "object") {
            const targetLki = snapshotObject(result.state, a.attackTarget.id);
            if (!targetLki) return [];
            return {
                type: "attackDeclared",
                object: a.id,
                attackerLki,
                player: state.turn.activePlayer,
                target: a.attackTarget,
                targetLki,
            };
        } else {
            return {
                type: "attackDeclared",
                object: a.id,
                attackerLki,
                player: state.turn.activePlayer,
                target: a.attackTarget,
                targetName: a.attackTarget.id,
            };
        }
    });
    return givePriorityToActivePlayer(result.state, [...result.events, ...attackEvents]);
}

export function cancelAttacks(state: GameState, player: PlayerId): ApplyResult {
    if (!state.combat || !state.combat.rollback) return fail("Unable to roll back to before attackers were chosen");
    return ok(state.combat.rollback, [{ type: "attacksCancelled", player }]);
}

function canCreatureAttack(state: GameState, creature: ObjectId): boolean {
    const obj = state.objects[creature];
    if (!obj) return false;
    if (obj.zone !== "battlefield") return false;
    if (obj.controller !== state.turn.activePlayer) return false;
    if (obj.tapped) return false;
    if (obj.turnEnteredZone === state.turn.number && !hasKeyword(state, creature, "haste")) return false;
    return true;
}

function getAttackableTargets(state: GameState, creature: ObjectId): AttackableTarget[] {
    if (cantAttackDueToRestriction(state, creature)) return [];
    const targets: AttackableTarget[] = [];
    for (const objId of state.battlefield) {
        const obj = state.objects[objId];
        if (!obj) continue;
        if (obj.controller === state.turn.activePlayer) continue;
        if (!hasCardType(state, objId, "Planeswalker")) continue;
        if (cantAttackDueToRestriction(state, creature, { kind: "object", id: objId })) continue;
        targets.push({ kind: "object", id: objId });
    }
    for (const player of Object.values(state.players)) {
        if (player.id === state.turn.activePlayer) continue;
        if (cantAttackDueToRestriction(state, creature, { kind: "player", id: player.id })) continue;
        targets.push({ kind: "player", id: player.id });
    }
    return targets;
}

//#endregion

//#region Declare Blockers

export function beginDeclareBlockers(state: GameState): ApplyResult {
    if (state.turn.step !== "declareBlockers") return fail("Blockers can only be declared during the declare blockers step");
    if (!state.combat) return fail("No combat in progress to declare blockers for");
    if (!state.combat.attackers || Object.keys(state.combat.attackers).length === 0) return fail("No attackers have been declared this combat");
    const currentCombat = { ...state.combat };
    currentCombat.rollback = state;
    const playersBeingAttacked = getPlayersBeingAttacked(state);
    if (playersBeingAttacked.length === 0) return fail("No players are being attacked");
    if (playersBeingAttacked.length > 1) return fail("Attacking multiple opponents at once is not yet implemented");

    const blocker = playersBeingAttacked[0]!;
    const availableBlockers = getAllAvailableBlockers(state, blocker);
    if (availableBlockers.length === 0) return givePriorityToActivePlayer(state, []);
    currentCombat.blocksChosen = Object.fromEntries(availableBlockers.map((b) => [b, false]));

    return chooseBlockers({ ...state, combat: currentCombat }, blocker);
}

const SKIP_BLOCKS_ID = "SkipBlocks";

export function chooseBlockers(state: GameState, player: PlayerId): ApplyResult {
    if (state.turn.step !== "declareBlockers") return fail("Blockers can only be declared during the declare blockers step");
    if (!state.combat) return fail("No combat in progress to declare blockers for");
    if (!state.combat.attackers || Object.keys(state.combat.attackers).length === 0) return fail("No attackers have been declared this combat");
    if (!state.combat.blocksChosen || Object.keys(state.combat.blocksChosen).length === 0) return fail("No blockers available to choose");
    let currentBlocks = { ...state.combat.blocksChosen };
    let currentState = { ...state };
    const isFirstChoice = !Object.values(state.combat.blocksChosen).includes(true);
    for (const blocker of getAllAvailableBlockers(state, player)) {
        if (!state.combat.blocksChosen[blocker]) {
            const blockOptions = getBlockableAttackers(state, blocker);
            if (blockOptions.length === 0) {
                currentBlocks = withEntry(currentBlocks, blocker, true);
                currentState = { ...state, combat: { ...state.combat, blocksChosen: currentBlocks } };
            } else {
                const options = [
                    ...blockOptions.map((attacker) => objectChoice(attacker, `Block ${getCardName(currentState, attacker)} (#${attacker})`)),
                    nullChoice(SKIP_BLOCKS_ID, "Don't block anything"),
                ];
                return ok(
                    openDecision(currentState, (id) =>
                        chooseOne({
                            id,
                            options,
                            player: player,
                            prompt: `Choose which attacker to block with ${getCardName(currentState, blocker, true)}`,
                            then: { kind: "selectBlockers", blocker },
                            onCancel: isFirstChoice ? undefined : { kind: "cancelBlocks" },
                        }),
                    ),
                    [],
                );
            }
        }
    }
    // All blocks have been chosen
    return declareBlocks(currentState, player);
}

export function applyChooseBlocksDecision(state: GameState, player: PlayerId, blocker: ObjectId, answer: readonly Choice[]): ApplyResult {
    if (state.turn.step !== "declareBlockers") return fail("Blockers can only be declared during the declare blockers step");
    if (!state.combat) return fail("No combat in progress to declare blockers for");
    if (!state.combat.attackers || Object.keys(state.combat.attackers).length === 0) return fail("No attackers have been declared this combat");
    if (!state.combat.blocksChosen || !(blocker in state.combat.blocksChosen)) return fail("No blockers available to choose");
    if (answer.length !== 1 || !answer[0]) return fail("Each creature can only block exactly one creature");
    const currentBlockers = { ...state.combat.blocksChosen };
    const currentAttackers = { ...state.combat.attackers };
    if (answer[0].value.kind === "object") {
        const attacker = answer[0].value.id;
        if (!(attacker in currentAttackers)) {
            return fail("Chose to block a nonexistant attacker");
        }
        if (currentAttackers[attacker]?.blockedBy) {
            currentAttackers[attacker].blockedBy = [...currentAttackers[attacker].blockedBy, blocker];
        } else {
            currentAttackers[attacker] = { ...currentAttackers[attacker], id: attacker, blockedBy: [blocker] };
        }
    }
    currentBlockers[blocker] = true;
    return chooseBlockers({ ...state, combat: { ...state.combat, attackers: currentAttackers, blocksChosen: currentBlockers } }, player);
}

export function declareBlocks(state: GameState, player: PlayerId): ApplyResult {
    if (state.turn.step !== "declareBlockers") return fail("Blockers can only be declared during the declare blockers step");
    if (!state.combat) return fail("No combat in progress to declare blockers for");
    if (!state.combat.attackers || Object.keys(state.combat.attackers).length === 0) return fail("No attackers have been declared this combat");
    if (!state.combat.blocksChosen || Object.values(state.combat.blocksChosen).includes(false)) return fail("Blocks have not yet been chosen");

    const events: GameEvent[] = [];
    for (const attacker of Object.values(state.combat.attackers)) {
        const attackerLki = snapshotObject(state, attacker.id)!;
        if (attacker.blockedBy) {
            events.push(
                ...attacker.blockedBy.map(
                    (blocker): GameEvent => ({
                        type: "blockDeclared",
                        player,
                        attackerLki,
                        blockerLki: snapshotObject(state, blocker)!,
                    }),
                ),
            );
        }
    }
    return givePriorityToActivePlayer({ ...state, combat: { ...state.combat, rollback: null } }, events);
}

export function cancelBlocks(state: GameState, player: PlayerId): ApplyResult {
    if (!state.combat || !state.combat.rollback) return fail("Unable to roll back to before blockers were chosen");
    return ok(state.combat.rollback, [{ type: "blocksCancelled", player }]);
}

function getPlayersBeingAttacked(state: GameState): PlayerId[] {
    if (!state.combat?.attackers) return [];
    return [
        ...new Set(
            Object.values(state.combat.attackers).flatMap((a) => {
                if (a.attackTarget?.kind === "player") {
                    return a.attackTarget.id;
                } else if (a.attackTarget?.kind === "object") {
                    const obj = state.objects[a.attackTarget.id];
                    if (!obj) return [];
                    return obj.controller;
                } else {
                    return [];
                }
            }),
        ),
    ];
}

function getAllAvailableBlockers(state: GameState, player: PlayerId): ObjectId[] {
    const blockers: ObjectId[] = [];
    for (const objId of state.battlefield) {
        const obj = state.objects[objId];
        if (!obj) continue;
        if (obj.controller !== player) continue;
        if (!hasCardType(state, objId, "Creature")) continue;
        if (obj.tapped) continue;
        blockers.push(objId);
    }
    return blockers;
}

function getBlockableAttackers(state: GameState, blocker: ObjectId): ObjectId[] {
    if (!state.combat?.attackers) return [];
    return Object.values(state.combat.attackers).flatMap((a) => (canBlockThisAttacker(state, blocker, a) ? a.id : []));
}

function canBlockThisAttacker(state: GameState, blocker: ObjectId, attacker: CombatInfo): boolean {
    const blockObj = state.objects[blocker];
    const attackObj = state.objects[attacker.id];
    if (!blockObj) return false;
    if (!attackObj) return false;
    if (blockObj.zone !== "battlefield" || attackObj.zone !== "battlefield") return false;
    if (blockObj.tapped) return false;
    if (!hasCardType(state, blocker, "Creature") || !hasCardType(state, attacker.id, "Creature")) return false;
    if (blockObj.controller === attackObj.controller) return false;
    if (cantBlockDueToRestriction(state, blocker, attacker.id)) return false;
    if (cantBeBlockedByDueToRestriction(state, attacker.id, blocker)) return false;
    return true;
}

//#endregion

//#region Combat Damage

export function startCombatDamage(state: GameState): ApplyResult {
    if (state.turn.step !== "combatDamage") return fail("Combat damage can only be dealt during the combat damage step");
    if (!state.combat) return fail("No combat in progress to process damage for");
    if (!state.combat.attackers || Object.keys(state.combat.attackers).length === 0) return fail("No attackers have been declared");
    for (const attacker of Object.values(state.combat.attackers)) {
        if ((attacker.blockedBy?.length ?? 0) > 1 && !attacker.blockOrder) {
            return ok(
                openDecision(state, (id) =>
                    orderingDecision({
                        id,
                        player: state.turn.activePlayer,
                        options: attacker.blockedBy!.map((blocker): Choice => objectChoice(blocker, getCardName(state, blocker, true))),
                        prompt: `Choose the order that ${getCardName(state, attacker.id, true)} will deal damage to its blockers`,
                        then: { kind: "selectDamageOrder", attacker: attacker.id },
                    }),
                ),
                [],
            );
        }
    }
    //TODO: Handle first strike
    return processCombatDamage(state, false);
}

export function applyDamageOrderingDecision(state: GameState, attacker: ObjectId, order: readonly number[]): ApplyResult {
    if (state.turn.step !== "combatDamage") return fail("Combat damage can only be dealt during the combat damage step");
    if (!state.combat) return fail("No combat in progress to process damage for");
    if (!state.combat.attackers || Object.keys(state.combat.attackers).length === 0) return fail("No attackers have been declared");
    if (!(attacker in state.combat.attackers) || state.combat.attackers[attacker]?.blockedBy?.length !== order.length) return fail("Invalid ordering for combat damage");
    return startCombatDamage({ ...state, combat: { ...state.combat, attackers: withEntry(state.combat.attackers, attacker, { ...state.combat.attackers[attacker], blockOrder: order }) } });
}

export function processCombatDamage(state: GameState, isFirstStrikeStep?: boolean): ApplyResult {
    if (state.turn.step !== "combatDamage") return fail("Combat damage can only be dealt during the combat damage step");
    if (!state.combat) return fail("No combat in progress to process damage for");
    if (!state.combat.attackers || Object.keys(state.combat.attackers).length === 0) return fail("No attackers have been declared");

    const snapshots = new Map<ObjectId, ObjectSnapshot>();
    const combatEvents = Object.values(state.combat.attackers).flatMap((attacker) => buildCombatDamageEvents(state, attacker, snapshots, isFirstStrikeStep));
    const combatResult = beginReplacement(clearStateProperty(state, "combat"), combatEvents, { kind: "combatDamage" });

    if (!combatResult.ok || combatResult.status === "waiting") return combatResult;
    else return givePriorityToActivePlayer(combatResult.state, combatResult.events);
}

const snap = (state: GameState, snapshots: Map<ObjectId, ObjectSnapshot>, id: ObjectId) => {
    let s = snapshots.get(id);
    if (!s) {
        s = snapshotObject(state, id) ?? undefined;
        if (s) snapshots.set(id, s);
    }
    return s;
};

function buildCombatDamageEvents(state: GameState, combatInfo: CombatInfo, snapshots: Map<ObjectId, ObjectSnapshot>, isFirstStrikeStep?: boolean): readonly ProposedEvent[] {
    const obj = state.objects[combatInfo.id];
    if (!obj || obj.zone !== "battlefield" || obj.controller !== state.turn.activePlayer || !hasCardType(state, combatInfo.id, "Creature")) return [];
    const attackerSnapshot = snap(state, snapshots, combatInfo.id);
    if (!attackerSnapshot) return [];

    const combatEvents: ProposedEvent[] = [];

    const blockingPlayer = combatInfo.blockingPlayer;
    let attackerDamageLeft = attackerSnapshot.chars.power ?? 0;
    const hasTrample = hasKeyword(state, combatInfo.id, "trample", attackerSnapshot.chars);

    if (combatInfo.blockedBy && blockingPlayer) {
        const blockOrder = combatInfo.blockOrder ?? [0];
        for (let orderIndex = 0; orderIndex < blockOrder.length; orderIndex++) {
            const i = blockOrder[orderIndex]!;
            const blocker = combatInfo.blockedBy[i];
            const blockerSnapshot = blocker ? snap(state, snapshots, blocker) : undefined;
            if (!blocker || !blockerSnapshot) continue;

            const isLastBlocker = orderIndex === blockOrder.length - 1;

            if (isStillValidBlocker(state, blocker, blockingPlayer)) {
                const blockerToughness = blockerSnapshot.chars.toughness ?? 0;
                const damageToDeal = !hasTrample && isLastBlocker ? attackerDamageLeft : Math.min(attackerDamageLeft, blockerToughness);
                const damageBlockerDeals = blockerSnapshot.chars.power ?? 0;

                if (damageToDeal > 0) combatEvents.push({ kind: "damageObject", source: attackerSnapshot, target: blockerSnapshot, amount: damageToDeal, isCombatDamage: true });
                if (damageBlockerDeals > 0) combatEvents.push({ kind: "damageObject", source: blockerSnapshot, target: attackerSnapshot, amount: damageBlockerDeals, isCombatDamage: true });

                attackerDamageLeft = attackerDamageLeft - damageToDeal;
            }
        }
    }
    if (combatInfo.attackTarget && isStillLegalTarget(state, combatInfo.id, combatInfo.attackTarget) && attackerDamageLeft > 0 && (hasTrample || !combatInfo.blockedBy)) {
        if (combatInfo.attackTarget.kind === "object") {
            const targetSnapshot = snap(state, snapshots, combatInfo.attackTarget.id);
            if (targetSnapshot) {
                combatEvents.push({ kind: "damageObject", source: attackerSnapshot, target: targetSnapshot, amount: attackerDamageLeft, isCombatDamage: true });
            }
        } else {
            combatEvents.push({ kind: "damagePlayer", source: attackerSnapshot, target: combatInfo.attackTarget.id, amount: attackerDamageLeft, isCombatDamage: true });
        }
    }
    return combatEvents;
}

function isStillValidBlocker(state: GameState, blocker: ObjectId, blockingPlayer: PlayerId): boolean {
    const obj = state.objects[blocker];
    if (!obj) return false;
    if (obj.zone !== "battlefield") return false;
    if (!hasCardType(state, blocker, "Creature")) return false;
    if (obj.controller !== blockingPlayer) return false;
    return true;
}

function isStillLegalTarget(state: GameState, attacker: ObjectId, target: AttackableTarget): boolean {
    if (target.kind === "object") {
        const obj = state.objects[target.id];
        if (!obj) return false;
        if (obj.zone !== "battlefield") return false;
        if (obj.controller === state.objects[attacker]?.controller) return false;
        if (!hasCardType(state, target.id, "Planeswalker")) return false;
    } else {
        if (state.objects[attacker]?.controller === target.id) return false;
    }
    return true;
}

//#endregion
