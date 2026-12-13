import { isTrue } from "../core/result";
import { addToMapArray, assertNever } from "../core/util";
import type { AbilityOfKind, AbilityRef } from "../model/abilities";
import { getAllAbilities, getCardName, snapshotObject } from "../model/characteristics";
import { isRulesModification, type RulesModData, type RulesModification } from "../model/continuous";
import type { NonManaCost } from "../model/costs";
import { evalObjectPredicate, evalPlayerPredicate } from "../model/evalPredicates";
import type { EffectId, ObjectId, PlayerId, RulesModKey } from "../model/ids";
import { refKey, storedKey } from "../model/layers";
import { combineManaCosts, subtractManaCosts, type ManaCost } from "../model/mana";
import type { AttackableTarget, EvalScope, GameState, ObjectSnapshot } from "../model/state";

export const rulesModStoredKey = (id: EffectId, modIndex: number) => `${storedKey(id)}#${modIndex}` as RulesModKey;
export const rulesModRefKey = (source: ObjectId, ref: AbilityRef, modIndex: number): RulesModKey => `${refKey(source, ref)}#${modIndex}` as RulesModKey;

export type RulesModInfo = Map<RulesModification["kind"], RulesModData[]>;

const rulesModCache = new WeakMap<GameState["objects"], WeakMap<GameState["continuousEffects"], RulesModInfo>>();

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
                if (isTrue(evalObjectPredicate({ source: restriction.source, controller: restriction.controller, bindings: {} }, targetSnapshot, targetFilter.filter))) return true;
            } else if (targetFilter.kind === "player" && target?.kind === "player") {
                if (isTrue(evalPlayerPredicate(state, { source: restriction.source, controller: restriction.controller, bindings: {} }, target.id, targetFilter.filter))) return true;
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
            if (isTrue(evalObjectPredicate({ source: restriction.source, controller: restriction.controller, bindings: {} }, attackerSnapshot, restriction.modification.who))) return true;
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
            if (isTrue(evalObjectPredicate({ source: restriction.source, controller: restriction.controller, bindings: {} }, blockerSnapshot, restriction.modification.by))) return true;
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
            if (isTrue(evalObjectPredicate({ source: restriction.source, controller: restriction.controller, bindings: {} }, sourceSnapshot, restriction.modification.by))) return true;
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
            if (isTrue(evalObjectPredicate({ source: restriction.source, controller: restriction.controller, bindings: {} }, cardSnapshot, restriction.modification.what))) return true;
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
            if (isTrue(evalObjectPredicate({ source: restriction.source, controller: restriction.controller, bindings: {} }, sourceSnapshot, restriction.modification.what))) return true;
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
): [ManaCost | null, readonly NonManaCost[], readonly { source: ObjectId; sourceName: string }[]] {
    const restrictions = getActiveRulesModifications(state).get("modifyCost");
    if (!restrictions) return [startingCost, [], []];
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
        if (
            rulesModAffectsPlayer(state, scope.controller, restriction) &&
            (!restriction.modification.what ||
                (sourceSnapshot && isTrue(evalObjectPredicate({ source: restriction.source, controller: restriction.controller, bindings: {} }, sourceSnapshot, restriction.modification.what))))
        ) {
            if (restriction.modification.increase) increases.push(restriction.modification.increase);
            if (restriction.modification.reduce) reductions.push(restriction.modification.reduce);
            if (restriction.modification.manaCostFloor) costFloor = costFloor ? Math.max(costFloor, restriction.modification.manaCostFloor) : restriction.modification.manaCostFloor;
            if (restriction.modification.addComponents) additionalCosts.push(...restriction.modification.addComponents);
            changes.push({ source: restriction.source, sourceName: restriction.sourceName });
        }
    }
    let currentCost = startingCost;
    currentCost = increases.reduce((total, next) => combineManaCosts(total, next), currentCost);
    currentCost = reductions.reduce((total, next) => subtractManaCosts(total, next), currentCost);
    if (costFloor && currentCost) currentCost = { generic: Math.max(currentCost.generic, costFloor - currentCost.pips.length), pips: currentCost.pips };
    return [currentCost, additionalCosts, changes];
}

export function getActiveRulesModifications(state: GameState): RulesModInfo {
    let byEffects = rulesModCache.get(state.objects);
    if (!byEffects) {
        byEffects = new WeakMap();
        rulesModCache.set(state.objects, byEffects);
    }
    let result = byEffects.get(state.continuousEffects);
    if (!result) {
        result = computeRulesMods(state);
        byEffects.set(state.continuousEffects, result);
    }
    return result;
}

function computeRulesMods(state: GameState): RulesModInfo {
    const rulesMods: RulesModInfo = new Map();
    state.continuousEffects.forEach((effect) =>
        effect.modifications.forEach((modification, i) => {
            if (!isRulesModification(modification)) return;
            addToMapArray(rulesMods, modification.kind, {
                key: rulesModStoredKey(effect.id, i),
                source: effect.source,
                sourceName: effect.sourceName,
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
                    const obj = state.objects[objId];
                    if (!obj) return;
                    addToMapArray(rulesMods, modification.kind, {
                        key: rulesModRefKey(objId, abilityInfo.ref, i),
                        source: objId,
                        sourceName: getCardName(state, objId),
                        controller: obj.controller,
                        affects: abilityInfo.ability.effect.affects,
                        modification: modification,
                        modIndex: i,
                        timestamp: obj.timestamp,
                    });
                }
            }
        });
    });
    return rulesMods;
}

function deriveRestrictionFromKeyword(state: GameState, rulesMods: RulesModInfo, objId: ObjectId, ability: AbilityOfKind<"keyword">, ref: AbilityRef): void {
    const obj = state.objects[objId];
    if (!obj) return;
    if (ability.keyword === "defender") {
        addToMapArray(rulesMods, "cantAttack", {
            key: rulesModRefKey(objId, ref, 0),
            source: objId,
            controller: obj.controller,
            sourceName: getCardName(state, objId),
            affects: { kind: "self" },
            modification: { kind: "cantAttack" },
            modIndex: 0,
            fromKeyword: "defender",
            timestamp: obj.timestamp,
        });
    } else if (ability.keyword === "flying") {
        addToMapArray(rulesMods, "cantBeBlocked", {
            key: rulesModRefKey(objId, ref, 0),
            source: objId,
            controller: obj.controller,
            sourceName: getCardName(state, objId),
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
            timestamp: obj.timestamp,
        });
    } else if (ability.keyword === "hexproof") {
        addToMapArray(rulesMods, "cantBeTargeted", {
            key: rulesModRefKey(objId, ref, 0),
            source: objId,
            sourceName: getCardName(state, objId),
            controller: obj.controller,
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
            timestamp: obj.timestamp,
        });
    } else if (ability.keyword === "indestructible") {
        addToMapArray(rulesMods, "replace", {
            key: rulesModRefKey(objId, ref, 0),
            source: objId,
            sourceName: getCardName(state, objId),
            controller: obj.controller,
            affects: { kind: "self" },
            modification: {
                kind: "replace",
                when: { kind: "zoneChange", cause: ["destroy"] },
                action: { kind: "skip" },
                description: "Indestructible",
            },
            modIndex: 0,
            fromKeyword: "indestructible",
            timestamp: obj.timestamp,
        });
    }
}

export function rulesModAffectsObject(state: GameState, objId: ObjectId, modification: RulesModData, enteringSnapshot?: ObjectSnapshot | undefined): boolean {
    switch (modification.affects.kind) {
        case "self":
            return modification.source === objId;
        case "objects":
            return modification.affects.ids.includes(objId);
        case "matchingObjects": {
            const obj = state.objects[objId];
            if (!obj) return false;
            const zone = enteringSnapshot?.zone ?? obj.zone;
            if (modification.affects.zones && !modification.affects.zones.includes(zone)) return false;
            const snapshot = enteringSnapshot ?? snapshotObject(state, objId);
            if (!snapshot) return false;
            return isTrue(evalObjectPredicate({ source: modification.source, controller: modification.controller, bindings: {} }, snapshot, modification.affects.filter));
        }
        case "matchingPlayers":
            return false;
        default:
            return assertNever(modification.affects);
    }
}

export function rulesModAffectsPlayer(state: GameState, player: PlayerId, modification: RulesModData): boolean {
    if (modification.affects.kind !== "matchingPlayers") return false;
    return isTrue(evalPlayerPredicate(state, { source: modification.source, controller: modification.controller, bindings: {} }, player, modification.affects.filter));
}
