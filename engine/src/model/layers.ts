import { goodResult, isTrue, type Result } from "../core/result";
import { addToMapArray, assertNever, omitUndefined } from "../core/util";
import type { Ability, AbilityRef, GrantOrigin } from "./abilities";
import type { Characteristics } from "./characteristics";
import { type ObjectSnapshot } from "./characteristics";
import { isCharacteristicMod, LAYER_OF, LAYER_ORDER, type CharacteristicModification, type Duration, type Layer, type Modification, type ObjectMatch, type PlayerMatch } from "./continuous";
import { evalAmount, type Amount, type AmountScope } from "./evaluation/amounts";
import { evalObjectPredicate } from "./evaluation/evalPredicates";
import type { EffectId, EffectKey, ObjectId, PlayerId, Timestamp } from "./ids";
import { getAllObjectsInZone, type EvalScope, type GameState } from "./state";
import type { Keyword, Zone } from "./vocabulary";

export const storedKey = (id: EffectId) => `s:${id}` as EffectKey;
const staticKey = (source: ObjectId, printedIndex: number) => `d:${source}:${printedIndex}` as EffectKey;
export const refKey = (source: ObjectId, ref: AbilityRef): EffectKey =>
    ref.kind === "printed"
        ? staticKey(source, ref.index)
        : (`g:${source}:${ref.index}:${ref.from.kind === "effect" ? storedKey(ref.from.id) : refKey(ref.from.source, ref.from.ability)}` as EffectKey);

export type ModificationInfo = {
    key: EffectKey;
    layer: Layer;
    source: ObjectId;
    sourceName: string;
    controller: PlayerId;
    timestamp: Timestamp;
    modification: CharacteristicModification<Amount>;
    affects: Readonly<{ kind: "objects"; ids: ObjectId[] }> | Readonly<{ kind: "self" }> | ObjectMatch | PlayerMatch;
    grantOrigin: GrantOrigin;
    grantOffset: number;
    duration?: Duration;
};

type ActiveModificationInfo = Omit<ModificationInfo, "affects" | "modification"> & { affected: ReadonlySet<ObjectId> };

type CacheData = [Characteristics, { ref: AbilityRef; ability: Ability }[]];
type CacheInfo = Map<ObjectId, CacheData>;
type AppliedEffectDetails = Map<ObjectId, ModificationInfo[]>;

export function memoByState<T>(compute: (state: GameState) => T): (state: GameState) => T {
    type Node = WeakMap<object, unknown>;
    const root: Node = new WeakMap();
    return (state) => {
        let node = root;
        for (const key of [state.objects, state.continuousEffects, state.players]) {
            let next = node.get(key) as Node | undefined;
            if (!next) node.set(key, (next = new WeakMap()));
            node = next;
        }
        let result = node.get(state.turnHistory) as T | undefined;
        if (result === undefined) node.set(state.turnHistory, (result = compute(state)));
        return result;
    };
}

const charsAndAbilitiesCache = memoByState((state) => computeCharacteristics(state)[0]);
const appliedEffectsCache = memoByState((state) => computeCharacteristics(state, true)[1]);

export function getCachedCharacteristics(state: GameState): CacheInfo {
    return charsAndAbilitiesCache(state);
}

export function getCurrentlyAppliedEffects(state: GameState): AppliedEffectDetails {
    return appliedEffectsCache(state);
}

export function snapshotFromCache(state: GameState, cache: CacheInfo, objId: ObjectId): ObjectSnapshot | undefined {
    const chars = cache.get(objId)?.[0];
    const obj = state.objects[objId];
    if (!obj || !chars) return undefined;
    const snapshot: ObjectSnapshot = {
        ...obj,
        chars,
        abilityKeys: cache.get(objId)![1].map(({ ref }) => refKey(objId, ref)),
    };
    return snapshot;
}

export function getMatchingObjects(state: GameState, cache: CacheInfo, scope: EvalScope, match: ObjectMatch): ReadonlySet<ObjectId> {
    const zonesToCheck = match.zones ?? ["battlefield"];
    const filter = match.filter;
    return new Set(
        zonesToCheck.flatMap((zone) =>
            getAllObjectsInZone(state, zone).filter((objId) => {
                const snapshot = snapshotFromCache(state, cache, objId);
                if (!snapshot) return false;
                return isTrue(evalObjectPredicate(state, scope, snapshot, filter));
            }),
        ),
    );
}

export function lockModification(state: GameState, scope: AmountScope, mod: CharacteristicModification<Amount>): Result<CharacteristicModification<number>> {
    if (mod.kind === "setPT" || mod.kind === "modifyPT" || mod.kind === "definePT") {
        const power = mod.power !== undefined ? evalAmount(state, scope, mod.power) : undefined;
        if (power && !power.ok) return power;
        const toughness = mod.toughness !== undefined ? evalAmount(state, scope, mod.toughness) : undefined;
        if (toughness && !toughness.ok) return toughness;
        return goodResult({ kind: mod.kind, ...omitUndefined({ power: power?.value, toughness: toughness?.value }) });
    } else {
        return goodResult(mod);
    }
}

function computeCharacteristics(state: GameState, includeEffectDetails?: boolean): [CacheInfo, AppliedEffectDetails] {
    const chars: CacheInfo = new Map(
        Object.values(state.objects).map((obj) => {
            const printedDef = state.definitions[obj.definitionId];
            const { id: _definitionId, ...characteristics } = printedDef!; // Currently includes isToken too, should change this at some point
            const printedAbilities: { ref: AbilityRef; ability: Ability }[] = printedDef!.abilities.map((a, i) => ({ ref: { kind: "printed", index: i }, ability: a }));
            return [obj.id, [characteristics, printedAbilities]];
        }),
    );

    const details: AppliedEffectDetails = new Map();

    const startedEffects: Map<EffectKey, ActiveModificationInfo> = new Map();

    for (const layer of LAYER_ORDER) {
        const layerEffects = getEffectsForLayer(state, chars, layer);
        for (const effect of layerEffects) {
            let affectedObjects: ReadonlySet<ObjectId>;
            if (startedEffects.has(effect.key)) {
                affectedObjects = startedEffects.get(effect.key)!.affected;
            } else {
                affectedObjects = getAffectedObjects(state, chars, effect);
                startedEffects.set(effect.key, { ...effect, affected: affectedObjects });
            }
            const scope: AmountScope = { source: effect.source, controller: effect.controller, bindings: {}, read: (objId) => snapshotFromCache(state, chars, objId) };
            const resolved = [...affectedObjects].map((id) => [id, lockModification(state, { ...scope, affected: id }, effect.modification)] as const);
            for (const [objId, modification] of resolved) {
                if (!modification.ok) continue; // Means a bad card definition
                const oldChars = chars.get(objId);
                if (!oldChars) continue;
                let newChars = applyModification(oldChars, modification.value, effect);
                chars.set(objId, newChars);
                if (includeEffectDetails) {
                    addToMapArray(details, objId, effect);
                }
            }
        }
        if (layer === "modifyPT") {
            applyPlusMinusCounters(state, chars);
        }
    }

    return [chars, details];
}

function getEffectsForLayer(state: GameState, cache: CacheInfo, layer: Layer): ModificationInfo[] {
    const continuousEffects: ModificationInfo[] = state.continuousEffects.flatMap((effect) => {
        const offsets = grantOffsets(effect.modifications);
        return effect.modifications.flatMap((modification, i) => {
            if (!isCharacteristicMod(modification)) return [];
            if (LAYER_OF[modification.kind] !== layer) return [];
            return {
                key: storedKey(effect.id),
                layer,
                source: effect.sourceSnapshot.id,
                sourceName: effect.sourceSnapshot.chars.name,
                controller: effect.controller,
                timestamp: effect.timestamp,
                affects: effect.affects,
                modification,
                grantOrigin: { kind: "effect", id: effect.id },
                grantOffset: offsets[i]!,
                duration: effect.duration,
            };
        });
    });

    const objEffects: ModificationInfo[] = [];
    const zonesToCheck: Zone[] = layer === "characteristicDefining" ? ["library", "hand", "battlefield", "graveyard", "stack", "exile"] : ["battlefield"];
    for (const zone of zonesToCheck) {
        for (const objId of getAllObjectsInZone(state, zone)) {
            const [chars, abilities] = cache.get(objId) ?? [undefined, []];
            if (!chars) continue;
            for (const abilityInfo of abilities) {
                if (abilityInfo.ability.kind !== "static") continue;
                if (!(abilityInfo.ability.activeZones === "all" || abilityInfo.ability.activeZones.includes(zone))) continue;
                const offsets = grantOffsets(abilityInfo.ability.effect.modifications);
                for (const [i, modification] of abilityInfo.ability.effect.modifications.entries()) {
                    if (!isCharacteristicMod(modification)) continue;
                    const obj = state.objects[objId];
                    if (!obj) continue;
                    if (LAYER_OF[modification.kind] === layer) {
                        const key = refKey(objId, abilityInfo.ref);
                        objEffects.push({
                            key,
                            layer,
                            source: objId,
                            sourceName: chars.name,
                            controller: obj.controller,
                            timestamp: obj.timestamp,
                            affects: abilityInfo.ability.effect.affects,
                            modification,
                            grantOrigin: { kind: "static", source: objId, ability: abilityInfo.ref },
                            grantOffset: offsets[i]!,
                        });
                    }
                }
            }
        }
    }
    return orderEffects([...continuousEffects, ...objEffects]);
}

function orderEffects(effects: ModificationInfo[]): ModificationInfo[] {
    // Making a separate function for when dependency sorting gets implemented
    return effects.sort((a, b) => a.timestamp - b.timestamp);
}

const grantCount = (m: Modification): number => (m.kind === "addKeywords" ? m.keywords.length : m.kind === "addAbilities" ? m.abilities.length : 0);

function grantOffsets(mods: readonly Modification[]): number[] {
    let running = 0;
    return mods.map((m) => {
        const offset = running;
        running += grantCount(m);
        return offset;
    });
}

function getAffectedObjects(state: GameState, cache: CacheInfo, effect: ModificationInfo): ReadonlySet<ObjectId> {
    switch (effect.affects.kind) {
        case "self":
            return new Set([effect.source]);
        case "objects":
            return new Set(effect.affects.ids);
        case "matchingObjects":
            return getMatchingObjects(
                state,
                cache,
                {
                    controller: effect.controller,
                    source: effect.source,
                    bindings: {},
                    read: (objId) => snapshotFromCache(state, cache, objId),
                },
                effect.affects,
            );
        case "matchingPlayers":
            return new Set();
        default:
            return assertNever(effect.affects);
    }
}

function applyPlusMinusCounters(state: GameState, cache: CacheInfo): void {
    for (const objId of state.battlefield) {
        const [chars, abilities] = cache.get(objId) ?? [undefined, []];
        const obj = state.objects[objId];
        if (!obj || !chars) continue;
        if (chars.types.includes("Creature")) {
            const plus = obj.counters["+1/+1"] ?? 0;
            const minus = obj.counters["-1/-1"] ?? 0;
            if (plus > 0 || minus > 0) {
                cache.set(objId, [{ ...chars, power: (chars.power ?? 0) + plus - minus, toughness: (chars.toughness ?? 0) + plus - minus }, abilities]);
            }
        } else {
            cache.set(objId, [{ ...chars, power: null, toughness: null }, abilities]);
        }
    }
}

function applyModification(cache: CacheData, m: CharacteristicModification<number>, modInfo: ModificationInfo): CacheData {
    const [c, a] = cache;
    switch (m.kind) {
        case "modifyPT":
            return [c.power === null || c.toughness === null ? c : { ...c, power: c.power + (m.power ?? 0), toughness: c.toughness + (m.toughness ?? 0) }, a];
        case "definePT":
        case "setPT":
            return [{ ...c, power: m.power ?? c.power, toughness: m.toughness ?? c.toughness }, a];
        case "addKeywords": {
            return m.keywords.reduce((currentCache, keyword, j) => grantAbility(currentCache, modInfo, { kind: "keyword", keyword }, j), cache);
        }
        case "addAbilities": {
            return m.abilities.reduce((currentCache, a, j) => grantAbility(currentCache, modInfo, a, j), cache);
        }
        case "addTypes":
            return [{ ...c, types: [...new Set([...c.types, ...m.types])] }, a];
        case "setColors":
            return [{ ...c, colors: m.colors }, a];
        case "addColors":
            return [{ ...c, colors: [...new Set([...c.colors, ...m.colors])] }, a];
        case "addSubtypes":
            return [{ ...c, subtypes: [...new Set([...c.subtypes, ...m.types])] }, a];
        case "removeKeywords":
            return removeKeywords(cache, m.keywords);
        case "setTypes":
            return [{ ...c, types: m.types }, a];
        case "switchPT":
            return [{ ...c, power: c.toughness, toughness: c.power }, a];
        default:
            return assertNever(m);
    }
}

function grantAbility(cache: CacheData, mod: ModificationInfo, ability: Ability, grantIndex: number): CacheData {
    const [c, a] = cache;
    const newChars: Characteristics = { ...c, abilities: [...c.abilities, ability] };
    const newAbilityRef: AbilityRef = { kind: "granted", from: mod.grantOrigin, index: mod.grantOffset + grantIndex };
    const newAbilities = [...a, { ref: newAbilityRef, ability }];
    return [newChars, newAbilities];
}

function removeKeywords(cache: CacheData, keywords: readonly Keyword[]): CacheData {
    const [c, a] = cache;
    const shouldRemove = c.abilities.map((ability) => ability.kind === "keyword" && keywords.includes(ability.keyword));
    const newChars = { ...c, abilities: c.abilities.filter((_, i) => !shouldRemove[i]) };
    const newAbilities = a.filter((_, i) => !shouldRemove[i]);
    return [newChars, newAbilities];
}
