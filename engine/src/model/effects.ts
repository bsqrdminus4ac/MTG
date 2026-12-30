import { capitalize, type OfKind } from "../core/util";
import type { Ability, DelayedTriggerTemplate, ReflexiveTriggerTemplate } from "./abilities";
import type { Binding, Bindings } from "./bindings";
import type { ObjectSnapshot } from "./characteristics";
import type { AppliedEffect, Duration, ResolvedAppliedEffect } from "./continuous";
import type { ProposedEvent } from "./events";
import type { RulesModKey } from "./ids";
import type { ManaType } from "./mana";
import type { Comparison, EventPredicate, ObjectPredicate, PlayerPredicate, Predicate, StackPredicate } from "./predicates";
import type { EnterWithAction } from "./replacement";
import type { EvalScope, Target } from "./state";
import { DAMAGEABLE_TYPES, type PermanentType, type Zone } from "./vocabulary";

export type BindingRef = { kind: "bound"; name: string };

export type PlayerRef = "controller" | "owner" | "eachOpponent" | "eachPlayer";

export type TargetFilter =
    | { kind: "player"; filter: PlayerPredicate }
    | { kind: "object"; filter: ObjectPredicate }
    | { kind: "stackEntry"; filter: StackPredicate }
    | { kind: "anyOf"; of: TargetFilter[] };

export type TargetSpec = { filter: TargetFilter; minCount: number; maxCount: number; targetName?: string };

export const permanentOfType = (allowedTypes: PermanentType[] | "any"): TargetFilter => {
    const inBattlefield: ObjectPredicate = { kind: "inZone", zone: "battlefield" };
    if (allowedTypes === "any") return { kind: "object", filter: inBattlefield };

    return {
        kind: "object",
        filter: {
            kind: "all",
            of: [inBattlefield, { kind: "any", of: allowedTypes.map((type): ObjectPredicate => ({ kind: "hasType", type })) }],
        },
    };
};

export const anyTarget = (): TargetFilter => {
    return {
        kind: "anyOf",
        of: [{ kind: "player", filter: { kind: "anyPlayer" } }, permanentOfType(DAMAGEABLE_TYPES)],
    };
};

export type EffectTarget =
    | Readonly<{ kind: "target"; spec: number }> // index into the chosen targets
    | Readonly<{ kind: "allTargets" }>
    | Readonly<{ kind: "self" }>
    | Readonly<{ kind: "player"; who: PlayerRef }>
    | Readonly<{ kind: "bound"; name: string }>;

type EffectChoice = Readonly<{ kind: "hand"; of: EffectTarget }> | Readonly<{ kind: "manaType"; allowed: ManaType[] }> | Readonly<{ kind: "permanents"; filter?: ObjectPredicate }>;

type ControlFlowEffect =
    | Readonly<{ kind: "choose"; chooser: EffectTarget; from: EffectChoice; min: Amount; max: Amount; bindAs: string; prompt: string }>
    | Readonly<{ kind: "if"; condition: Condition; then: readonly Effect[]; else?: readonly Effect[] }>
    | Readonly<{ kind: "forEach"; over: EffectTarget; as: string; body: readonly Effect[] }>
    | Readonly<{ kind: "askYesNo"; who: EffectTarget; prompt: string; bindAs: string }>;

export type MoveEffect =
    | Readonly<{ kind: "destroy"; target: EffectTarget; bindAs?: string }>
    | Readonly<{ kind: "sacrifice"; target: EffectTarget; bindAs?: string }>
    | Readonly<{ kind: "exile"; target: EffectTarget; bindAs?: string }>
    | Readonly<{ kind: "moveToBattlefield"; target: EffectTarget; bindAs?: string }>
    | Readonly<{ kind: "moveToHand"; target: EffectTarget; bindAs?: string }>
    | Readonly<{ kind: "discard"; cards: BindingRef; bindAs?: string }>;

export type PrimitiveEffect =
    | MoveEffect
    | Readonly<{ kind: "draw"; who: EffectTarget; count: Amount }>
    | Readonly<{ kind: "damage"; to: EffectTarget; amount: Amount }>
    | Readonly<{ kind: "gainLife"; who: EffectTarget; amount: Amount }>
    | Readonly<{ kind: "loseLife"; who: EffectTarget; amount: Amount }>
    | Readonly<{ kind: "payLife"; amount: Amount }>
    | Readonly<{ kind: "addMana"; mana: { kind: "mana"; type: ManaType } | BindingRef; amount: Amount }> // Eventually this should support adding multiple types in different amounts in a single event
    | Readonly<{ kind: "applyContinuousEffect"; template: AppliedEffect }>
    | Readonly<{
          kind: "createDelayedTrigger";
          template: DelayedTriggerTemplate; // trigger, targets, effects, text
          capture?: Record<string, EffectTarget>; // resolved now, stored as bindings
          uses?: number | "unlimited"; // default 1 (CR 603.7b)
          until?: Extract<Duration, "untilEndOfTurn">;
      }>
    | Readonly<{
          kind: "createReflexiveTrigger";
          template: ReflexiveTriggerTemplate; // targets, effects, text
          capture?: Record<string, EffectTarget>; // resolved now, stored as bindings
      }>;

export type PrimitiveEffectOperation =
    | Readonly<{ kind: "addMana"; mana: { type: ManaType; amount: number }[] }>
    | Readonly<{ kind: "applyContinuousEffect"; template: ResolvedAppliedEffect }>
    | Readonly<{
          kind: "createDelayedTrigger";
          template: DelayedTriggerTemplate;
          bindings: Bindings;
          usesLeft: number | null;
          until?: Extract<Duration, "untilEndOfTurn">;
      }>
    | Readonly<{
          kind: "createReflexiveTrigger";
          template: ReflexiveTriggerTemplate;
          bindings: Bindings;
      }>;

export type PrimitiveEffectProposal = { kind: "inline"; operation: PrimitiveEffectOperation } | { kind: "proposed"; event: ProposedEvent };

export const moveEffectDestinations = {
    destroy: "graveyard",
    sacrifice: "graveyard",
    exile: "exile",
    moveToBattlefield: "battlefield",
    moveToHand: "hand",
    discard: "graveyard",
} satisfies Record<MoveEffect["kind"], Zone>;

export const primitiveEffectKinds = {
    ...{
        draw: true, // Draw is not a normal move effect since each draw instance is considered separately
        damage: true,
        gainLife: true,
        loseLife: true,
        payLife: true,

        addMana: true,
        applyContinuousEffect: true,
        createDelayedTrigger: true,
        createReflexiveTrigger: true,
    },
    ...moveEffectDestinations,
} satisfies Record<PrimitiveEffect["kind"], unknown>;

export type EnterWithEffect = Readonly<{ kind: "enterWith"; changes: EnterWithAction }>;

export type AsEntersEffect =
    | Extract<Effect, { kind: "choose" | "askYesNo" }>
    | EnterWithEffect
    | Readonly<{ kind: "if"; condition: Condition; then: readonly AsEntersEffect[]; else?: readonly AsEntersEffect[] }>
    | OfKind<PrimitiveEffect, "payLife">;

// Internal, not for card authors
type InternalEffect = Readonly<{ kind: "setBinding"; bindAs: string; value: Binding }>;

export type Effect = ControlFlowEffect | PrimitiveEffect | InternalEffect | EnterWithEffect;

export const isMoveEffect = (effect: Effect): effect is MoveEffect => Object.hasOwn(moveEffectDestinations, effect.kind);
export const isPrimitiveEffect = (effect: Effect): effect is PrimitiveEffect => Object.hasOwn(primitiveEffectKinds, effect.kind);

export function abilityText(ability: Ability, sourceName: string): string {
    if (ability.kind === "keyword") {
        return capitalize(ability.keyword, true);
    }
    return ability.text.replaceAll("<this>", sourceName);
}

export const mayDo = (who: EffectTarget, prompt: string, bindAs: string, then: readonly Effect[]): Effect[] => {
    return [
        { kind: "askYesNo", prompt, who, bindAs },
        { kind: "if", condition: { kind: "flag", name: bindAs }, then },
    ];
};

export const YOU: EffectTarget = { kind: "player", who: "controller" };

type ConditionLeaf =
    | { kind: "flag"; name: string }
    | { kind: "compare"; left: Amount; op: Comparison; right: Amount }
    | { kind: "canPayLife"; amount: Amount }
    | { kind: "numMatchingEventsThisTurn"; op: Comparison; num: Amount; matching: EventPredicate };

export type Condition = Predicate<ConditionLeaf>;

export type Amount = number | BindingRef;

/** Everything an effect can see while its ability resolves. */
export interface EffectContext extends EvalScope {
    readonly targets: readonly (readonly Target[])[];
    readonly legalTargets: readonly (readonly boolean[])[]; // per target index, computed once when resolution starts
    readonly sourceSnapshot: ObjectSnapshot;
    readonly sourceDescription: string; // for logging purposes, e.g. "the activated ability of [card name]"
    readonly appliedReplacements?: readonly RulesModKey[]; // CR 614.5: inherited by events this effect proposes
    readonly resumeAs: "stack" | "mana" | "replacement"; // whether the effect is resolving as part of a stack entry or a mana ability
}
