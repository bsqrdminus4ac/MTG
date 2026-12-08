import { applySequentially, fail, goodResult, type ApplyResult, type Result } from "../core/result";
import { assertNever } from "../core/util";
import { getCardName } from "../model/characteristics";
import type { ObjectMatch, PlayerMatch } from "../model/continuous";
import type { EffectContext, EffectTarget, PlayerRef, PrimitiveEffect } from "../model/effects";
import type { ObjectId, PlayerId } from "../model/ids";
import type { ManaType } from "../model/mana";
import { getRemainingPlayersInTurnOrder, type GameState, type Target } from "../model/state";
import { getChoiceBinding, getObjectIdsFromBinding } from "./bindings";
import { resolveAmount } from "./conditions";
import { addContinuousEffect } from "./continuousEffects";
import { drawCardResult } from "./draw";
import { addManaEffect, damageObject, damagePlayer, destroyPermanent, discardCard, gainLife, loseLife } from "./primitives";

export function executePrimitiveEffect(state: GameState, ctx: EffectContext, effect: PrimitiveEffect): ApplyResult {
    switch (effect.kind) {
        case "damage": {
            const a = resolveAmount(state, ctx, effect.amount);
            if (!a.ok) return a;
            return withTargets(state, ctx, effect.to, (targets) => {
                return applySequentially(
                    state,
                    targets.map((target): ((s: GameState) => ApplyResult) => {
                        if (target.kind === "player") return (s) => damagePlayer(s, target.id, ctx.sourceSnapshot, a.value, false);
                        if (target.kind === "object") return (s) => damageObject(s, target.id, ctx.sourceSnapshot, a.value, false);
                        return () => fail("Damage cannot be dealt to spells/abilities on the stack");
                    }),
                );
            });
        }
        case "draw": {
            const a = resolveAmount(state, ctx, effect.count);
            if (!a.ok) return a;
            return withTargets(state, ctx, effect.who, (targets) => {
                return applySequentially(
                    state,
                    targets.flatMap((target) => {
                        if (target.kind !== "player") return () => fail("Only players can draw cards");
                        return Array.from({ length: a.value }, () => (s) => drawCardResult(s, target.id));
                    }),
                );
            });
        }
        case "gainLife": {
            const a = resolveAmount(state, ctx, effect.amount);
            if (!a.ok) return a;
            return withTargets(state, ctx, effect.who, (targets) => {
                return applySequentially(
                    state,
                    targets.map((target) => {
                        if (target.kind !== "player") return () => fail("Only players can gain life");
                        return (s) => gainLife(s, target.id, a.value);
                    }),
                );
            });
        }
        case "loseLife": {
            const a = resolveAmount(state, ctx, effect.amount);
            if (!a.ok) return a;
            return withTargets(state, ctx, effect.who, (targets) => {
                return applySequentially(
                    state,
                    targets.map((target) => {
                        if (target.kind !== "player") return () => fail("Only players can lose life");
                        return (s) => loseLife(s, target.id, a.value);
                    }),
                );
            });
        }
        case "destroy": {
            return withTargets(state, ctx, effect.target, (targets) => {
                return applySequentially(
                    state,
                    targets.map((target) => {
                        if (target.kind === "object") return (s) => destroyPermanent(s, target.id, ctx.sourceSnapshot, ctx.sourceDescription);
                        return () => fail("Destroying non-permanents has not been implemented yet");
                    }),
                );
            });
        }
        case "addMana": {
            const a = resolveAmount(state, ctx, effect.amount);
            if (!a.ok) return a;

            let manaTypes: ManaType[] = [];
            if (effect.mana.kind === "bound") {
                const b = getChoiceBinding(ctx.bindings, effect.mana.name);
                if (!b.ok) return b;
                manaTypes = b.value.flatMap((c) => (c.kind === "mana" ? [c.mana] : []));
            } else {
                manaTypes = [effect.mana.type];
            }
            return applySequentially(
                state,
                manaTypes.map((manaType) => () => addManaEffect(state, ctx.controller, manaType, a.value)),
            );
        }
        case "discard": {
            const cards = getObjectIdsFromBinding(ctx.bindings, effect.cards.name);
            if (!cards.ok) return cards;
            const cause = `${ctx.controller}'s ${ctx.sourceSnapshot ? ctx.sourceSnapshot.chars.name : getCardName(state, ctx.source)}`;
            return applySequentially(
                state,
                cards.value.map((card) => (s) => discardCard(s, card, cause)),
            );
        }
        case "applyContinuousEffect": {
            let affects: Readonly<{ kind: "objects"; ids: ObjectId[] }> | ObjectMatch | PlayerMatch;
            if (effect.template.affects.kind === "target") {
                const targets = resolveEffectTargets(state, ctx, effect.template.affects.target);
                if (!targets.ok) return targets;
                affects = { kind: "objects", ids: targets.value.flatMap((t) => (t.kind === "object" ? t.id : [])) };
            } else {
                affects = effect.template.affects;
            }
            return addContinuousEffect(state, ctx, { ...effect.template, affects });
        }
        default:
            return assertNever(effect);
    }
}


//#region Helpers

export function resolvePlayers(state: GameState, ctx: EffectContext, ref: PlayerRef): PlayerId[] {
    if (ref === "controller") return [ctx.controller];
    if (ref === "owner") {
        const owner = state.objects[ctx.source]?.owner;
        return owner ? [owner] : [];
    }
    if (ref === "eachOpponent") return getRemainingPlayersInTurnOrder(state).filter((p) => p !== ctx.controller) as PlayerId[];
    return getRemainingPlayersInTurnOrder(state) as PlayerId[];
}

export function resolveEffectTargets(state: GameState, ctx: EffectContext, t: EffectTarget): Result<Target[]> {
    switch (t.kind) {
        case "target": {
            const targets = ctx.targets[t.spec];
            const legality = ctx.legalTargets[t.spec];
            if (!targets || !legality) return goodResult([]);
            return goodResult(targets.filter((_, i) => legality[i])); // illegal target: the effect does nothing
        }
        case "allTargets":
            return goodResult(
                ctx.targets.flatMap((spec, i) => {
                    const legality = ctx.legalTargets[i];
                    if (!legality) return [];
                    return spec.filter((_, j) => legality[j]);
                }),
            );
        case "self":
            return goodResult([{ kind: "object", id: ctx.source }]);
        case "player":
            return goodResult(resolvePlayers(state, ctx, t.who).map((id) => ({ kind: "player", id })));
        case "bound":
            return targetsFromBinding(ctx, t.name);

        default:
            return assertNever(t);
    }
}

function targetsFromBinding(ctx: EffectContext, name: string): Result<Target[]> {
    const choices = getChoiceBinding(ctx.bindings, name);
    if (!choices.ok) return choices;
    const targets: Target[] = [];
    for (const choice of choices.value) {
        if (choice.kind === "object") targets.push({ kind: "object", id: choice.id });
        else if (choice.kind === "player") targets.push({ kind: "player", id: choice.id });
    }
    return goodResult(targets);
}

function withTargets(state: GameState, ctx: EffectContext, t: EffectTarget, run: (targets: readonly Target[]) => ApplyResult): ApplyResult {
    const targets = resolveEffectTargets(state, ctx, t);
    return targets.ok ? run(targets.value) : fail(targets.error);
}

//#endregion