import { isTrue, ok, type ApplyResult } from "../core/result";
import { omitUndefined, partition, pushValue, type OfKind } from "../core/util";
import type { AbilityOfKind, DelayedTrigger, EventTrigger } from "../model/abilities";
import type { Bindings } from "../model/bindings";
import { snapshotObject } from "../model/characteristics";
import type { ChoiceValue } from "../model/decisions";
import { abilityText, type EffectContext, type PrimitiveEffectOperation } from "../model/effects";
import { evalEventPredicate } from "../model/evalPredicates";
import type { GameEvent } from "../model/events";
import { nextID, type DelayedTriggerId, type ObjectId, type PlayerId, type TriggerId } from "../model/ids";
import { isTriggerEvent, type TriggerEvent, type TriggerGameEvent } from "../model/predicates";
import type { EvalScope, GameState, ObjectSnapshot, PendingTrigger, Target } from "../model/state";
import { evalCondition } from "./conditions";

export function describeTrigger(state: GameState, trigger: PendingTrigger): string {
    const abilityDesc = abilityText(trigger.ability, trigger.lki.chars.name);
    return `Triggered ability of ${trigger.lki.chars.name}` + (abilityDesc.length > 0 ? `: ${abilityDesc}` : "");
}

export function detectTriggers(state: GameState, events: readonly GameEvent[]): ApplyResult {
    const watchers = liveWatchers(state);
    const pendingTriggers: Partial<Record<PlayerId, PendingTrigger[]>> = { ...state.pendingTriggers };
    let currentState = state;
    let triggerAdded = false;

    let newlyActivatedDelayedTriggers: Map<DelayedTriggerId, boolean> = new Map();
    events.filter((e) => e.type === "delayedTriggerCreated").forEach((e) => newlyActivatedDelayedTriggers.set(e.trigger.id, false));

    for (const event of events) {
        if (event.type === "delayedTriggerCreated") newlyActivatedDelayedTriggers.set(event.trigger.id, true);

        if (!isTriggerEvent(event)) continue;
        const candidates = [...(watchers[event.type] ?? []).filter((w) => !(event.type === "cardMoved" && event.after?.id === w.id)), ...moverWatchers(event)];
        // Check for triggered abilities of permanents
        for (const watcher of candidates) {
            for (const ability of watcher.chars.abilities) {
                if (ability.kind !== "triggered") continue;
                if (!ability.triggerableZones.includes(watcher.zone)) continue;
                if (ability.trigger.event !== event.type) continue;
                if (ability.isManaAbility) continue; // TODO: triggered mana abilities (CR 605.1b) resolve inline, see finishManaAbilityResolution
                const [result, bindings] = shouldTrigger(currentState, event, ability.trigger, watcher.id, watcher.controller);
                if (!result) continue;
                let triggerId: TriggerId;
                [currentState, triggerId] = nextID<TriggerId>(currentState);
                const newTrigger: PendingTrigger = { id: triggerId, ability, controlller: watcher.controller, event, lki: watcher, bindings };
                pendingTriggers[watcher.controller] = pendingTriggers[watcher.controller] ? [...pendingTriggers[watcher.controller]!, newTrigger] : [newTrigger];
                triggerAdded = true;
            }
        }

        // Check for delayed triggers waiting for this event
        const delayedTriggers = [...(currentState.delayedTriggers ?? [])];
        for (const delayedTrigger of delayedTriggers) {
            // Skip checking any delayed triggers that were created during this batch of events at a point after the event we are currently checking
            if (newlyActivatedDelayedTriggers.has(delayedTrigger.id) && !newlyActivatedDelayedTriggers.get(delayedTrigger.id)) continue;

            const [result, bindings] = shouldTrigger(currentState, event, delayedTrigger.template.trigger, delayedTrigger.source, delayedTrigger.controller, delayedTrigger.bindings);
            if (!result) continue;
            let triggerId: TriggerId;
            [currentState, triggerId] = nextID<TriggerId>(currentState);
            const ability: AbilityOfKind<"triggered"> = {
                kind: "triggered",
                ...delayedTrigger.template,
                triggerableZones: [], // only used for detecting printed and granted abilities
            };
            const newTrigger: PendingTrigger = { id: triggerId, ability, controlller: delayedTrigger.controller, event, lki: delayedTrigger.sourceSnapshot, bindings };
            pendingTriggers[delayedTrigger.controller] = pendingTriggers[delayedTrigger.controller] ? [...pendingTriggers[delayedTrigger.controller]!, newTrigger] : [newTrigger];
            triggerAdded = true;

            if (delayedTrigger.usesLeft !== null) {
                const remaining = delayedTrigger.usesLeft - 1;
                const currentDelayedTriggers = currentState.delayedTriggers ?? [];

                currentState = {
                    ...currentState,
                    delayedTriggers:
                        remaining <= 0
                            ? currentDelayedTriggers.filter((trigger) => trigger.id !== delayedTrigger.id)
                            : currentDelayedTriggers.map((trigger) => (trigger.id === delayedTrigger.id ? { ...trigger, usesLeft: remaining } : trigger)),
                };
            }
        }
    }
    if (!triggerAdded) return ok(currentState, events);
    return ok({ ...currentState, pendingTriggers }, events, true);
}

function shouldTrigger(state: GameState, event: GameEvent, trigger: EventTrigger, source: ObjectId, controller: PlayerId, extraBindings: Bindings = {}): [boolean, Bindings] {
    const bindings = { ...eventBindings(event), ...extraBindings };
    const scope: EvalScope = {
        source,
        controller,
        bindings,
    };
    return [isTrue(evalEventPredicate(state, scope, event, trigger.when)) && (!trigger.interveningIf || isTrue(evalCondition(state, scope, trigger.interveningIf))), bindings];
}

function liveWatchers(state: GameState): Partial<Record<TriggerEvent, ObjectSnapshot[]>> {
    const watchers: Partial<Record<TriggerEvent, ObjectSnapshot[]>> = {};
    for (const obj of Object.values(state.objects)) {
        const snap = snapshotObject(state, obj.id);
        if (!snap) continue;
        for (const ability of snap.chars.abilities) {
            if (ability.kind !== "triggered") continue;
            if (ability.isManaAbility) continue; // TODO: triggered mana abilities (CR 605.1b) resolve inline, see finishManaAbilityResolution
            if (!ability.triggerableZones.includes(obj.zone)) continue;
            const list = (watchers[ability.trigger.event] ??= []);
            if (list.at(-1)?.id !== snap.id) list.push(snap);
        }
    }
    return watchers;
}

function moverWatchers(event: TriggerGameEvent): ObjectSnapshot[] {
    if (event.type !== "cardMoved") return [];
    return [event.before, event.after].filter((s): s is ObjectSnapshot => s !== undefined);
}

// Eventually update event predicates to cover everything and change this type to TriggerGameEvent
function eventBindings(event: GameEvent): Bindings {
    switch (event.type) {
        case "stepStarted":
            return {
                "event.player": [{ kind: "player", id: event.activePlayer }],
            };

        case "cardMoved":
            return {
                "event.object": [{ kind: "object", id: event.newId }],
                "event.player": [{ kind: "player", id: event.owner }],
            };

        case "lifeChanged":
            return {
                "event.player": [{ kind: "player", id: event.player }],
                "event.amount": event.delta,
            };

        case "landPlayed":
            return {
                "event.object": [{ kind: "object", id: event.card }],
            };

        case "manaAdded":
            return {
                "event.player": [{ kind: "player", id: event.player }],
            };

        case "cardDiscarded":
            return {
                "event.player": [{ kind: "player", id: event.player }],
                "event.card": [{ kind: "object", id: event.card }],
            };

        case "damageDealt":
            return {
                "event.amount": event.amount,
                "event.source": [{ kind: "object", id: event.source }],
                "event.target": [targetChoice(event.target)],
            };

        case "permanentTapped":
        case "permanentUntapped":
        case "permanentDestroyed":
        case "permanentSacrificed":
            return {
                "event.object": [{ kind: "object", id: event.object }],
            };

        case "spellCast":
            return {
                "event.player": [{ kind: "player", id: event.player }],
                "event.card": [{ kind: "object", id: event.card }],
            };

        case "abilityActivated":
            return {
                "event.player": [{ kind: "player", id: event.player }],
                "event.source": [{ kind: "object", id: event.abilitySourceLki.id }],
            };

        case "attackDeclared":
            return {
                "event.player": [{ kind: "player", id: event.player }],
                "event.attacker": [{ kind: "object", id: event.attackerLki.id }],
                "event.target": [targetChoice(event.target)],
            };

        case "blockDeclared":
            return {
                "event.player": [{ kind: "player", id: event.player }],
                "event.attacker": [{ kind: "object", id: event.attackerLki.id }],
                "event.blocker": [{ kind: "object", id: event.blockerLki.id }],
            };

        default:
            return {};
    }
}

function targetChoice(target: Target): ChoiceValue {
    switch (target.kind) {
        case "object":
            return { kind: "object", id: target.id };
        case "player":
            return { kind: "player", id: target.id };
        case "stackEntry":
            return { kind: "stackEntry", id: target.id };
    }
}

export function createDelayedTrigger(state: GameState, ctx: EffectContext, triggerInfo: OfKind<PrimitiveEffectOperation, "createDelayedTrigger">): ApplyResult {
    let [currentState, triggerId] = nextID<DelayedTriggerId>(state);
    let newTrigger: DelayedTrigger = {
        id: triggerId,
        controller: ctx.controller,
        source: ctx.source,
        sourceSnapshot: ctx.sourceSnapshot,
        template: triggerInfo.template,
        bindings: triggerInfo.bindings,
        usesLeft: triggerInfo.usesLeft,
    };
    newTrigger = { ...newTrigger, ...omitUndefined({ until: triggerInfo.until }) };
    currentState = { ...currentState, delayedTriggers: pushValue(currentState.delayedTriggers, newTrigger) };
    return ok(currentState, [{ type: "delayedTriggerCreated", trigger: newTrigger }]);
}

export function expireDelayedTriggers(state: GameState, duration: NonNullable<DelayedTrigger["until"]>): ApplyResult {
    if (!state.delayedTriggers) return ok(state, []);
    const [expired, remaining] = partition(state.delayedTriggers, (e: DelayedTrigger) => e.until === duration);
    return ok(
        { ...state, delayedTriggers: remaining },
        expired.map((trigger): GameEvent => ({ type: "delayedTriggerExpired", trigger })),
    );
}