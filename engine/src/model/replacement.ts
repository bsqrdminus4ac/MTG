import type { Amount, Effect } from "./effects";
import type { ProposedEventPredicate } from "./predicates";
import type { Zone } from "./vocabulary";

export type ReplacementModification = { kind: "replace"; when: ProposedEventPredicate; action: ReplacementAction; description: string; isOptional?: boolean };

export type EnterWithAction = { tapped?: boolean; counters?: Record<string, Amount> };

export type ReplacementAction = { kind: "skip" } | { kind: "changeDestination"; to: Zone } | { kind: "enterWith"; changes: EnterWithAction } | { kind: "instead"; do: Effect[] };
