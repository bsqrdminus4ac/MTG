import { isTrue, ok, type ApplyResult } from "../core/result";
import { addToRecordArray, omitUndefined, partition, pushValue, withEntry, type OfKind } from "../core/util";
import { isEventTriggeredAbility, type Ability, type AbilityOfKind, type DelayedTrigger, type EventTrigger, type EventTriggeredAbility } from "../model/abilities";
import type { Bindings } from "../model/bindings";
import type { ObjectSnapshot } from "../model/characteristics";
import { snapshotObject } from "../model/characteristics";
import type { ChoiceValue } from "../model/decisions";
import { abilityText, type EffectContext, type PrimitiveEffectOperation } from "../model/effects";
import { evalNumberTest } from "../model/evaluation/amounts";
import { evalCondition } from "../model/evaluation/conditions";
import { evalEventPredicate } from "../model/evaluation/evalPredicates";
import { isTriggerEvent, type TriggerEvent, type TriggerGameEvent } from "../model/evaluation/predicates";
import type { GameEvent } from "../model/events";
import { nextID, type DelayedTriggerId, type EffectKey, type ObjectId, type PlayerId, type TriggerId } from "../model/ids";
import type { EvalScope, GameState, PendingTrigger, Target } from "../model/state";

export function describeTrigger(state: GameState, trigger: PendingTrigger): string {
    const abilityDesc = abilityText(trigger.ability, trigger.lki.chars.name);
    return `Triggered ability of ${trigger.lki.chars.name}` + (abilityDesc.length > 0 ? `: ${abilityDesc}` : "");
}

type Watcher = { snap: ObjectSnapshot; ability: EventTriggeredAbility; abilityKey: EffectKey };

export function detectTriggers(state: GameState, events: readonly GameEvent[]): ApplyResult {
    const watchers = liveWatchers(state);
    let pendingTriggers: Partial<Record<PlayerId, PendingTrigger[]>> = { ...state.pendingTriggers };
    let currentState = state;
    let triggerAdded = false;

    let newlyActivatedDelayedTriggers: Map<DelayedTriggerId, boolean> = new Map();
    events.filter((e) => e.type === "delayedTriggerCreated").forEach((e) => newlyActivatedDelayedTriggers.set(e.trigger.id, false));

    for (const event of events) {
        if (event.type === "delayedTriggerCreated") newlyActivatedDelayedTriggers.set(event.trigger.id, true);

        if (!isTriggerEvent(event)) continue;
        if (event.type === "turnStarted") {
            currentState = { ...currentState, turnHistory: {} };
        }
        currentState = { ...currentState, turnHistory: { ...currentState.turnHistory, events: pushValue(currentState.turnHistory.events, event) } };

        const candidates = [...(watchers[event.type] ?? []).filter((w) => !(event.type === "cardMoved" && event.after?.id === w.snap.id)), ...moverWatchers(event)];
        // Check for triggered abilities of permanents
        for (const { snap, ability, abilityKey } of candidates) {
            if (ability.trigger.event !== event.type) continue;
            if (ability.isManaAbility) continue; // TODO: triggered mana abilities (CR 605.1b) resolve inline, see finishManaAbilityResolution
            const [result, bindings] = shouldTrigger(currentState, event, ability.trigger, snap.id, snap.controller);
            if (!result) continue;
            const timesTriggeredThisTurn = getTriggerHistory(currentState, abilityKey);
            if (ability.limitPerTurn !== undefined && timesTriggeredThisTurn >= ability.limitPerTurn) continue;
            currentState = {
                ...currentState,
                turnHistory: { ...currentState.turnHistory, abilityUses: withEntry(currentState.turnHistory.abilityUses ?? {}, abilityKey, timesTriggeredThisTurn + 1) },
            };
            let triggerId: TriggerId;
            [currentState, triggerId] = nextID<TriggerId>(currentState);
            const newTrigger: PendingTrigger = { id: triggerId, ability, controller: snap.controller, event, lki: snap, bindings };
            pendingTriggers = addToRecordArray(pendingTriggers, snap.controller, newTrigger);
            triggerAdded = true;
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
            const newTrigger: PendingTrigger = { id: triggerId, ability, controller: delayedTrigger.controller, event, lki: delayedTrigger.sourceSnapshot, bindings };
            pendingTriggers = addToRecordArray(pendingTriggers, delayedTrigger.controller, newTrigger);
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
    const scopeFor = (e: GameEvent): EvalScope => ({ source, controller, bindings: { ...eventBindings(e), ...extraBindings } });
    const matches = (e: GameEvent) => isTrue(evalEventPredicate(state, scopeFor(e), e, trigger.when));

    const scope = scopeFor(event);
    const result =
        matches(event) &&
        (trigger.nth === undefined || isTrue(evalNumberTest(state, scope, (state.turnHistory.events ?? []).filter((e) => e.type === trigger.event && matches(e)).length, trigger.nth))) &&
        (!trigger.interveningIf || isTrue(evalCondition(state, scope, trigger.interveningIf)));

    return [result, scope.bindings];
}

const getTriggerHistory = (state: GameState, abilityKey: EffectKey) => (state.turnHistory.abilityUses ? (state.turnHistory.abilityUses[abilityKey] ?? 0) : 0);

function watchersOf(snapshot: ObjectSnapshot): Watcher[] {
    return snapshot.chars.abilities.flatMap((ability, i) =>
        isEventTriggeredAbility(ability) && !ability.isManaAbility && ability.triggerableZones.includes(snapshot.zone) ? [{ snap: snapshot, ability, abilityKey: snapshot.abilityKeys[i]! }] : [],
    );
}

function liveWatchers(state: GameState): Partial<Record<TriggerEvent, Watcher[]>> {
    const watchers: Partial<Record<TriggerEvent, Watcher[]>> = {};
    for (const obj of Object.values(state.objects)) {
        const snap = snapshotObject(state, obj.id);
        if (!snap) continue;
        for (const watcher of watchersOf(snap)) {
            const list = (watchers[watcher.ability.trigger.event] ??= []);
            list.push(watcher);
        }
    }
    return watchers;
}

function moverWatchers(event: TriggerGameEvent): Watcher[] {
    if (event.type !== "cardMoved") return [];
    return [event.before, event.after].flatMap((s) => (s ? watchersOf(s) : []));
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

export function createReflexiveTrigger(state: GameState, ctx: EffectContext, triggerInfo: OfKind<PrimitiveEffectOperation, "createReflexiveTrigger">): ApplyResult {
    let [currentState, triggerId] = nextID<TriggerId>(state);
    const ability: Ability = {
        kind: "triggered",
        triggerableZones: ["battlefield"],
        ...triggerInfo.template,
    };
    let newTrigger: PendingTrigger = {
        id: triggerId,
        controller: ctx.controller,
        ability,
        bindings: triggerInfo.bindings,
        lki: ctx.sourceSnapshot,
    };
    currentState = { ...currentState, pendingTriggers: addToRecordArray(currentState.pendingTriggers, ctx.controller, newTrigger) };
    return ok(currentState, [{ type: "reflexiveTriggerCreated", trigger: newTrigger }]);
}