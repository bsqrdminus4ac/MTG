import type { OfKind } from "../core/util";
import type { AbilityOfKind, DelayedTrigger } from "./abilities";
import type { CardDefinition, Characteristics } from "./cardDefinition";
import type { ContinuousEffect, ReplacementData } from "./continuous";
import type { CostComponent, TotalCost } from "./costs";
import type { ChoiceValue, Decision, ReplacementContinuation } from "./decisions";
import type { Effect, EffectContext, PrimitiveEffectProposal } from "./effects";
import type { GameEvent, ProposedEvent } from "./events";
import type { CardDefId, ObjectId, PlayerId, ReplacementBatchId, RulesModKey, StackId, Timestamp, TriggerId } from "./ids";
import type { ManaPool } from "./mana";
import type { Step, Zone } from "./vocabulary";

/** A card (or token) in some zone. Everything mutable about it lives here, not on the definition. */
export interface GameObject {
    readonly id: ObjectId;
    readonly definitionId: CardDefId;
    readonly owner: PlayerId;
    readonly controller: PlayerId;
    readonly zone: Zone;
    readonly timestamp: Timestamp;
    readonly tapped: boolean;
    readonly damage: number;
    readonly counters: Readonly<Record<string, number>>;
    readonly turnEnteredZone?: number;
    readonly combatInfo?: CombatInfo;
    readonly tookDeathtouchDamageThisTurn?: boolean;
}

export interface PlayerState {
    readonly id: PlayerId;
    readonly life: number;
    readonly manaPool: ManaPool;
    readonly library: readonly ObjectId[];
    readonly hand: readonly ObjectId[];
    readonly graveyard: readonly ObjectId[];
    readonly landsPlayedThisTurn: number;
    readonly counters: Readonly<Record<string, number>>;

    /** Set when drawing from an empty library; a state-based action checks it (CR 704.5b). */
    readonly drewFromEmptyLibrary: boolean;
    readonly hasLostTheGame?: boolean;
}

export type Binding = readonly ChoiceValue[] | boolean | number;
export type Bindings = Readonly<Record<string, Binding>>;
export interface EvalScope {
    bindings: Bindings;
    controller: PlayerId;
    source: ObjectId;
}

export type Target = Readonly<{ kind: "object"; id: ObjectId }> | Readonly<{ kind: "player"; id: PlayerId }> | Readonly<{ kind: "stackEntry"; id: StackId }>;
export type AttackableTarget = Exclude<Target, { kind: "stackEntry" }>;

interface StackEntryBase {
    readonly id: StackId;
    readonly controller: PlayerId;
    /** For a spell, this is the card object itself (whose zone is "stack"). */
    readonly source: ObjectId;
    readonly targets: readonly (readonly Target[])[];
    readonly bindings: Bindings;
}
export interface SpellOnStack extends StackEntryBase {
    readonly kind: "spell";
    readonly ability: AbilityOfKind<"spell">;
}

export interface ObjectSnapshot {
    readonly id: ObjectId; // the id at the time (may no longer exist)
    readonly chars: Characteristics; // layered characteristics at that moment (name, colors, power, keywords)
    readonly controller: PlayerId;
    readonly owner: PlayerId;
    readonly zone: Zone;
    readonly tapped: boolean;
    readonly damage: number;
    readonly counters: Readonly<Record<string, number>>;
    readonly timestamp: Timestamp;
    readonly tookDeathtouchDamageThisTurn?: boolean;
}

export interface AbilityOnStack extends StackEntryBase {
    readonly kind: "ability";
    readonly ability: AbilityOfKind<"activated" | "triggered">; // the ability itself, as plain immutable data
    readonly sourceSnapshot: ObjectSnapshot;
}
export type StackEntry = SpellOnStack | AbilityOnStack;

export interface TurnState {
    readonly number: number;
    readonly activePlayer: PlayerId;
    readonly step: Step;
}

/** Who may act, and how many players in a row have passed since the last stack change (CR 117.4). */
export interface PriorityState {
    readonly holder: PlayerId;
    readonly consecutivePasses: number;
}

export function nextPlayer(state: GameState, from: PlayerId): PlayerId {
    const i = state.turnOrder.indexOf(from);
    return state.turnOrder[(i + 1) % state.turnOrder.length] ?? from;
}

export const getRemainingPlayersInTurnOrder = (state: GameState): PlayerId[] => {
    let p: PlayerId = state.turn.activePlayer;
    const order = []; // Assumes active player hasn't lost the game
    do {
        if (state.players[p] && !state.players[p]?.hasLostTheGame) order.push(p);
        p = nextPlayer(state, p);
    } while (p !== state.turn.activePlayer);
    return order;
};

export interface CombatInProgress {
    rollback: GameState | null;
    attackers: Readonly<Record<ObjectId, CombatInfo>>;
    currentTargetDecision?: ObjectId | undefined;
    blocksChosen?: Readonly<Record<ObjectId, boolean>>;
}

export interface CombatInfo {
    id: ObjectId;
    attackableTargets?: AttackableTarget[] | undefined;
    attackTarget?: AttackableTarget;
    blockingPlayer?: PlayerId | undefined;
    blockedBy?: readonly ObjectId[];
    blockOrder?: readonly number[];
}

interface CastProgress {
    player: PlayerId;
    card: ObjectId; // Moved to the stack as the spell cast starts
    targets: readonly (readonly Target[])[];
    targetSpecsSelected: readonly boolean[];
    optionalCostChoices?: readonly Extract<CostComponent, { kind: "optional" }>[];
    cost: TotalCost | null; // total cost, determined after targets
    bindings: Bindings;
    costChoices: readonly (readonly ObjectId[])[];
    costChoicesSelected: boolean[];
    rollback: GameState; // state before casting began
    events: readonly GameEvent[]; // buffered until commit
}

export type SpellCast = CastProgress & {
    kind: "spell";
    ability: AbilityOfKind<"spell">;
    originalCard: ObjectId;
};

export type AbilityCast = CastProgress & {
    kind: "activated";
    ability: AbilityOfKind<"activated">;
    sourceSnapshot: ObjectSnapshot;
};

export type CastingInProgress = SpellCast | AbilityCast;

export interface Frame {
    readonly effects: readonly Effect[];
    readonly pc: number;
    readonly operations?: readonly PrimitiveEffectProposal[] | undefined;
    readonly operationIndex?: number | undefined;
}

export interface ResolutionInProgress {
    entry: StackEntry;
    frames: readonly Frame[];
    bindings: Bindings;
    legalTargets: readonly (readonly boolean[])[];
    sourceSnapshot: ObjectSnapshot;
}

export interface ManaResolutionInProgress {
    player: PlayerId;
    source: ObjectId;
    sourceSnapshot: ObjectSnapshot;
    frames: readonly Frame[];
    bindings: Bindings;
    ability: AbilityOfKind<"activated">;
    cost: TotalCost | null;
    costChoices: readonly (readonly ObjectId[])[];
    costChoicesSelected: boolean[];
    rollback: GameState; // state before mana ability was activated
    events: readonly GameEvent[]; // buffered until resolved
}

export interface PendingTrigger {
    readonly id: TriggerId;
    readonly ability: AbilityOfKind<"triggered">;
    readonly controlller: PlayerId;
    readonly event: GameEvent;
    readonly lki: ObjectSnapshot;
    readonly bindings: Bindings;
}

export interface PlacingTriggersInProgress {
    readonly queue: readonly PendingTrigger[]; // not yet placed, in placement order (APNAP, then each player's chosen order)
    readonly currentTrigger?: {
        // only while an ability with several target specs is mid-selection
        trigger: PendingTrigger;
        targets: readonly (readonly Target[])[];
        targetSpecsSelected: readonly boolean[];
    };
}

export interface EffectRun {
    readonly ctx: EffectContext; // answers accumulate in ctx.bindings
    readonly applied: readonly RulesModKey[];
    readonly frames: readonly Frame[];
}

export interface EnteringInProgress extends EffectRun {
    readonly event: OfKind<ProposedEvent, "zoneChange">; // held out of pending until the frames finish
}

export interface ReplacementInProgress {
    replacementBatchId: ReplacementBatchId;
    pending: readonly ProposedEvent[]; // still being checked; each has appliedReplacements
    ready: readonly ProposedEvent[]; // final, waiting to be performed together
    followUps: readonly EffectRun[];
    entering?: EnteringInProgress;
    currentChoiceEvent?: ProposedEvent;
    currentChoices?: readonly ReplacementData[];
    resume: ReplacementContinuation;
    parent: ReplacementInProgress | null; // the batch whose follow-up proposed this one
    bufferedEvents: readonly GameEvent[];
}

export interface StabilizationInProgress {
    pendingEvents: readonly GameEvent[];
    checkedEventCount: number;
    priorityHolder: PlayerId;
}

export interface CostPaymentInProgress {
    payer: PlayerId;
    sourceSnapshot: ObjectSnapshot;
    ability: AbilityOfKind<"spell" | "activated">;
    cost: TotalCost;
    costChoices: readonly (readonly ObjectId[])[];
    currentCostIndex: number;
    bufferedEvents: readonly GameEvent[];
    bindings: Bindings;
    resume: "cast" | "mana";
}

export interface GameState {
    readonly definitions: Readonly<Record<CardDefId, CardDefinition>>;
    readonly objects: Readonly<Record<ObjectId, GameObject>>;
    readonly players: Readonly<Record<PlayerId, PlayerState>>;
    readonly turnOrder: readonly PlayerId[];

    // Shared zones. Per-player zones (library, hand, graveyard) live on PlayerState.
    readonly battlefield: readonly ObjectId[];
    readonly exile: readonly ObjectId[];
    readonly stack: readonly StackEntry[];

    readonly continuousEffects: readonly ContinuousEffect[];
    readonly turn: TurnState;
    readonly priority: PriorityState | null;
    /** The question the engine is waiting on, if any. See decisions.ts. */
    readonly pending: Decision | null;

    /** Single counter used to issue ObjectIds, StackIds and Timestamps, so everything is deterministic. */
    readonly nextId: number;
    readonly winner: PlayerId | null;

    readonly casting: CastingInProgress | null;
    readonly combat: CombatInProgress | null;
    readonly resolving: ResolutionInProgress | null;
    readonly resolvingMana: ManaResolutionInProgress | null;
    readonly replacement: ReplacementInProgress | null;
    readonly stabilization: StabilizationInProgress | null;
    readonly costPayment: CostPaymentInProgress | null;

    readonly pendingTriggers: Readonly<Partial<Record<PlayerId, PendingTrigger[]>>>;
    readonly placingTriggers: PlacingTriggersInProgress | null;
    readonly delayedTriggers?: readonly DelayedTrigger[];
}

export function getAllObjectsInZone(state: GameState, zone: Zone): readonly ObjectId[] {
    switch (zone) {
        case "battlefield":
            return state.battlefield;
        case "graveyard":
            return Object.values(state.players).flatMap((p) => p.graveyard);
        case "hand":
            return Object.values(state.players).flatMap((p) => p.hand);
        case "exile":
            return state.exile;
        case "library":
            return Object.values(state.players).flatMap((p) => p.library);
        case "stack":
            return [...state.stack.flatMap((entry) => (entry.kind === "spell" ? entry.source : [])), ...(state.casting?.kind === "spell" ? [state.casting.card] : [])];
    }
}
