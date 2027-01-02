import type { Ability } from "./abilities";
import type { ObjectSnapshot } from "./characteristics";
import type { NonManaCost } from "./costs";
import type { EffectTarget } from "./effects";
import type { Amount } from "./evaluation/amounts";
import type { ObjectPredicate, PlayerPredicate } from "./evaluation/predicates";
import type { EffectId, ObjectId, PlayerId, RulesModKey, Timestamp } from "./ids";
import type { Color, ManaCost } from "./mana";
import type { ReplacementModification } from "./replacement";
import type { CardType, Keyword, Zone } from "./vocabulary";

export type Layer =
    | "copy" // Layer 1: Copy effect and face down cards
    | "control" // Layer 2: Control-changing effects
    | "text" // Layer 3: Text-changing effects
    | "type" // Layer 4: Type, supertype, and subtype changes
    | "color" // Layer 5: Color changes
    | "ability" // Layer 6: Ability granting and removal
    | "characteristicDefining" // Layer 7a: */* abilities and others defined by the card
    | "setPT" // Layer 7b: Effects that set power/toughness to a specific value
    | "modifyPT" // Layer 7c: Effects that modify power/toughness, including +1/+1 counters
    | "switchPT"; // Layer 7d: Effects that swap power/toughness

/** Application order. Within a layer, effects apply in timestamp order. */
export const LAYER_ORDER: readonly Layer[] = ["copy", "control", "text", "type", "color", "ability", "characteristicDefining", "setPT", "modifyPT", "switchPT"];

export type CharacteristicModification<A> =
    // Layer 1

    // Layer 2

    // Layer 3

    // Layer 4
    | Readonly<{ kind: "setTypes"; types: readonly CardType[] }>
    | Readonly<{ kind: "addTypes"; types: readonly CardType[] }>
    | Readonly<{ kind: "addSubtypes"; types: string[] }>
    // Layer 5
    | Readonly<{ kind: "setColors"; colors: readonly Color[] }>
    | Readonly<{ kind: "addColors"; colors: readonly Color[] }>
    // Layer 6
    | Readonly<{ kind: "addAbilities"; abilities: readonly Ability[] }>
    | Readonly<{ kind: "addKeywords"; keywords: readonly Keyword[] }>
    | Readonly<{ kind: "removeKeywords"; keywords: readonly Keyword[] }>
    // Layer 7a
    | Readonly<{ kind: "definePT"; power?: A; toughness?: A }>
    // Layer 7b
    | Readonly<{ kind: "setPT"; power?: A; toughness?: A }>
    // Layer 7c
    | Readonly<{ kind: "modifyPT"; power?: A; toughness?: A }>
    // Layer 7d
    | Readonly<{ kind: "switchPT" }>;

export const LAYER_OF: Record<CharacteristicModification<number>["kind"], Layer> = {
    setTypes: "type",
    addTypes: "type",
    addSubtypes: "type",
    setColors: "color",
    addColors: "color",
    addAbilities: "ability",
    addKeywords: "ability",
    removeKeywords: "ability",
    definePT: "characteristicDefining",
    setPT: "setPT",
    modifyPT: "modifyPT",
    switchPT: "switchPT",
};

export type ObjectRulesModification =
    | Readonly<{ kind: "cantAttack"; who?: { kind: "object"; filter: ObjectPredicate } | { kind: "player"; filter: PlayerPredicate } }>
    | Readonly<{ kind: "cantBlock"; who?: ObjectPredicate }>
    | Readonly<{ kind: "cantBeBlocked"; by?: ObjectPredicate }>
    | Readonly<{ kind: "cantBeTargeted"; by?: ObjectPredicate }>;

export type PlayerRulesModification =
    | Readonly<{ kind: "cantActivateAbilities"; what?: ObjectPredicate; includeManaAbilities?: boolean }>
    | Readonly<{ kind: "cantCast"; what?: ObjectPredicate }>
    | Readonly<{ kind: "cantPlayLands" }>
    | Readonly<{
          kind: "modifyCost";
          costOf: "spell" | "activated";
          what?: ObjectPredicate;
          increase?: ManaCost;
          reduce?: ManaCost;
          /** The number of times to apply the modification, such as "costs one less for each creature you control" */
          times?: Amount;
          /** Prevents the total mana in a cost from being below a given number */
          manaCostFloor?: number;
          includeManaAbilities?: boolean;
          addComponents?: NonManaCost[];
      }>;

export type RulesModification = ObjectRulesModification | PlayerRulesModification | ReplacementModification;

// A modification template that can be appliued to objects or players. When applied, it is resolved into a LockedModification with all Amounts evaluated to numbers.
export type Modification = CharacteristicModification<Amount> | RulesModification;

// A modification that has been resolved to a specific number and can be applied to objects or players.
export type LockedModification = CharacteristicModification<number> | RulesModification;

export const isCharacteristicMod = <A>(modification: CharacteristicModification<A> | RulesModification): modification is CharacteristicModification<A> => Object.hasOwn(LAYER_OF, modification.kind);
export const isRulesModification = (modification: Modification | LockedModification): modification is RulesModification => !Object.hasOwn(LAYER_OF, modification.kind);

export type Duration = "untilEndOfTurn" | "whileSourceOnBattlefield" | "permanent";

export type ObjectMatch = Readonly<{ kind: "matchingObjects"; filter: ObjectPredicate; zones?: readonly Zone[] }>;
export type PlayerMatch = Readonly<{ kind: "matchingPlayers"; filter: PlayerPredicate }>;

/**  A static effect tied to the static ability of an object */
export interface StaticEffect {
    readonly affects: Readonly<{ kind: "self" }> | ObjectMatch | PlayerMatch;
    readonly modifications: Modification[];
}
/** The template an applyContinuousEffect effect carries. It is definition data only and never lives in state or on an object as a rule. Resolution turns it into a live ContinuousEffect in state.continuousEffects */
export interface AppliedEffect {
    readonly affects: { kind: "target"; target: EffectTarget } | ObjectMatch | PlayerMatch;
    readonly modifications: Modification[];
    readonly duration: Duration;
}

export type ResolvedAppliedEffect = Omit<AppliedEffect, "affects" | "modifications"> & {
    affects: { kind: "objects"; ids: ObjectId[] } | ObjectMatch | PlayerMatch;
    modifications: LockedModification[];
};

/** A live effect in the game, tied to its source and a timestamp. */
export interface ContinuousEffect {
    readonly id: EffectId;
    readonly controller: PlayerId;
    readonly timestamp: Timestamp;
    readonly affects: Readonly<{ kind: "objects"; ids: ObjectId[] }> | ObjectMatch | PlayerMatch;
    readonly modifications: LockedModification[];
    readonly duration: Duration;
    readonly sourceSnapshot: ObjectSnapshot;
}

export type RulesModData = Readonly<{
    key: RulesModKey;
    sourceSnapshot: ObjectSnapshot;
    controller: PlayerId;
    affects: Readonly<{ kind: "objects"; ids: ObjectId[] }> | Readonly<{ kind: "self" }> | ObjectMatch | PlayerMatch;
    modification: RulesModification;
    modIndex: number;
    timestamp: Timestamp;
    fromKeyword?: Keyword;
}>;

export type ReplacementData = Omit<RulesModData, "modification"> & {
    readonly modification: ReplacementModification;
};