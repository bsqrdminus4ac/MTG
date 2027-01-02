import { fail, goodResult, isTrue, type Result } from "../core/result";
import { assertNever, pushValue, type OfKind } from "../core/util";
import { getAllAbilities } from "../model/characteristics";
import type { ReplacementData } from "../model/continuous";
import type { Effect } from "../model/effects";
import { evalAmount, type AmountScope } from "../model/evaluation/amounts";
import { evalProposedEventPredicate } from "../model/evaluation/evalPredicates";
import type { GameEvent, ProposedEvent } from "../model/events";
import type { ObjectId, PlayerId } from "../model/ids";
import { zoneChangeSubjectSnapshot, type AmountOp, type EnterWithAction } from "../model/replacement";
import type { EvalScope, GameState } from "../model/state";
import { getActiveRulesModifications, rulesModAffectsObject, rulesModAffectsPlayer, rulesModRefKey } from "./rulesModifications";

export type ReplacementStep =
    | { ok: true; kind: "final"; event: ProposedEvent }
    | { ok: true; kind: "replaced"; now: readonly ProposedEvent[]; then: readonly Effect[]; replacement: ReplacementData; systemEvent: GameEvent }
    | { ok: true; kind: "optional"; player: PlayerId; replacement: ReplacementData }
    | { ok: true; kind: "needsChoice"; player: PlayerId; options: readonly ReplacementData[] }
    | { ok: false; error: string };

export function getActiveReplacements(state: GameState): ReplacementData[] | undefined {
    return getActiveRulesModifications(state)
        .get("replace")
        ?.filter((mod): mod is ReplacementData => mod.modification.kind === "replace");
}

export function replacementsAffectingEvent(state: GameState, event: ProposedEvent): [ReplacementData[], ReplacementData[]] {
    const affectedId = affectedOf(event);
    if (!affectedId) return [[], []];

    let allStatic = getActiveReplacements(state) ?? [];
    let allSelf: ReplacementData[] = [];

    // For zone change events, we also need to check the abilities of the object being moved, since those can create replacement effects for themselves that are not yet part of the global rules modifications (since they are not on the battlefield yet).
    if (event.kind === "zoneChange") {
        const objId = event.object;
        const objAbilities = getAllAbilities(state, objId);
        for (const ability of objAbilities) {
            if (ability.ability.kind !== "static") continue;
            if (ability.ability.effect.affects.kind !== "self") continue;
            for (const [i, modification] of ability.ability.effect.modifications.entries()) {
                if (modification.kind === "replace") {
                    const snapshot = zoneChangeSubjectSnapshot(state, event);
                    if (!snapshot) continue;
                    allSelf.push({
                        key: rulesModRefKey(objId, ability.ref, i),
                        sourceSnapshot: snapshot,
                        controller: snapshot.controller,
                        affects: ability.ability.effect.affects,
                        modification,
                        modIndex: i,
                        timestamp: snapshot.timestamp,
                    });
                }
            }
        }

        // Keyword replacements such as indestructible are also self-replacements, but are stored among active rules modifications.
        const selfReplacementKeys = new Set(allSelf.map((replacement) => replacement.key));
        for (const replacement of allStatic) {
            if (replacement.affects.kind === "self" && replacement.sourceSnapshot.id === objId && !selfReplacementKeys.has(replacement.key)) {
                allSelf.push(replacement);
            }
        }
    }

    const enteringSnapshot = event.kind === "zoneChange" && event.to === "battlefield" ? zoneChangeSubjectSnapshot(state, event) : undefined;

    const affectsEvent = (modData: ReplacementData) => {
        if (modData.modification.kind !== "replace") return false;
        if (
            (affectedId.kind === "object" && rulesModAffectsObject(state, affectedId.id, modData, enteringSnapshot)) ||
            (affectedId.kind === "player" && rulesModAffectsPlayer(state, affectedId.id, modData))
        ) {
            const scope = { source: modData.sourceSnapshot.id, controller: modData.controller, bindings: {} };
            if (isTrue(evalProposedEventPredicate(state, scope, event, modData.modification.when))) {
                return true;
            }
        }
        return false;
    };

    return [allSelf.filter(affectsEvent), allStatic.filter(affectsEvent)];
}

export function affectedOf(event: ProposedEvent): { kind: "object"; id: ObjectId } | { kind: "player"; id: PlayerId } | null {
    switch (event.kind) {
        case "zoneChange":
            return { kind: "object", id: event.object };
        case "draw":
            return { kind: "player", id: event.player };
        case "damageObject":
            return { kind: "object", id: event.target.id };
        case "damagePlayer":
            return { kind: "player", id: event.target };
        case "gainLife":
            return { kind: "player", id: event.who };
        case "loseLife":
            return { kind: "player", id: event.who };
        default:
            return assertNever(event);
    }
}

export function choosingPlayer(state: GameState, event: ProposedEvent): PlayerId | null {
    switch (event.kind) {
        case "zoneChange":
            if (event.to === "battlefield") {
                return state.objects[event.object]?.controller ?? null;
            } else {
                return state.objects[event.object]?.owner ?? null;
            }
        case "draw":
            return event.player;
        case "damageObject":
            return event.target.controller;
        case "damagePlayer":
            return event.target;
        case "gainLife":
        case "loseLife":
            return event.who;
        default:
            return assertNever(event);
    }
}

export function processProposedEvent(state: GameState, proposedEvent: ProposedEvent): ReplacementStep {
    if (isNullEvent(proposedEvent)) return { ok: true, kind: "final", event: proposedEvent };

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

function isNullEvent(proposedEvent: ProposedEvent): boolean {
    switch (proposedEvent.kind) {
        case "damageObject":
        case "damagePlayer":
        case "gainLife":
        case "loseLife":
            return proposedEvent.amount <= 0;
        default:
            return false;
    }
}

export function applyReplacementToEvent(state: GameState, proposedEvent: ProposedEvent, replacement: ReplacementData): Exclude<ReplacementStep, { kind: "needsChoice" | "optional" }> {
    if (replacement.modification.kind !== "replace") {
        return fail("Invalid replacement to apply");
    }
    const appliedReplacements = pushValue(proposedEvent.appliedReplacements, replacement.key);
    const objectName = proposedEvent.kind === "zoneChange" ? zoneChangeSubjectSnapshot(state, proposedEvent)?.chars.name : undefined;
    const eventDetails = objectName === undefined ? {} : { objectName };
    const appliedEvent: GameEvent = {
        type: "replacementApplied",
        event: proposedEvent,
        replacement: replacement.modification,
        source: replacement.sourceSnapshot.id,
        sourceName: replacement.sourceSnapshot.chars.name,
        ...eventDetails,
    };
    const skipEvent: GameEvent = {
        type: "eventSkipped",
        event: proposedEvent,
        replacement: replacement.modification,
        source: replacement.sourceSnapshot.id,
        sourceName: replacement.sourceSnapshot.chars.name,
        ...eventDetails,
    };

    switch (replacement.modification.action.kind) {
        case "skip":
            return {
                ok: true,
                kind: "replaced",
                now: [],
                then: [],
                replacement,
                systemEvent: skipEvent,
            };
        case "changeDestination": {
            if (proposedEvent.kind !== "zoneChange") {
                return fail("Change destination replacement can only be applied to zone change events");
            }
            const newEvent: ProposedEvent = { ...proposedEvent, to: replacement.modification.action.to, appliedReplacements };
            return { ok: true, kind: "replaced", now: [newEvent], then: [], replacement, systemEvent: appliedEvent };
        }
        case "asEnters": {
            if (proposedEvent.kind !== "zoneChange") {
                return fail("Enter with replacement can only be applied to zone change events");
            }

            return { ok: true, kind: "replaced", now: [proposedEvent], then: replacement.modification.action.do, replacement, systemEvent: appliedEvent };
        }
        case "instead": {
            return { ok: true, kind: "replaced", now: [], then: replacement.modification.action.do, replacement, systemEvent: appliedEvent };
        }
        case "modifyAmount": {
            if (!("amount" in proposedEvent)) return fail("Amount modification events can only be applied to event types with amounts in them, not" + proposedEvent.kind);
            let currentAmount = proposedEvent.amount;
            const scope: AmountScope = { source: replacement.sourceSnapshot.id, controller: replacement.controller, bindings: {}, sourceSnapshot: replacement.sourceSnapshot };
            let times = 1;
            if (replacement.modification.action.times !== undefined) {
                const resolvedTimes = evalAmount(state, scope, replacement.modification.action.times, true);
                if (!resolvedTimes.ok) return fail("Failed to resolve amount modification times: " + resolvedTimes.error);
                times = resolvedTimes.value;
            }
            for (let repetition = 0; repetition < times; repetition++) {
                for (const op of replacement.modification.action.ops) {
                    const resolvedOp = evalAmount(state, scope, op.value);
                    if (!resolvedOp.ok) return fail("Failed to resolve amount operation value: " + resolvedOp.error);
                    currentAmount = applyOp(currentAmount, { ...op, value: resolvedOp.value });
                }
            }
            const newAmount = Math.max(0, currentAmount);
            if (newAmount <= 0) {
                // If an event would now deal 0 damage, gain/lose 0 life, etc, treat it as skipped
                return { ok: true, kind: "replaced", now: [], then: [], replacement, systemEvent: skipEvent };
            } else {
                const newEvent: ProposedEvent = {
                    ...proposedEvent,
                    amount: newAmount,
                };
                return { ok: true, kind: "replaced", now: [newEvent], then: [], replacement, systemEvent: appliedEvent };
            }
        }
        default:
            return assertNever(replacement.modification.action);
    }
}

export function updateEntersWith(state: GameState, event: OfKind<ProposedEvent, "zoneChange">, changes: EnterWithAction, scope: EvalScope): Result<OfKind<ProposedEvent, "zoneChange">> {
    if (event.to !== "battlefield") return goodResult(event);
    let counters: Record<string, number> = { ...event.enteringWith?.counters };
    const ctx: EvalScope = { ...scope, bindings: event.bindings ?? scope.bindings };
    for (const [counterType, amount] of Object.entries(changes.counters ?? {})) {
        const resolvedAmount = evalAmount(state, ctx, amount, true);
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

export function applyOp(amount: number, op: AmountOp<number>): number {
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
