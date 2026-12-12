import { type ApplyResult, fail, ok } from "../core/result";
import { withEntry } from "../core/util";
import { getCardName, getCharacteristics, snapshotObject } from "../model/characteristics";
import type { ObjectId, PlayerId } from "../model/ids";
import { type ManaType, addMana } from "../model/mana";
import type { GameState, ObjectSnapshot } from "../model/state";

export function tapPermanent(state: GameState, objId: ObjectId): ApplyResult {
    const obj = state.objects[objId];
    if (!obj) return fail(`Unable to find object #${objId}`);
    if (obj.tapped) return fail("That object is already tapped");
    const tappedObj = withEntry(state.objects, objId, { ...obj, tapped: true });
    return ok({ ...state, objects: tappedObj }, [{ type: "permanentTapped", object: objId, cardName: getCardName(state, objId, true) }]);
}

export function damagePlayer(state: GameState, player: PlayerId, source: ObjectSnapshot, amount: number, isCombatDamage: boolean): ApplyResult {
    const p = state.players[player];
    if (!p) return fail("Invalid player to damage");
    if (amount === 0) return ok(state, []);
    return ok({ ...state, players: withEntry(state.players, player, { ...p, life: p.life - amount }) }, [
        { type: "damageDealt", source: source.id, sourceLki: source, amount, target: { kind: "player", id: player }, targetName: player, isCombatDamage },
    ]);
}

export function gainLife(state: GameState, player: PlayerId, amount: number): ApplyResult {
    const p = state.players[player];
    if (!p) return fail("Invalid player to gain life");
    if (amount <= 0) return ok(state, []);
    return ok({ ...state, players: withEntry(state.players, player, { ...p, life: p.life + amount }) }, [{ type: "lifeChanged", player, delta: amount }]);
}

export function loseLife(state: GameState, player: PlayerId, amount: number, preventNegative?: boolean): ApplyResult {
    const p = state.players[player];
    if (!p) return fail("Invalid player to lose life");
    if (amount <= 0) return ok(state, []);
    if (preventNegative && p.life < amount) return fail("Player does not have enough life to lose");
    return ok({ ...state, players: withEntry(state.players, player, { ...p, life: p.life - amount }) }, [{ type: "lifeChanged", player, delta: -amount }]);
}

export function addManaEffect(state: GameState, player: PlayerId, mana: ManaType, amount: number): ApplyResult {
    const p = state.players[player];
    if (!p) return fail("Invalid player to lose life");
    if (amount <= 0) return ok(state, []);
    return ok({ ...state, players: withEntry(state.players, player, addMana(p, mana, amount)) }, [{ type: "manaAdded", player, mana, amount }]);
}

// export function discardCard(state: GameState, card: ObjectId, cause?: string): ApplyResult {
//     const obj = state.objects[card];
//     if (!obj || obj.zone !== "hand") return fail("Card to discard was not in that player's hand");
//     const cardName = getCardName(state, card);
//     const moveResult = changeZoneNoReplacement(state, card, "graveyard", { kind: "discard" });
//     if (!moveResult) return fail("Unable to move card from hand to graveyard");
//     const discardEvent: GameEvent = cause ? { type: "cardDiscarded", player: obj.owner, card, cardName, cause } : { type: "cardDiscarded", player: obj.owner, card, cardName };
//     return ok(moveResult.state, [discardEvent, ...moveResult.events]);
// }

export function damageObject(state: GameState, target: ObjectId, source: ObjectSnapshot, amount: number, isCombatDamage: boolean): ApplyResult {
    const obj = state.objects[target];
    if (!obj) return ok(state, []);
    if (obj.zone !== "battlefield") return ok(state, []);
    const chars = getCharacteristics(state, target);
    if (!chars) return fail("Unable to determine target characteristics");
    if (chars.types.includes("Creature")) return damageCreature(state, target, source, amount, isCombatDamage);
    else if (chars.types.includes("Planeswalker")) return damagePlaneswalker(state, target, source, amount, isCombatDamage);
    return ok(state, []);
}

export function damageCreature(state: GameState, target: ObjectId, source: ObjectSnapshot, amount: number, isCombatDamage: boolean): ApplyResult {
    const obj = state.objects[target];
    if (!obj) return ok(state, []);
    if (amount === 0) return ok(state, []);
    const next = { ...state, objects: withEntry(state.objects, target, { ...obj, damage: obj.damage + amount }) };
    const targetLki = snapshotObject(next, target);
    if (!targetLki) return fail("Unable to locate characteristics of target");
    return ok(next, [{ type: "damageDealt", source: source.id, sourceLki: source, amount, target: { kind: "object", id: target }, targetLki, isCombatDamage }]);
}

export function damagePlaneswalker(state: GameState, target: ObjectId, source: ObjectSnapshot, amount: number, isCombatDamage: boolean): ApplyResult {
    const obj = state.objects[target];
    if (!obj) return ok(state, []);
    if (amount === 0) return ok(state, []);
    if (!("loyalty" in obj.counters)) return fail("Planeswalkers have to have loyalty counters defined");
    const next = { ...state, objects: withEntry(state.objects, target, { ...obj, counters: withEntry(obj.counters, "loyalty", obj.counters["loyalty"] - amount) }) };
    const targetLki = snapshotObject(next, target);
    if (!targetLki) return fail("Unable to locate characteristics of target");
    return ok(next, [{ type: "damageDealt", source: source.id, sourceLki: source, amount, target: { kind: "object", id: target }, targetLki, isCombatDamage }]);
}

// export function destroyPermanent(state: GameState, target: ObjectId, source: ObjectSnapshot, sourceDescription?: string): ApplyResult {
//     const obj = state.objects[target];
//     if (!obj) return ok(state, []);
//     if (obj.zone !== "battlefield") return ok(state, []);
//     if (hasKeyword(state, target, "indestructible")) return ok(state, []); // Consider adding "effect prevented" event
//     const targetName = getCardName(state, target);
//     const result = changeZoneNoReplacement(state, target, "graveyard", { kind: "destroy" });
//     if (!result) return ok(state, []);
//     const event: GameEvent = { type: "permanentDestroyed", object: target, cardName: targetName, sourceName: sourceDescription ?? source.chars.name };
//     return ok(result.state, [event, ...result.events]);
// }

// export function sacrificePermanent(state: GameState, target: ObjectId, source: ObjectSnapshot, sourceDescription?: string): ApplyResult {
//     const obj = state.objects[target];
//     if (!obj) return ok(state, []);
//     if (obj.zone !== "battlefield") return ok(state, []);
//     if (obj.controller !== source.controller) return ok(state, []); // Object no longer controlled by ability owner
//     const targetName = getCardName(state, target);
//     const result = changeZoneNoReplacement(state, target, "graveyard", { kind: "sacrifice" });
//     if (!result) return ok(state, []);
//     const event: GameEvent = { type: "permanentSacrificed", object: target, cardName: targetName, sourceName: sourceDescription ?? source.chars.name };
//     return ok(result.state, [event, ...result.events]);
// }