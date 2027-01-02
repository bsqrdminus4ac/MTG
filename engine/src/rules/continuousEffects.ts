import { goodResult, ok, type ApplyResult, type Result } from "../core/result";
import { partition } from "../core/util";
import { isCharacteristicMod, type AppliedEffect, type ContinuousEffect, type Duration, type LockedModification, type PlayerMatch, type ResolvedAppliedEffect } from "../model/continuous";
import type { EffectContext } from "../model/effects";
import { evalAmount } from "../model/evaluation/amounts";
import type { GameEvent } from "../model/events";
import { nextID, type EffectId, type ObjectId, type Timestamp } from "../model/ids";
import { getCachedCharacteristics, getMatchingObjects } from "../model/layers";
import type { GameState } from "../model/state";

function affectsLockedSet(modification: LockedModification): boolean {
    return isCharacteristicMod(modification);
}

export function lockModifications(state: GameState, ctx: EffectContext, effect: AppliedEffect): Result<LockedModification[]> {
    const mods: LockedModification[] = [];
    for (const mod of effect.modifications) {
        if (mod.kind === "setPT" || mod.kind === "modifyPT") {
            const power = evalAmount(state, ctx, mod.power);
            if (!power.ok) return power;
            const toughness = evalAmount(state, ctx, mod.toughness);
            if (!toughness.ok) return toughness;
            mods.push({ ...mod, power: power.value, toughness: toughness.value });
        } else {
            mods.push(mod);
        }
    }
    return goodResult(mods);
}

export function addContinuousEffect(state: GameState, ctx: EffectContext, effect: ResolvedAppliedEffect): ApplyResult {
    if (effect.modifications.length === 0) return ok(state, []);
    if (effect.duration === "whileSourceOnBattlefield" && state.objects[ctx.source]?.zone !== "battlefield") return ok(state, []);

    const [lockedMods, rulesMods] = partition(effect.modifications, affectsLockedSet);

    const [timeState, timestamp] = nextID<Timestamp>(state); // Use same timestamp for both locked and rules effects if an effect has both
    let currentState = timeState;
    const out: GameEvent[] = [];

    if (lockedMods.length > 0) {
        const affects: { kind: "objects"; ids: ObjectId[] } | PlayerMatch =
            effect.affects.kind === "matchingObjects" ? { kind: "objects", ids: [...getMatchingObjects(currentState, getCachedCharacteristics(currentState), ctx, effect.affects)] } : effect.affects;
        const [effectState, lockedId] = nextID<EffectId>(currentState);
        currentState = effectState;
        const lockedEffect: ContinuousEffect = {
            id: lockedId,
            sourceSnapshot: ctx.sourceSnapshot,
            controller: ctx.controller,
            affects,
            modifications: lockedMods,
            duration: effect.duration,
            timestamp,
        };
        currentState = { ...currentState, continuousEffects: [...currentState.continuousEffects, lockedEffect] };
        out.push({ type: "continuousEffectCreated", effect: lockedEffect });
    }
    if (rulesMods.length > 0) {
        const [effectState, rulesId] = nextID<EffectId>(currentState);
        currentState = effectState;
        const rulesEffect: ContinuousEffect = {
            id: rulesId,
            sourceSnapshot: ctx.sourceSnapshot,
            controller: ctx.controller,
            affects: effect.affects,
            modifications: rulesMods,
            duration: effect.duration,
            timestamp,
        };
        currentState = { ...currentState, continuousEffects: [...currentState.continuousEffects, rulesEffect] };
        out.push({ type: "continuousEffectCreated", effect: rulesEffect });
    }
    return ok(currentState, out);
}

export function expireEffects(state: GameState, duration: Duration, matching?: (e: ContinuousEffect) => boolean): ApplyResult {
    const [expired, remaining] = partition(state.continuousEffects, (e: ContinuousEffect) => e.duration === duration && (!matching || matching(e)));
    return ok(
        { ...state, continuousEffects: remaining },
        expired.map((e): GameEvent => ({ type: "continuousEffectExpired", effect: e })),
    );
}
