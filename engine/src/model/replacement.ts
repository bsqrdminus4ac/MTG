import type { FlowResult } from "../core/result";
import { type OfKind } from "../core/util";
import type { ObjectSnapshot } from "./characteristics";
import { snapshotObject } from "./characteristics";
import type { ReplacementContinuation } from "./decisions";
import type { AsEntersEffect, Effect } from "./effects";
import type { Amount } from "./evaluation/amounts";
import type { ProposedEventPredicate } from "./evaluation/predicates";
import type { ProposedEvent } from "./events";
import type { GameState } from "./state";
import type { Zone } from "./vocabulary";
import { previewEntering } from "./zones";

export type ReplacementModification = { kind: "replace"; when: ProposedEventPredicate; action: ReplacementAction; description: string; isOptional?: boolean; limitPerTurn?: number };

export type EnterWithAction = { tapped?: boolean; counters?: Record<string, Amount> };
export type AmountOp<A> = { op: "set"; value: A } | { op: "add"; value: A } | { op: "subtract"; value: A } | { op: "multiply"; value: A; round: "up" | "down" };

export type ReplacementAction =
    | { kind: "skip" }
    | { kind: "changeDestination"; to: Zone }
    | { kind: "instead"; do: Effect[] }
    | { kind: "modifyAmount"; ops: AmountOp<Amount>[]; times?: Amount }
    | { kind: "asEnters"; do: readonly AsEntersEffect[] };;

export type ReplacementResult = FlowResult<{ resume: ReplacementContinuation }>;

export function zoneChangeSubjectSnapshot(state: GameState, event: OfKind<ProposedEvent, "zoneChange">): ObjectSnapshot | undefined {
    if (event.to === "battlefield") {
        // If the object is entering the battlefield, we need to do a dry run of what its snapshot would be after is entered, since it may have changed characteristics due to other continuous effects.
        return previewEntering(state, event);
    } else {
        return snapshotObject(state, event.object);
    }
}
