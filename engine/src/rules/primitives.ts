import { type ApplyResult, fail, ok } from "../core/result";
import { withEntry } from "../core/util";
import type { ObjectSnapshot } from "../model/characteristics";
import { getCardName, getCharacteristics, hasKeyword, snapshotObject } from "../model/characteristics";
import type { ObjectId, PlayerId } from "../model/ids";
import { type ManaType, addMana } from "../model/mana";
import type { GameObject, GameState } from "../model/state";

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
    let damagedObject: GameObject = { ...obj, damage: obj.damage + amount };
    if (hasKeyword(state, source.id, "deathtouch", source.chars)) damagedObject = { ...damagedObject, tookDeathtouchDamageThisTurn: true };
    const next = { ...state, objects: withEntry(state.objects, target, damagedObject) };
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