import { goodResult, isTrue, type Result } from "../core/result";
import { addToMapArray, assertNever } from "../core/util";
import type { AbilityOfKind, AbilityRef } from "../model/abilities";
import type { ObjectSnapshot } from "../model/characteristics";
import { getAllAbilities, snapshotObject } from "../model/characteristics";
import { isRulesModification, type RulesModData, type RulesModification } from "../model/continuous";
import type { NonManaCost } from "../model/costs";
import { evalAmount, type AmountScope } from "../model/evaluation/amounts";
import { evalObjectPredicate, evalPlayerPredicate } from "../model/evaluation/evalPredicates";
import type { EffectId, ObjectId, PlayerId, RulesModKey } from "../model/ids";
import { memoByState, refKey, storedKey } from "../model/layers";
import { combineManaCosts, scaleManaCost, subtractManaCosts, type ManaCost } from "../model/mana";
import type { AttackableTarget, EvalScope, GameState } from "../model/state";

export const rulesModStoredKey = (id: EffectId, modIndex: number) => `${storedKey(id)}#${modIndex}` as RulesModKey;
export const rulesModRefKey = (source: ObjectId, ref: AbilityRef, modIndex: number): RulesModKey => `${refKey(source, ref)}#${modIndex}` as RulesModKey;

export type RulesModInfo = Map<RulesModification["kind"], RulesModData[]>;

const rulesModCache = memoByState(computeRulesMods);

export function cantAttackDueToRestriction(state: GameState, attacker: ObjectId, target?: AttackableTarget): boolean {
    const restrictions = getActiveRulesModifications(state).get("cantAttack");
    if (!restrictions) return false;
    for (const restriction of restrictions) {
        if (restriction.modification.kind !== "cantAttack") continue;
        if (rulesModAffectsObject(state, attacker, restriction)) {
            const targetFilter = restriction.modification.who;
            if (!targetFilter) return true;
            if (targetFilter.kind === "object" && target?.kind === "object") {
                const targetSnapshot = snapshotObject(state, target.id);
                if (!targetSnapshot) continue;
                if (isTrue(evalObjectPredicate(state, { source: restriction.sourceSnapshot.id, controller: restriction.controller, bindings: {} }, targetSnapshot, targetFilter.filter))) return true;
            } else if (targetFilter.kind === "player" && target?.kind === "player") {
                if (isTrue(evalPlayerPredicate(state, { source: restriction.sourceSnapshot.id, controller: restriction.controller, bindings: {} }, target.id, targetFilter.filter))) return true;
            }
        }
    }
    return false;
}

export function cantBlockDueToRestriction(state: GameState, blocker: ObjectId, attacker: ObjectId): boolean {
    const restrictions = getActiveRulesModifications(state).get("cantBlock");
    if (!restrictions) return false;
    for (const restriction of restrictions) {
        if (restriction.modification.kind !== "cantBlock") continue;
        if (rulesModAffectsObject(state, blocker, restriction)) {
            if (!restriction.modification.who) return true;
            const attackerSnapshot = snapshotObject(state, attacker);
            if (!attackerSnapshot) continue;
            if (isTrue(evalObjectPredicate(state, { source: restriction.sourceSnapshot.id, controller: restriction.controller, bindings: {} }, attackerSnapshot, restriction.modification.who)))
                return true;
        }
    }
    return false;
}

export function cantBeBlockedByDueToRestriction(state: GameState, attacker: ObjectId, blocker: ObjectId): boolean {
    const restrictions = getActiveRulesModifications(state).get("cantBeBlocked");
    if (!restrictions) return false;
    for (const restriction of restrictions) {
        if (restriction.modification.kind !== "cantBeBlocked") continue;
        if (rulesModAffectsObject(state, blocker, restriction)) {
            if (!restriction.modification.by) return true;
            const blockerSnapshot = snapshotObject(state, blocker);
            if (!blockerSnapshot) continue;
            if (isTrue(evalObjectPredicate(state, { source: restriction.sourceSnapshot.id, controller: restriction.controller, bindings: {} }, blockerSnapshot, restriction.modification.by)))
                return true;
        }
    }
    return false;
}

export function cantBeTargetedByDueToRestriction(state: GameState, target: ObjectId, source: ObjectId): boolean {
    const restrictions = getActiveRulesModifications(state).get("cantBeTargeted");
    if (!restrictions) return false;
    for (const restriction of restrictions) {
        if (restriction.modification.kind !== "cantBeTargeted") continue;
        if (rulesModAffectsObject(state, target, restriction)) {
            if (!restriction.modification.by) return true;
            const sourceSnapshot = snapshotObject(state, source);
            if (!sourceSnapshot) continue;
            if (isTrue(evalObjectPredicate(state, { source: restriction.sourceSnapshot.id, controller: restriction.controller, bindings: {} }, sourceSnapshot, restriction.modification.by)))
                return true;
        }
    }
    return false;
}

export function cantCastDueToRestriction(state: GameState, player: PlayerId, card: ObjectId): boolean {
    const restrictions = getActiveRulesModifications(state).get("cantCast");
    if (!restrictions) return false;
    for (const restriction of restrictions) {
        if (restriction.modification.kind !== "cantCast") continue;
        if (rulesModAffectsPlayer(state, player, restriction)) {
            if (!restriction.modification.what) return true;
            const cardSnapshot = snapshotObject(state, card);
            if (!cardSnapshot) continue;
            if (isTrue(evalObjectPredicate(state, { source: restriction.sourceSnapshot.id, controller: restriction.controller, bindings: {} }, cardSnapshot, restriction.modification.what)))
                return true;
        }
    }
    return false;
}

export function cantActivateAbilityDueToRestriction(state: GameState, player: PlayerId, source: ObjectId, ability: AbilityOfKind<"activated">): boolean {
    const restrictions = getActiveRulesModifications(state).get("cantActivateAbilities");
    if (!restrictions) return false;
    for (const restriction of restrictions) {
        if (restriction.modification.kind !== "cantActivateAbilities") continue;
        if (rulesModAffectsPlayer(state, player, restriction)) {
            if (!restriction.modification.includeManaAbilities && ability.isManaAbility) continue;
            if (!restriction.modification.what) return true;
            const sourceSnapshot = snapshotObject(state, source);
            if (!sourceSnapshot) continue;
            if (isTrue(evalObjectPredicate(state, { source: restriction.sourceSnapshot.id, controller: restriction.controller, bindings: {} }, sourceSnapshot, restriction.modification.what)))
                return true;
        }
    }
    return false;
}

export function cantPlayLandDueToRestriction(state: GameState, player: PlayerId): boolean {
    const restrictions = getActiveRulesModifications(state).get("cantPlayLands");
    if (!restrictions) return false;
    for (const restriction of restrictions) {
        if (restriction.modification.kind === "cantPlayLands" && rulesModAffectsPlayer(state, player, restriction)) {
            return true;
        }
    }
    return false;
}

export function getTotalCostModifications(
    state: GameState,
    scope: EvalScope,
    ability: AbilityOfKind<"spell" | "activated">,
    startingCost: ManaCost | null,
): Result<[ManaCost | null, readonly NonManaCost[], readonly { source: ObjectId; sourceName: string }[]]> {
    const restrictions = getActiveRulesModifications(state).get("modifyCost");
    if (!restrictions) return goodResult([startingCost, [], []]);
    const sourceSnapshot = snapshotObject(state, scope.source);
    const increases: ManaCost[] = [];
    const reductions: ManaCost[] = [];
    const additionalCosts: NonManaCost[] = [];
    const changes: { source: ObjectId; sourceName: string }[] = [];
    let costFloor: number | undefined;
    for (const restriction of restrictions) {
        if (restriction.modification.kind !== "modifyCost") continue;
        if (restriction.modification.costOf !== ability.kind) continue;
        if (!restriction.modification.includeManaAbilities && ability.kind === "activated" && ability.isManaAbility) continue;
        const restrictionScope: AmountScope = { source: restriction.sourceSnapshot.id, controller: restriction.controller, bindings: {}, sourceSnapshot: restriction.sourceSnapshot };
        if (
            rulesModAffectsPlayer(state, scope.controller, restriction) &&
            (!restriction.modification.what || (sourceSnapshot && isTrue(evalObjectPredicate(state, restrictionScope, sourceSnapshot, restriction.modification.what))))
        ) {
            let times = 1;
            if (restriction.modification.times) {
                const timeAmount = evalAmount(state, restrictionScope, restriction.modification.times, true);
                if (!timeAmount.ok) return timeAmount;
                times = timeAmount.value;
            }
            if (restriction.modification.increase) increases.push(times > 1 ? scaleManaCost(restriction.modification.increase, times) : restriction.modification.increase);
            if (restriction.modification.reduce) reductions.push(times > 1 ? scaleManaCost(restriction.modification.reduce, times) : restriction.modification.reduce);
            if (restriction.modification.manaCostFloor) costFloor = costFloor ? Math.max(costFloor, restriction.modification.manaCostFloor) : restriction.modification.manaCostFloor;
            if (restriction.modification.addComponents) additionalCosts.push(...restriction.modification.addComponents);
            changes.push({ source: restriction.sourceSnapshot.id, sourceName: restriction.sourceSnapshot.chars.name });
        }
    }
    let currentCost = startingCost;
    currentCost = increases.reduce((total, next) => combineManaCosts(total, next), currentCost);
    currentCost = reductions.reduce((total, next) => subtractManaCosts(total, next), currentCost);
    if (costFloor && currentCost) currentCost = { generic: Math.max(currentCost.generic, costFloor - currentCost.pips.length), pips: currentCost.pips };
    return goodResult([currentCost, additionalCosts, changes]);
}

export function getActiveRulesModifications(state: GameState): RulesModInfo {
    return rulesModCache(state);
}

function computeRulesMods(state: GameState): RulesModInfo {
    const rulesMods: RulesModInfo = new Map();
    state.continuousEffects.forEach((effect) =>
        effect.modifications.forEach((modification, i) => {
            if (!isRulesModification(modification)) return;
            addToMapArray(rulesMods, modification.kind, {
                key: rulesModStoredKey(effect.id, i),
                sourceSnapshot: effect.sourceSnapshot,
                controller: effect.controller,
                affects: effect.affects,
                modification: modification,
                modIndex: i,
                timestamp: effect.timestamp,
            });
        }),
    );

    state.battlefield.forEach((objId) => {
        const abilities = getAllAbilities(state, objId);
        abilities.forEach((abilityInfo) => {
            if (abilityInfo.ability.kind === "keyword") {
                deriveRestrictionFromKeyword(state, rulesMods, objId, abilityInfo.ability, abilityInfo.ref);
            } else if (abilityInfo.ability.kind === "static") {
                if (!(abilityInfo.ability.activeZones === "all" || abilityInfo.ability.activeZones.includes("battlefield"))) return;
                for (const [i, modification] of abilityInfo.ability.effect.modifications.entries()) {
                    if (!isRulesModification(modification)) continue;
                    const snap = snapshotObject(state, objId);
                    if (!snap) continue;
                    addToMapArray(rulesMods, modification.kind, {
                        key: rulesModRefKey(objId, abilityInfo.ref, i),
                        sourceSnapshot: snap,
                        controller: snap.controller,
                        affects: abilityInfo.ability.effect.affects,
                        modification: modification,
                        modIndex: i,
                        timestamp: snap.timestamp,
                    });
                }
            }
        });
    });
    return rulesMods;
}

function deriveRestrictionFromKeyword(state: GameState, rulesMods: RulesModInfo, objId: ObjectId, ability: AbilityOfKind<"keyword">, ref: AbilityRef): void {
    const snap = snapshotObject(state, objId);
    if (!snap) return;
    if (ability.keyword === "defender") {
        addToMapArray(rulesMods, "cantAttack", {
            key: rulesModRefKey(objId, ref, 0),
            sourceSnapshot: snap,
            controller: snap.controller,
            affects: { kind: "self" },
            modification: { kind: "cantAttack" },
            modIndex: 0,
            fromKeyword: "defender",
            timestamp: snap.timestamp,
        });
    } else if (ability.keyword === "flying") {
        addToMapArray(rulesMods, "cantBeBlocked", {
            key: rulesModRefKey(objId, ref, 0),
            sourceSnapshot: snap,
            controller: snap.controller,
            affects: { kind: "self" },
            modification: {
                kind: "cantBeBlocked",
                by: {
                    kind: "not",
                    of: {
                        kind: "any",
                        of: [
                            { kind: "hasKeyword", keyword: "flying" },
                            { kind: "hasKeyword", keyword: "reach" },
                        ],
                    },
                },
            },
            modIndex: 0,
            fromKeyword: "flying",
            timestamp: snap.timestamp,
        });
    } else if (ability.keyword === "hexproof") {
        addToMapArray(rulesMods, "cantBeTargeted", {
            key: rulesModRefKey(objId, ref, 0),
            sourceSnapshot: snap,
            controller: snap.controller,
            affects: { kind: "self" },
            modification: {
                kind: "cantBeTargeted",
                by: {
                    kind: "controlledBy",
                    who: "opponent",
                },
            },
            modIndex: 0,
            fromKeyword: "hexproof",
            timestamp: snap.timestamp,
        });
    } else if (ability.keyword === "indestructible") {
        addToMapArray(rulesMods, "replace", {
            key: rulesModRefKey(objId, ref, 0),
            sourceSnapshot: snap,
            controller: snap.controller,
            affects: { kind: "self" },
            modification: {
                kind: "replace",
                when: { kind: "zoneChange", cause: ["destroy"] },
                action: { kind: "skip" },
                description: "Indestructible",
            },
            modIndex: 0,
            fromKeyword: "indestructible",
            timestamp: snap.timestamp,
        });
    }
}

export function rulesModAffectsObject(state: GameState, objId: ObjectId, modification: RulesModData, enteringSnapshot?: ObjectSnapshot | undefined): boolean {
    switch (modification.affects.kind) {
        case "self":
            return modification.sourceSnapshot.id === objId;
        case "objects":
            return modification.affects.ids.includes(objId);
        case "matchingObjects": {
            const obj = state.objects[objId];
            if (!obj) return false;
            const zone = enteringSnapshot?.zone ?? obj.zone;
            if (modification.affects.zones && !modification.affects.zones.includes(zone)) return false;
            const snapshot = enteringSnapshot ?? snapshotObject(state, objId);
            if (!snapshot) return false;
            return isTrue(evalObjectPredicate(state, { source: modification.sourceSnapshot.id, controller: modification.controller, bindings: {} }, snapshot, modification.affects.filter));
        }
        case "matchingPlayers":
            return false;
        default:
            return assertNever(modification.affects);
    }
}

export function rulesModAffectsPlayer(state: GameState, player: PlayerId, modification: RulesModData): boolean {
    if (modification.affects.kind !== "matchingPlayers") return false;
    return isTrue(evalPlayerPredicate(state, { source: modification.sourceSnapshot.id, controller: modification.controller, bindings: {} }, player, modification.affects.filter));
}
