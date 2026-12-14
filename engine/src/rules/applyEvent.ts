import { badResult, fail, goodResult, type Result } from "../core/result";
import { assertNever, type OfKind } from "../core/util";
import type { ReplacementData } from "../model/continuous";
import { type Effect } from "../model/effects";
import type { GameEvent, ProposedEvent } from "../model/events";
import type { PlayerId } from "../model/ids";
import type { AmountOp, EnterWithAction } from "../model/replacement";
import type { EvalScope, GameState } from "../model/state";
import { resolveAmount } from "./conditions";
import { choosingPlayer, replacementsAffectingEvent } from "./replacement";

export type ReplacementStep =
    | { ok: true; kind: "final"; event: ProposedEvent }
    | { ok: true; kind: "replaced"; now: readonly ProposedEvent[]; then: readonly Effect[]; replacement: ReplacementData; systemEvent: GameEvent }
    | { ok: true; kind: "optional"; player: PlayerId; replacement: ReplacementData }
    | { ok: true; kind: "needsChoice"; player: PlayerId; options: readonly ReplacementData[] }
    | { ok: false; error: string };

export function processProposedEvent(state: GameState, proposedEvent: ProposedEvent): ReplacementStep {
    let [selfReplacements, staticReplacements] = replacementsAffectingEvent(state, proposedEvent);
    selfReplacements = selfReplacements.filter((r) => !proposedEvent.appliedReplacements?.includes(r.key));
    staticReplacements = staticReplacements.filter((r) => !proposedEvent.appliedReplacements?.includes(r.key));

    if (selfReplacements.length === 0 && staticReplacements.length === 0) {
        return { ok: true, kind: "final", event: proposedEvent };
    }
    const replacementsToConsider = selfReplacements.length > 0 ? selfReplacements : staticReplacements;

    if (replacementsToConsider.length > 1) {
        const player = choosingPlayer(state, proposedEvent);
        if (!player) return fail("Invalid player to choose replacement for this event");
        return { ok: true, kind: "needsChoice", player, options: replacementsToConsider };
    }

    const replacement = replacementsToConsider[0];
    if (!replacement) return fail("Invalid replacement to apply");

    if (replacement.modification.isOptional) {
        const player = choosingPlayer(state, proposedEvent);
        if (!player) return fail("Invalid player to choose replacement for this event");
        return { ok: true, kind: "optional", player, replacement };
    }

    return applyReplacementToEvent(state, proposedEvent, replacement);
}

export function applyReplacementToEvent(state: GameState, proposedEvent: ProposedEvent, replacement: ReplacementData): Exclude<ReplacementStep, { kind: "needsChoice" | "optional" }> {
    if (replacement.modification.kind !== "replace") {
        return fail("Invalid replacement to apply");
    }
    const appliedReplacements = [...(proposedEvent.appliedReplacements ?? []), replacement.key];
    const systemEvent: GameEvent = { type: "replacementApplied", event: proposedEvent, replacement: replacement.modification, source: replacement.source, sourceName: replacement.sourceName };

    switch (replacement.modification.action.kind) {
        case "skip":
            return {
                ok: true,
                kind: "replaced",
                now: [],
                then: [],
                replacement,
                systemEvent: { type: "eventSkipped", event: proposedEvent, replacement: replacement.modification, source: replacement.source, sourceName: replacement.sourceName },
            };
        case "changeDestination": {
            if (proposedEvent.kind !== "zoneChange") {
                return fail("Change destination replacement can only be applied to zone change events");
            }
            const newEvent: ProposedEvent = { ...proposedEvent, to: replacement.modification.action.to, appliedReplacements };
            return { ok: true, kind: "replaced", now: [newEvent], then: [], replacement, systemEvent };
        }
        case "enterWith": {
            if (proposedEvent.kind !== "zoneChange") {
                return fail("Enter with replacement can only be applied to zone change events");
            }
            const updated = updateEntersWith(state, proposedEvent, replacement.modification.action.changes);
            if (!updated.ok) {
                return updated;
            }
            const newEvent: ProposedEvent = {
                ...updated.value,
                appliedReplacements: [...(proposedEvent.appliedReplacements ?? []), replacement.key],
            };
            return { ok: true, kind: "replaced", now: [newEvent], then: [], replacement, systemEvent };
        }
        case "instead": {
            return { ok: true, kind: "replaced", now: [], then: replacement.modification.action.do, replacement, systemEvent };
        }
        case "modifyAmount": {
            if (!("amount" in proposedEvent)) return fail("Amount modification events can only be applied to event types with amounts in them, not" + proposedEvent.kind);
            const newEvent: ProposedEvent = {
                ...proposedEvent,
                amount: Math.max(0, replacement.modification.action.ops.reduce(applyOp, proposedEvent.amount)),
            };
            return { ok: true, kind: "replaced", now: [newEvent], then: [], replacement, systemEvent };
        }
        default:
            return assertNever(replacement.modification.action);
    }
}

function updateEntersWith(state: GameState, event: OfKind<ProposedEvent, "zoneChange">, changes: EnterWithAction): Result<ProposedEvent> {
    if (event.to !== "battlefield") return goodResult(event);
    let counters: Record<string, number> = { ...event.enteringWith?.counters };
    const controller = choosingPlayer(state, event);
    if (!controller) return badResult("Could not determine controller for replacement");
    const ctx: EvalScope = { source: event.object, controller, bindings: event.bindings ?? {} };
    for (const [counterType, amount] of Object.entries(changes.counters ?? {})) {
        const resolvedAmount = resolveAmount(state, ctx, amount);
        if (!resolvedAmount.ok) return resolvedAmount;
        const newAmount = (counters[counterType] ?? 0) + resolvedAmount.value;
        if (newAmount <= 0) delete counters[counterType];
        else counters[counterType] = newAmount;
    }
    const tapped = changes.tapped ?? event.enteringWith?.tapped;
    return goodResult({
        ...event,
        enteringWith: {
            ...(Object.keys(counters).length > 0 ? { counters } : {}),
            ...(tapped !== undefined ? { tapped } : {}),
        },
    });
}

function applyOp(amount: number, op: AmountOp): number {
    switch (op.op) {
        case "set":
            return op.value;
        case "add":
            return amount + op.value;
        case "subtract":
            return amount - op.value;
        case "multiply":
            const newVal = amount * op.value;
            return op.round === "down" ? Math.floor(newVal) : Math.ceil(newVal);
    }
}