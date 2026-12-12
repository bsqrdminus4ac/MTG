import { type ApplyResult, fail, ok } from "../core/result";
import { withEntry } from "../core/util";
import { beginReplacement } from "../flow/replacement";
import { snapshotObject } from "../model/characteristics";
import type { EffectContext } from "../model/effects";
import type { GameEvent, ProposedEvent } from "../model/events";
import type { ObjectId } from "../model/ids";
import type { GameState, ObjectSnapshot } from "../model/state";
import { proposeZoneChange } from "./zoneChange";

export function checkStateBasedActions(state: GameState, eventsSoFar: GameEvent[]): ApplyResult {
    const checks = [checkFor0Life, checkDrawFromEmptyLibrary, checkPoison, clearTokens, checkFor0Toughness, checkForLethalDamage, checkFor0Loyalty, combinePlusMinusCounters, checkForWinner];
    let currentState = state;
    let changesMade = false;
    for (const check of checks) {
        const result = check(currentState);
        if (!result.ok) return result;
        currentState = result.state;
        eventsSoFar.push(...result.events);
        changesMade = result.changesMade || changesMade;
        if (currentState.pending || currentState.winner) return ok(currentState, eventsSoFar);
    }

    if (changesMade && !currentState.winner) {
        return checkStateBasedActions(currentState, eventsSoFar);
    }
    return ok(currentState, eventsSoFar, changesMade);
}

function checkForWinner(state: GameState): ApplyResult {
    let stillActive = [];
    for (const p of Object.values(state.players)) {
        if (!p.hasLostTheGame) stillActive.push(p.id);
    }
    if (stillActive.length === 0) {
        return fail("No active players remain");
    }
    if (stillActive.length === 1) {
        return ok({ ...state, winner: stillActive[0]! }, [{ type: "wonTheGame", player: stillActive[0]! }]);
    }
    return ok(state, []);
}

function checkFor0Life(state: GameState): ApplyResult {
    let currentState = state;
    const events: GameEvent[] = [];
    for (const p of Object.values(state.players)) {
        if (p.hasLostTheGame) continue;
        if (p.life <= 0) {
            currentState = { ...currentState, players: withEntry(currentState.players, p.id, { ...p, hasLostTheGame: true }) };
            events.push({ type: "lostTheGame", player: p.id, cause: "having 0 or less life" });
        }
    }
    return ok(currentState, events, events.length > 0);
}

function checkDrawFromEmptyLibrary(state: GameState): ApplyResult {
    let currentState = state;
    const events: GameEvent[] = [];
    for (const p of Object.values(state.players)) {
        if (p.hasLostTheGame) continue;
        if (p.drewFromEmptyLibrary) {
            currentState = { ...currentState, players: withEntry(currentState.players, p.id, { ...p, hasLostTheGame: true }) };
            events.push({ type: "lostTheGame", player: p.id, cause: "drawing from an empty library" });
        }
    }
    return ok(currentState, events, events.length > 0);
}

function checkPoison(state: GameState): ApplyResult {
    let currentState = state;
    const events: GameEvent[] = [];
    for (const p of Object.values(state.players)) {
        if (p.hasLostTheGame) continue;
        if ((p.counters["poison"] ?? 0) >= 10) {
            currentState = { ...currentState, players: withEntry(currentState.players, p.id, { ...p, hasLostTheGame: true }) };
            events.push({ type: "lostTheGame", player: p.id, cause: "having 10 or more poison counters" });
        }
    }
    return ok(currentState, events, events.length > 0);
}

function clearTokens(state: GameState): ApplyResult {
    let currentState = state;
    const events: GameEvent[] = [];
    const idsToRemove: ObjectId[] = [];
    for (const obj of Object.values(state.objects)) {
        const def = state.definitions[obj.definitionId];
        if (!def) return fail(`Unable to locate definition of object #${obj.id}`);
        if (def.isToken && obj.zone !== "battlefield") {
            idsToRemove.push(obj.id);
        }
    }
    const updatedObjects = { ...state.objects };
    for (const id of idsToRemove) delete updatedObjects[id];
    return ok({ ...currentState, objects: updatedObjects }, events, idsToRemove.length > 0);
}

//TODO: Spell copying

function checkFor0Toughness(state: GameState): ApplyResult {
    const idsToMove: ObjectSnapshot[] = [];
    for (const id of state.battlefield) {
        const obj = state.objects[id];
        if (!obj) return fail(`Unable to find obj ${id}`);
        const snapshot = snapshotObject(state, id);
        if (!snapshot) return fail(`Unable to locate characteristics of object #${obj.id}`);
        if (snapshot.chars.types.includes("Creature") && (snapshot.chars.toughness ?? 0) <= 0) {
            idsToMove.push(snapshot);
        }
    }
    const moveEvents: { event: ProposedEvent; ctx: EffectContext }[] = [];
    for (const snapshot of idsToMove) {
        // TODO: Pass pre-batch state to changeZone so that it can generate the correct LKI for the event.
        const event = proposeZoneChange(state, snapshot.id, "graveyard", { kind: "stateBasedAction", check: "zeroToughness" }, snapshot);
        if (!event) return fail(`Unable to move object #${snapshot.id} to the graveyard`);
        const ctx: EffectContext = {
            source: snapshot.id,
            controller: snapshot.controller,
            bindings: {},
            targets: [],
            legalTargets: [],
            sourceSnapshot: snapshot,
            sourceDescription: snapshot.chars.name,
            resumeAs: "replacement",
        };
        moveEvents.push({ event, ctx });
    }
    const moveResult = beginReplacement(state, moveEvents, { kind: "stateBasedActions" }, []);
    if (!moveResult.ok) return moveResult;
    return ok(moveResult.state, moveResult.events, idsToMove.length > 0);
}

function checkForLethalDamage(state: GameState): ApplyResult {
    let currentState = state;
    const events: GameEvent[] = [];
    const idsToMove: ObjectSnapshot[] = [];
    for (const id of state.battlefield) {
        const obj = state.objects[id];
        if (!obj) return fail(`Unable to find obj ${id}`);
        const snapshot = snapshotObject(state, id);
        if (!snapshot) return fail(`Unable to locate characteristics of object #${obj.id}`);
        if (snapshot.chars.types.includes("Creature") && obj.damage >= (snapshot.chars.toughness ?? 0)) {
            idsToMove.push(snapshot);
        }
    }
    const moveEvents: { event: ProposedEvent; ctx: EffectContext }[] = [];
    for (const snapshot of idsToMove) {
        const event = proposeZoneChange(state, snapshot.id, "graveyard", { kind: "stateBasedAction", check: "lethalDamage" }, snapshot);
        if (!event) return fail(`Unable to move object #${snapshot.id} to the graveyard`);
        const ctx: EffectContext = {
            source: snapshot.id,
            controller: snapshot.controller,
            bindings: {},
            targets: [],
            legalTargets: [],
            sourceSnapshot: snapshot,
            sourceDescription: snapshot.chars.name,
            resumeAs: "replacement",
        };
        moveEvents.push({ event, ctx });
    }
    const moveResult = beginReplacement(state, moveEvents, { kind: "stateBasedActions" }, []);
    if (!moveResult.ok) return moveResult;
    return ok(moveResult.state, moveResult.events, idsToMove.length > 0);
}

//TODO: Deathtouch

function checkFor0Loyalty(state: GameState): ApplyResult {
    let currentState = state;
    const events: GameEvent[] = [];
    const idsToMove: ObjectSnapshot[] = [];
    for (const id of state.battlefield) {
        const obj = state.objects[id];
        if (!obj) return fail(`Unable to find obj ${id}`);
        const snapshot = snapshotObject(state, id);
        if (!snapshot) return fail(`Unable to locate characteristics of object #${obj.id}`);
        if (snapshot.chars.types.includes("Planeswalker") && (obj.counters["loyalty"] ?? 0) <= 0) {
            idsToMove.push(snapshot);
        }
    }
    const moveEvents: { event: ProposedEvent; ctx: EffectContext }[] = [];
    for (const snapshot of idsToMove) {
        const event = proposeZoneChange(state, snapshot.id, "graveyard", { kind: "stateBasedAction", check: "zeroLoyalty" }, snapshot);
        if (!event) return fail(`Unable to move object #${snapshot.id} to the graveyard`);
        const ctx: EffectContext = {
            source: snapshot.id,
            controller: snapshot.controller,
            bindings: {},
            targets: [],
            legalTargets: [],
            sourceSnapshot: snapshot,
            sourceDescription: snapshot.chars.name,
            resumeAs: "replacement",
        };
        moveEvents.push({ event, ctx });
    }
    const moveResult = beginReplacement(state, moveEvents, { kind: "stateBasedActions" }, []);
    if (!moveResult.ok) return moveResult;
    return ok(moveResult.state, moveResult.events, idsToMove.length > 0);
}

//TODO: Legendary rule

//TODO: Aura legality

//TODO: Equipment legality

function combinePlusMinusCounters(state: GameState): ApplyResult {
    let updatedObjects = { ...state.objects };
    let changesMade: boolean = false;
    for (const id of state.battlefield) {
        const obj = state.objects[id];
        if (!obj) return fail(`Unable to find obj ${id}`);
        if (obj.counters["+1/+1"] && obj.counters["-1/-1"] && obj.counters["+1/+1"] > 0 && obj.counters["-1/-1"] > 0) {
            const toRemove = Math.min(obj.counters["+1/+1"], obj.counters["-1/-1"]);
            let counters: Readonly<Record<string, number>> = withEntry(obj.counters, "+1/+1", obj.counters["+1/+1"] - toRemove);
            counters = withEntry(counters, "-1/-1", obj.counters["-1/-1"] - toRemove);
            updatedObjects = withEntry(updatedObjects, obj.id, { ...obj, counters });
            changesMade = true;
        }
    }
    return ok({ ...state, objects: updatedObjects }, [], changesMade);
}

//TODO: Sagas
