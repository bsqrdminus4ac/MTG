import type { OfKind } from "../core/util";
import type { Bindings } from "./bindings";
import type { Duration, StaticEffect } from "./continuous";
import type { Cost } from "./costs";
import type { Condition, Effect, TargetSpec } from "./effects";
import type { DelayedTriggerId, EffectId, ObjectId, PlayerId } from "./ids";
import type { EventLeaves, Predicate, TriggerEvent } from "./predicates";
import type { ObjectSnapshot } from "./state";
import type { Keyword, Zone } from "./vocabulary";

export type Ability =
    | Readonly<{ kind: "keyword"; keyword: Keyword }>
    /** The text of an instant or sorcery. */
    | Readonly<{ kind: "spell"; targets?: TargetSpec[]; effects: readonly Effect[]; text: string }>
    | Readonly<{
          kind: "activated";
          cost: Cost;
          isManaAbility?: boolean; // mana abilities don't use the stack (CR 605)
          targets?: TargetSpec[];
          effects: readonly Effect[];
          activateableZones: readonly Zone[];
          timingRestriction: "sorcerySpeed" | "instantSpeed";
          text: string;
      }>
    | Readonly<{
          kind: "triggered";
          trigger: EventTrigger;
          targets?: TargetSpec[];
          effects: readonly Effect[];
          triggerableZones: readonly Zone[];
          isManaAbility?: boolean; // If a triggered ability caused by a mana ability has no target and itself adds mana, it is also a mana ability
          text: string;
      }>
    | Readonly<{ kind: "static"; effect: StaticEffect; activeZones: readonly Zone[] | "all"; text: string }>;

export type AbilityOfKind<K extends Ability["kind"]> = OfKind<Ability, K>;

export type AbilityRef = { kind: "printed"; index: number } | { kind: "granted"; from: GrantOrigin; index: number };

export type GrantOrigin = { kind: "effect"; id: EffectId } | { kind: "static"; source: ObjectId; ability: AbilityRef }; // the granting static ability's own ref

export interface ActivatableAbilityInfo {
    source: ObjectId;
    ability: AbilityOfKind<"activated">;
    ref: AbilityRef;
}

// To ensure bindings are consistent, require that predicates use the same event kind throughout for now,
export type EventTrigger = {
    [K in TriggerEvent]: Readonly<{ event: K; when: Predicate<EventLeaves[K]>; interveningIf?: Condition }>;
}[TriggerEvent];

export interface DelayedTrigger {
    id: DelayedTriggerId;
    template: DelayedTriggerTemplate;
    controller: PlayerId;
    source: ObjectId;
    sourceSnapshot: ObjectSnapshot;
    bindings: Bindings;
    usesLeft: number | null; // null = unlimited until expiry
    until?: Extract<Duration, "untilEndOfTurn">;
}

export type DelayedTriggerTemplate = Pick<AbilityOfKind<"triggered">, "trigger" | "targets" | "effects" | "text">;