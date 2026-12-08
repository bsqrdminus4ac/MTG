import { applySequentially, badResult, fail, goodResult, ok, type ApplyResult, type Result } from "../core/result";
import { assertNever, type OfKind } from "../core/util";
import { snapshotObject } from "../model/characteristics";
import { isPrimitiveEffect, type EffectContext } from "../model/effects";
import type { GameEvent, ProposedEvent } from "../model/events";
import type { EnterWithAction } from "../model/replacement";
import type { EvalScope, GameState } from "../model/state";
import { resolveAmount } from "./conditions";
import { executePrimitiveEffect } from "./effects";
import { choosingPlayer, replacementsAffectingEvent } from "./replacement";

export function applyProposedEvent(state: GameState, proposedEvent: ProposedEvent, outputEvents: GameEvent[]): [ApplyResult, ProposedEvent | null] {
    const replacements = replacementsAffectingEvent(state, proposedEvent).filter((r) => !proposedEvent.appliedReplacements?.includes(r.key));

    // Per CR 616.1, if multiple replacement effects apply to the same event, the affected player chooses the order in which to apply them. For now, we will just apply them in timestamp order.
    replacements.sort((a, b) => a.timestamp - b.timestamp);

    if (replacements.length === 0) {
        return [ok(state, outputEvents), proposedEvent];
    }
    const replacement = replacements[0];
    if (!replacement || replacement.modification.kind !== "replace") {
        return [fail("Invalid replacement to apply"), proposedEvent];
    }

    switch (replacement.modification.action.kind) {
        case "prevent":
            outputEvents.push({ type: "replacementPrevented", event: proposedEvent, replacement: replacement.modification, source: replacement.source, sourceName: replacement.sourceName });
            return [ok(state, outputEvents), null];
        case "changeDestination": {
            if (proposedEvent.kind !== "zoneChange") {
                return [fail("Change destination replacement can only be applied to zone change events"), proposedEvent];
            }
            const newEvent: ProposedEvent = { ...proposedEvent, to: replacement.modification.action.to, appliedReplacements: [...(proposedEvent.appliedReplacements ?? []), replacement.key] };
            outputEvents.push({ type: "replacementApplied", event: proposedEvent, replacement: replacement.modification, source: replacement.source, sourceName: replacement.sourceName });
            return applyProposedEvent(state, newEvent, outputEvents);
        }
        case "enterWith": {
            if (proposedEvent.kind !== "zoneChange") {
                return [fail("Enter with replacement can only be applied to zone change events"), proposedEvent];
            }
            const updated = updateEntersWith(state, proposedEvent, replacement.modification.action.changes);
            if (!updated.ok) {
                return [updated, proposedEvent];
            }
            const newEvent: ProposedEvent = {
                ...updated.value,
                appliedReplacements: [...(proposedEvent.appliedReplacements ?? []), replacement.key],
            };
            outputEvents.push({ type: "replacementApplied", event: proposedEvent, replacement: replacement.modification, source: replacement.source, sourceName: replacement.sourceName });
            return applyProposedEvent(state, newEvent, outputEvents);
        }
        case "instead": {
            const replacementSourceSnapshot = snapshotObject(state, replacement.source);
            if (!replacementSourceSnapshot) return [fail("Unable to execute replacement effects"), proposedEvent];
            const ctx: EffectContext = {
                source: replacement.source,
                controller: replacement.controller,
                targets: [],
                legalTargets: [],
                sourceSnapshot: replacementSourceSnapshot,
                sourceDescription: `the replacement effect of ${replacementSourceSnapshot.chars.name} (#${replacement.source})`,
                resumeAs: "stack",
                bindings: {}
            }
            const result = applySequentially(state, replacement.modification.action.do.map((effect) => (currentState: GameState) => {
                if (!isPrimitiveEffect(effect)) return fail("Non-primitive effects are not yet supported in replacement effects");
                return executePrimitiveEffect(currentState, ctx, effect);
             }));
             if (!result.ok) return [result, proposedEvent];
            outputEvents.push({ type: "replacementApplied", event: proposedEvent, replacement: replacement.modification, source: replacement.source, sourceName: replacement.sourceName });
            outputEvents.push(...result.events);
            return [ok(result.state, outputEvents), null];
        }
        default:
            return assertNever(replacement.modification.action);
    }
}

function updateEntersWith(state: GameState, event: OfKind<ProposedEvent, "zoneChange">, changes: EnterWithAction): Result<ProposedEvent> {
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
