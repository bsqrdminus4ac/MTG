import type { FlowResult } from "../core/result";
import { assertNever } from "../core/util";
import { snapshotObject } from "./characteristics";
import type { ReplacementContinuation } from "./decisions";
import type { Amount, Effect } from "./effects";
import type { ProposedEvent } from "./events";
import type { ProposedEventPredicate } from "./predicates";
import type { GameState, ObjectSnapshot } from "./state";
import type { Zone } from "./vocabulary";
import { previewEntering } from "./zones";

export type ReplacementModification = { kind: "replace"; when: ProposedEventPredicate; action: ReplacementAction; description: string; isOptional?: boolean };

export type EnterWithAction = { tapped?: boolean; counters?: Record<string, Amount> };

export type ReplacementAction = { kind: "skip" } | { kind: "changeDestination"; to: Zone } | { kind: "enterWith"; changes: EnterWithAction } | { kind: "instead"; do: Effect[] };

export type ReplacementResult = FlowResult<{ resume: ReplacementContinuation }>;

export function replacementSubjectSnapshot(state: GameState, event: ProposedEvent): ObjectSnapshot | undefined {
    switch (event.kind) {
        case "zoneChange": {
            if (event.to === "battlefield") {
                // If the object is entering the battlefield, we need to do a dry run of what its snapshot would be after is entered, since it may have changed characteristics due to other continuous effects.
                return previewEntering(state, event);
            } else {
                return snapshotObject(state, event.object);
            }
        }
        case "draw":
            return undefined;
        default:
            return assertNever(event);
    }
}
