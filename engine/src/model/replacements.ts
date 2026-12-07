import type { Amount, Effect } from "./effects";
import type { ProposedEventPredicate } from "./predicates";
import type { Zone } from "./vocabulary";

export type ReplacementModification = { kind: "replace"; when: ProposedEventPredicate; action: ReplacementAction; isOptional?: boolean };

type EnterWithAction = { tapped?: true; counters?: Record<string, Amount> };

export type ReplacementAction = { kind: "prevent" } | { kind: "changeDestination"; to: Zone } | { kind: "enterWith"; changes: EnterWithAction } | { kind: "instead"; do: Effect[] };
