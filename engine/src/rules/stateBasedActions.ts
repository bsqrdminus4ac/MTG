import { applySequentially, fail, ok, type ApplyResult } from "../core/result";
import { addToMapArray, withEntry, type OfKind } from "../core/util";
import type { ObjectSnapshot } from "../model/characteristics";
import { snapshotObject } from "../model/characteristics";
import type { GameEvent, ProposedEvent, ZoneChangeCause } from "../model/events";
import type { ObjectId, PlayerId } from "../model/ids";
import type { GameState } from "../model/state";
import { proposeZoneChange } from "./zoneChange";

type MoveChecks = OfKind<ZoneChangeCause, "stateBasedAction">["check"];

export function collectStateBasedMoves(state: GameState): ProposedEvent[] {
    return state.battlefield.flatMap((id) => {
        const obj = state.objects[id];
        const snapshot = snapshotObject(state, id);
        if (!obj || !snapshot) return [];
        const check = checkBattlefieldMoves(snapshot); // at most one reason per object
        if (!check) return [];
        const event = proposeZoneChange(state, id, "graveyard", { kind: "stateBasedAction", check }, snapshot);
        return event ? [event] : [];
    });
}

function checkBattlefieldMoves(snapshot: ObjectSnapshot): MoveChecks | null {
    const battlefieldMoveChecks: Record<MoveChecks, (snapshot: ObjectSnapshot) => boolean> = {
        zeroToughness: checkFor0Toughness,
        lethalDamage: checkForLethalDamage,
        zeroLoyalty: checkFor0Loyalty,
        deathtouch: checkDeathtouchDamage,
    };
    for (const [checkName, check] of Object.entries(battlefieldMoveChecks)) {
        if (check(snapshot)) return checkName as MoveChecks;
    }
    return null;
}

export function applyDirectStateBasedActions(state: GameState): ApplyResult {
    const directChecks = [checkFor0Life, checkDrawFromEmptyLibrary, checkPoison, clearTokens, clearDeathtouchFlag, combinePlusMinusCounters, checkForWinner];
    return applySequentially(state, directChecks);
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

function checkFor0Toughness(snapshot: ObjectSnapshot): boolean {
    return snapshot.chars.types.includes("Creature") && (snapshot.chars.toughness ?? 0) <= 0;
}

function checkForLethalDamage(snapshot: ObjectSnapshot): boolean {
    return (
        snapshot.chars.types.includes("Creature") && snapshot.damage >= (snapshot.chars.toughness ?? 0) && !snapshot.chars.abilities.some((a) => a.kind === "keyword" && a.keyword === "indestructible")
    );
}

function checkDeathtouchDamage(snapshot: ObjectSnapshot): boolean {
    return !!snapshot.tookDeathtouchDamageThisTurn && !snapshot.chars.abilities.some((a) => a.kind === "keyword" && a.keyword === "indestructible");
}

function clearDeathtouchFlag(state: GameState) {
    let updatedObjects = { ...state.objects };
    for (const id of state.battlefield) {
        const obj = state.objects[id];
        if (!obj) return fail(`Unable to find obj ${id}`);
        if (obj.tookDeathtouchDamageThisTurn) {
            const updated = { ...obj };
            delete updated["tookDeathtouchDamageThisTurn"];
            updatedObjects = withEntry(updatedObjects, id, updated);
        }
    }
    return ok({ ...state, objects: updatedObjects }, []);
}

function checkFor0Loyalty(snapshot: ObjectSnapshot): boolean {
    return snapshot.chars.types.includes("Planeswalker") && (snapshot.counters["loyalty"] ?? 0) <= 0;
}

export function checkLegendaryRuleForPlayer(state: GameState, player: PlayerId): ObjectId[][] {
    const legendaries: Map<string, ObjectId[]> = new Map();
    for (const objId of state.battlefield) {
        const snap = snapshotObject(state, objId);
        if (!snap || snap.controller !== player || !snap.chars.supertypes.includes("Legendary")) continue;
        addToMapArray(legendaries, snap.chars.name, objId);
    }
    return [...legendaries.values()].filter((group) => group.length > 1);
}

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
