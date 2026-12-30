import type { DelayedTrigger } from "./abilities";
import type { Bindings } from "./bindings";
import type { ObjectSnapshot } from "./characteristics";
import type { ContinuousEffect } from "./continuous";
import { type ObjectId, type PlayerId, type RulesModKey, type StackId } from "./ids";
import type { ManaType } from "./mana";
import type { ReplacementModification } from "./replacement";
import type { AttackableTarget, PendingTrigger, Target } from "./state";
import type { Step, Zone } from "./vocabulary";
import type { EnteringState } from "./zones";

type WinLossEvent = Readonly<{ type: "lostTheGame"; player: PlayerId; cause: string }> | Readonly<{ type: "wonTheGame"; player: PlayerId }>;

type StepEvent =
    | Readonly<{ type: "turnStarted"; turn: number; activePlayer: PlayerId }>
    | Readonly<{ type: "stepStarted"; step: Step; activePlayer: PlayerId }>
    | Readonly<{ type: "priorityPassed"; player: PlayerId; step: Step }>
    | Readonly<{
          type: "cardMoved";
          from: Zone;
          to: Zone;
          oldId: ObjectId;
          newId: ObjectId;
          owner: PlayerId;
          cause: ZoneChangeCause;
          before?: ObjectSnapshot; // only when `from` is a look-back zone
          after?: ObjectSnapshot; // only when `to === "battlefield"`
      }>;

type PlayerEvent =
    | Readonly<{ type: "cardDrawn"; player: PlayerId; card: ObjectId; cardName: string }>
    | Readonly<{ type: "landPlayed"; player: PlayerId; card: ObjectId; cardName: string }>
    | Readonly<{ type: "lifeChanged"; player: PlayerId; delta: number }>
    | Readonly<{ type: "manaAdded"; player: PlayerId; mana: ManaType; amount: number }>
    | Readonly<{ type: "cardDiscarded"; player: PlayerId; card: ObjectId; cardName: string; cause?: string }>;

type ObjectEvent =
    | Readonly<{ type: "damageDealt"; source: ObjectId; target: Target; sourceLki: ObjectSnapshot; targetLki?: ObjectSnapshot; targetName?: string; amount: number; isCombatDamage: boolean }>
    | Readonly<{ type: "permanentTapped"; object: ObjectId; cardName: string }>
    | Readonly<{ type: "permanentUntapped"; object: ObjectId; cardName: string }>
    | Readonly<{ type: "permanentDestroyed"; object: ObjectId; cardName: string; sourceName?: string }>
    | Readonly<{ type: "permanentSacrificed"; object: ObjectId; cardName: string; sourceName?: string }>
    | Readonly<{ type: "continuousEffectCreated"; effect: ContinuousEffect }>
    | Readonly<{ type: "continuousEffectExpired"; effect: ContinuousEffect }>
    | Readonly<{ type: "delayedTriggerCreated"; trigger: DelayedTrigger }>
    | Readonly<{ type: "delayedTriggerExpired"; trigger: DelayedTrigger }>
    | Readonly<{ type: "reflexiveTriggerCreated"; trigger: PendingTrigger }>;

type StackEvent =
    | Readonly<{ type: "spellCast"; player: PlayerId; card: ObjectId; spellLki: ObjectSnapshot; targets: readonly Target[] | null }>
    | Readonly<{ type: "spellCastStart"; player: PlayerId; card: ObjectId; cardName: string }>
    | Readonly<{ type: "spellTargetsSelected"; player: PlayerId; card: ObjectId; cardName: string }>
    | Readonly<{ type: "spellManaPaid"; player: PlayerId; card: ObjectId; cardName: string }>
    | Readonly<{ type: "spellCastCancelled"; player: PlayerId; card: ObjectId; cardName: string }>
    | Readonly<{ type: "abilityActivateStart"; player: PlayerId; abilitySource: ObjectId; sourceName: string; description: string }>
    | Readonly<{ type: "abilityActivated"; player: PlayerId; abilitySourceLki: ObjectSnapshot; description: string; targets: readonly Target[] | null }>
    | Readonly<{ type: "abilityActivateCancelled"; player: PlayerId; abilitySource: ObjectId; sourceName: string; description: string }>
    | Readonly<{ type: "abilityTriggered"; player: PlayerId; abilitySourceLki: ObjectSnapshot; description: string; targets: readonly Target[] | null }>
    | Readonly<{ type: "stackEntryResolved"; id: StackId; entryName: string }>;

type CombatEvent =
    | Readonly<{ type: "attackDeclared"; player: PlayerId; attackerLki: ObjectSnapshot; target: AttackableTarget; targetLki?: ObjectSnapshot; targetName?: string }>
    | Readonly<{ type: "attacksCancelled"; player: PlayerId }>
    | Readonly<{ type: "blockDeclared"; player: PlayerId; blockerLki: ObjectSnapshot; attackerLki: ObjectSnapshot }>
    | Readonly<{ type: "blocksCancelled"; player: PlayerId }>;

type RulesEvent =
    | Readonly<{ type: "replacementApplied"; event: ProposedEvent; replacement: ReplacementModification; source: ObjectId; sourceName: string; objectName?: string }>
    | Readonly<{ type: "eventSkipped"; event: ProposedEvent; replacement: ReplacementModification; source: ObjectId; sourceName: string; objectName?: string }>
    | Readonly<{ type: "stackEntryFizzles"; id: StackId; entryName: string; reason: "lackOfTargets" | "interveningIf" }>;

/**
 * Facts about what just happened. The engine returns these alongside the new state.
 * They drive the UI log, replays, and (later) triggered abilities.
 */
export type GameEvent = StepEvent | PlayerEvent | ObjectEvent | StackEvent | CombatEvent | WinLossEvent | RulesEvent;

export type EventOfType<K extends GameEvent["type"]> = Extract<GameEvent, { type: K }>;

export type EventBindingNames = {
    turnStarted: "event.player";
    stepStarted: "event.player";

    cardMoved: "event.object" | "event.player";
    lifeChanged: "event.player" | "event.amount";
    landPlayed: "event.object";
    manaAdded: "event.player";
    cardDiscarded: "event.player" | "event.card";

    damageDealt: "event.amount" | "event.source" | "event.target";
    permanentTapped: "event.object";
    permanentUntapped: "event.object";
    permanentDestroyed: "event.object";
    permanentSacrificed: "event.object";

    spellCast: "event.player" | "event.card";
    abilityActivated: "event.player" | "event.source";
    abilityTriggered: "event.player" | "event.source";

    attackDeclared: "event.player" | "event.attacker" | "event.target";
    blockDeclared: "event.player" | "event.attacker" | "event.blocker";
};

//#region Proposed events

export type ZoneChangeCause =
    | { kind: "cast" } // to the stack
    | { kind: "playLand" } // special action
    | { kind: "resolution" } // spell leaving the stack after resolving
    | { kind: "destroy"; source: string }
    | { kind: "sacrifice"; source: string }
    | { kind: "discard"; source: string }
    | { kind: "draw" }
    | { kind: "stateBasedAction"; check: "zeroToughness" | "lethalDamage" | "zeroLoyalty" | "deathtouch" }
    | { kind: "effect" }; // generic put/exile/return by an effect, for later

export type ProposedEvent = { appliedReplacements?: RulesModKey[] } & (
    | { kind: "zoneChange"; object: ObjectId; from: Zone; to: Zone; cause: ZoneChangeCause; enteringWith?: EnteringState; source?: ObjectSnapshot; bindings?: Bindings }
    | { kind: "draw"; player: PlayerId; source?: ObjectSnapshot }
    | { kind: "damageObject"; source: ObjectSnapshot; target: ObjectSnapshot; amount: number; isCombatDamage: boolean }
    | { kind: "damagePlayer"; source: ObjectSnapshot; target: PlayerId; amount: number; isCombatDamage: boolean }
    | { kind: "gainLife"; who: PlayerId; amount: number; source?: ObjectSnapshot }
    | { kind: "loseLife"; who: PlayerId; amount: number; source?: ObjectSnapshot; payingCost?: boolean }
);

//#endregion
