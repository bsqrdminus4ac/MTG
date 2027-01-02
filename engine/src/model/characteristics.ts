import { omitUndefined } from "../core/util";
import type { Ability, AbilityRef } from "./abilities";
import type { Cost } from "./costs";
import type { CardDefId, EffectKey, ObjectId, PlayerId, Timestamp } from "./ids";
import { getCachedCharacteristics, getCurrentlyAppliedEffects, refKey, type ModificationInfo } from "./layers";
import type { Color } from "./mana";
import type { GameState } from "./state";
import type { CardType, Keyword, Supertype, Zone } from "./vocabulary";

const NO_ABILITIES: readonly { ref: AbilityRef; ability: Ability }[] = [];

export const isPermanentType = (t: CardType): boolean => t !== "Instant" && t !== "Sorcery";

export type NumericCharacteristic = "manaValue" | "power" | "toughness";

export interface Characteristics {
    readonly name: string;
    readonly cost: Cost | null;
    readonly colors: readonly Color[];
    readonly supertypes: readonly Supertype[];
    readonly types: readonly CardType[];
    readonly subtypes: readonly string[];
    readonly power: number | null;
    readonly toughness: number | null;
    readonly abilities: readonly Ability[];
}
/** Static card data. Many game objects can share one definition. */

export interface CardDefinition extends Characteristics {
    readonly id: CardDefId;
    readonly isToken?: boolean;
}

export interface ObjectSnapshot {
    readonly id: ObjectId; // the id at the time (may no longer exist)
    readonly definitionId: CardDefId;
    readonly chars: Characteristics; // layered characteristics at that moment (name, colors, power, keywords)
    readonly abilityKeys: readonly EffectKey[]; // Ability IDs in order matching chars.abilities
    readonly controller: PlayerId;
    readonly owner: PlayerId;
    readonly zone: Zone;
    readonly tapped: boolean;
    readonly damage: number;
    readonly counters: Readonly<Record<string, number>>;
    readonly timestamp: Timestamp;
    readonly tookDeathtouchDamageThisTurn?: boolean;
}

export type SnapshotReader = (id: ObjectId) => ObjectSnapshot | undefined;

/**
 * The object's current characteristics: its card's printed values with every applicable
 * continuous effect applied in layer order, then timestamp order.
 *
 * Simplifications to revisit: no dependency ordering inside a layer (CR 613.8)
 */
export function getCharacteristics(state: GameState, id: ObjectId): Characteristics | null {
    return getCachedCharacteristics(state).get(id)?.[0] ?? null;
}

export function getAllAbilities(state: GameState, id: ObjectId): readonly { ref: AbilityRef; ability: Ability }[] {
    return getCachedCharacteristics(state).get(id)?.[1] ?? NO_ABILITIES;
}

export function getAppliedEffects(state: GameState, id: ObjectId): readonly ModificationInfo[] | undefined {
    return getCurrentlyAppliedEffects(state).get(id);
}

export function getAbilityByRef(state: GameState, source: ObjectId, ref: AbilityRef): Ability | undefined {
    const key = refKey(source, ref);
    return getAllAbilities(state, source).find((a) => refKey(source, a.ref) === key)?.ability;
}

export function getCardName(state: GameState, id: ObjectId, withId?: boolean): string {
    const chars = getCharacteristics(state, id);
    if (!chars) return `#${id}`;
    return chars.name + (withId ? ` (#${id})` : "");
}

export function hasKeyword(state: GameState, obj: ObjectId, keyword: Keyword, chars?: Characteristics | null): boolean {
    chars = chars ?? getCharacteristics(state, obj);
    if (!chars) return false;
    return chars.abilities.some((a) => a.kind === "keyword" && a.keyword === keyword);
}

export function hasCardType(state: GameState, obj: ObjectId, type: CardType): boolean {
    const chars = getCharacteristics(state, obj);
    if (!chars) return false;
    return chars.types.includes(type);
}

export function hasPermanentType(state: GameState, obj: ObjectId): boolean {
    const chars = getCharacteristics(state, obj);
    if (!chars) return false;
    return chars.types.some(isPermanentType);
}

export function snapshotObject(state: GameState, id: ObjectId): ObjectSnapshot | undefined {
    const obj = state.objects[id];
    const chars = getCharacteristics(state, id);
    if (!obj || !chars) return undefined;
    const snap: ObjectSnapshot = {
        id,
        definitionId: obj.definitionId,
        chars,
        abilityKeys: getAllAbilities(state, id).map(({ ref }) => refKey(id, ref)),
        controller: obj.controller,
        owner: obj.owner,
        zone: obj.zone,
        tapped: obj.tapped,
        damage: obj.damage,
        counters: obj.counters,
        timestamp: obj.timestamp,
    };
    return { ...snap, ...omitUndefined({ tookDeathtouchDamageThisTurn: obj.tookDeathtouchDamageThisTurn }) };
}

export function snapshotOrLastKnown(state: GameState, id: ObjectId): ObjectSnapshot | undefined {
    return snapshotObject(state, id) ?? state.turnHistory.lastKnown?.[id];
}

export function getBaseCardDefinition(state: GameState, id: ObjectId): CardDefinition | undefined {
    const defId = state.objects[id]?.definitionId;
    return defId ? state.definitions[defId] : undefined;
}