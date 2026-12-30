import { applySequentially, badResult, fail, goodResult, ok, type ApplyResult, type Result } from "../core/result";
import { assertNever, omitUndefined, withEntry } from "../core/util";
import { getChoiceBinding, getObjectIdsFromBinding, type Bindings } from "../model/bindings";
import { getCardName, hasPermanentType, snapshotObject } from "../model/characteristics";
import type { ResolvedAppliedEffect } from "../model/continuous";
import type { EffectContext, EffectTarget, PlayerRef, PrimitiveEffect, PrimitiveEffectOperation, PrimitiveEffectProposal } from "../model/effects";
import type { ProposedEvent } from "../model/events";
import type { PlayerId } from "../model/ids";
import type { ManaType } from "../model/mana";
import { getRemainingPlayersInTurnOrder, type GameState, type Target } from "../model/state";
import { resolveAmount } from "./conditions";
import { addContinuousEffect } from "./continuousEffects";
import { addManaEffect, damageObject, damagePlayer, gainLife, loseLife } from "./primitives";
import { createDelayedTrigger, createReflexiveTrigger } from "./triggers";
import { changeZone } from "./zoneChange";

export function preparePrimitiveEffect(state: GameState, ctx: EffectContext, effect: PrimitiveEffect): Result<PrimitiveEffectProposal[]> {
    switch (effect.kind) {
        case "damage": {
            const a = resolveAmount(state, ctx, effect.amount);
            if (!a.ok) return a;
            return withTargets(state, ctx, effect.to, (targets) => {
                const proposed: PrimitiveEffectProposal[] = [];
                for (const target of targets) {
                    if (target.kind === "player")
                        proposed.push({ kind: "proposed", event: { kind: "damagePlayer", source: ctx.sourceSnapshot, amount: a.value, target: target.id, isCombatDamage: false } });
                    else if (target.kind === "object") {
                        const snapshot = snapshotObject(state, target.id);
                        if (!snapshot) continue;
                        proposed.push({ kind: "proposed", event: { kind: "damageObject", source: ctx.sourceSnapshot, amount: a.value, target: snapshot, isCombatDamage: false } });
                    } else return fail("Damage cannot be dealt to spells/abilities on the stack");
                }
                return goodResult(proposed);
            });
        }
        case "draw": {
            const a = resolveAmount(state, ctx, effect.count);
            if (!a.ok) return a;
            return withTargets(state, ctx, effect.who, (targets) => {
                const proposed: PrimitiveEffectProposal[] = [];
                for (const target of targets) {
                    if (target.kind !== "player") return fail("Only players can draw cards");
                    for (let i = 0; i < a.value; i++) proposed.push({ kind: "proposed", event: { kind: "draw", player: target.id } });
                }
                return goodResult(proposed);
            });
        }
        case "gainLife": {
            const a = resolveAmount(state, ctx, effect.amount);
            if (!a.ok) return a;
            return withTargets(state, ctx, effect.who, (targets) => {
                const proposed: PrimitiveEffectProposal[] = [];
                for (const target of targets) {
                    if (target.kind !== "player") return fail("Only players can gain life");
                    proposed.push({ kind: "proposed", event: { kind: "gainLife", who: target.id, amount: a.value, source: ctx.sourceSnapshot } });
                }
                return goodResult(proposed);
            });
        }
        case "loseLife": {
            const a = resolveAmount(state, ctx, effect.amount);
            if (!a.ok) return a;
            return withTargets(state, ctx, effect.who, (targets) => {
                const proposed: PrimitiveEffectProposal[] = [];
                for (const target of targets) {
                    if (target.kind !== "player") return fail("Only players can lose life");
                    proposed.push({ kind: "proposed", event: { kind: "loseLife", who: target.id, amount: a.value, source: ctx.sourceSnapshot } });
                }
                return goodResult(proposed);
            });
        }
        case "payLife": {
            const a = resolveAmount(state, ctx, effect.amount);
            if (!a.ok) return a;
            const proposed: PrimitiveEffectProposal = { kind: "proposed", event: { kind: "loseLife", amount: a.value, who: ctx.controller, source: ctx.sourceSnapshot, payingCost: true } };
            return goodResult([proposed]);
        }
        case "destroy": {
            return withTargets(state, ctx, effect.target, (targets) => {
                const proposed: PrimitiveEffectProposal[] = [];
                for (const target of targets) {
                    if (target.kind === "object") {
                        const obj = state.objects[target.id];
                        if (!obj) continue;
                        proposed.push({
                            kind: "proposed",
                            event: { kind: "zoneChange", object: target.id, from: "battlefield", to: "graveyard", cause: { kind: "destroy", source: ctx.sourceDescription } },
                        });
                    } else return fail("Destroying non-permanents has not been implemented yet");
                }
                return goodResult(proposed);
            });
        }
        case "sacrifice": {
            return withTargets(state, ctx, effect.target, (targets) => {
                const proposed: PrimitiveEffectProposal[] = [];
                for (const target of targets) {
                    if (target.kind === "object") {
                        const obj = state.objects[target.id];
                        if (!obj) continue;
                        proposed.push({
                            kind: "proposed",
                            event: { kind: "zoneChange", object: target.id, from: "battlefield", to: "graveyard", cause: { kind: "sacrifice", source: ctx.sourceDescription } },
                        });
                    } else return fail("Only permanents can be sacrificed");
                }
                return goodResult(proposed);
            });
        }
        case "exile": {
            return withTargets(state, ctx, effect.target, (targets) => {
                const proposed: PrimitiveEffectProposal[] = [];
                for (const target of targets) {
                    if (target.kind === "object") {
                        const obj = state.objects[target.id];
                        if (!obj) continue;
                        proposed.push({
                            kind: "proposed",
                            event: { kind: "zoneChange", object: target.id, from: obj.zone, to: "exile", cause: { kind: "effect" } },
                        });
                    } else return fail("Only permanents can be exiled");
                }
                return goodResult(proposed);
            });
        }
        case "moveToBattlefield": {
            return withTargets(state, ctx, effect.target, (targets) => {
                const proposed: PrimitiveEffectProposal[] = [];
                for (const target of targets) {
                    if (target.kind === "object") {
                        const obj = state.objects[target.id];
                        if (!obj) continue;
                        if (!hasPermanentType(state, target.id)) return fail("Only permanents can be put on the battlefield");
                        proposed.push({
                            kind: "proposed",
                            event: { kind: "zoneChange", object: target.id, from: obj.zone, to: "battlefield", cause: { kind: "effect" } },
                        });
                    } else return fail("Only permanents can be put on the battlefield");
                }
                return goodResult(proposed);
            });
        }
        case "moveToHand": {
            return withTargets(state, ctx, effect.target, (targets) => {
                const proposed: PrimitiveEffectProposal[] = [];
                for (const target of targets) {
                    if (target.kind == "object") {
                        const obj = state.objects[target.id];
                        if (!obj) continue;
                        proposed.push({
                            kind: "proposed",
                            event: { kind: "zoneChange", object: target.id, from: obj.zone, to: "hand", cause: { kind: "effect" } },
                        });
                    } else if (target.kind === "stackEntry") {
                        return fail("Returning spells on the stack to hand has not been implemented yet");
                    } else {
                        return fail("Only cards can be put in hand");
                    }
                }
                return goodResult(proposed);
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
            const proposal: PrimitiveEffectProposal = { kind: "inline", operation: { kind: "addMana", mana: manaTypes.map((manaType) => ({ type: manaType, amount: a.value })) } };
            return goodResult([proposal]);
        }
        case "discard": {
            const cards = getObjectIdsFromBinding(ctx.bindings, effect.cards.name);
            if (!cards.ok) return cards;
            return goodResult(
                cards.value.map((card) => ({
                    kind: "proposed",
                    event: {
                        kind: "zoneChange",
                        object: card,
                        from: "hand",
                        to: "graveyard",
                        cause: { kind: "discard", source: `${ctx.controller}'s ${ctx.sourceSnapshot ? ctx.sourceSnapshot.chars.name : getCardName(state, ctx.source)}` },
                    },
                })),
            );
        }
        case "applyContinuousEffect": {
            const { template } = effect;
            const { affects } = template;
            const propose = (resolved: ResolvedAppliedEffect["affects"]): PrimitiveEffectProposal[] => [
                { kind: "inline", operation: { kind: "applyContinuousEffect", template: { ...template, affects: resolved } } },
            ];

            if (affects.kind !== "target") return goodResult(propose(affects));
            return withTargets(state, ctx, affects.target, (targets) => goodResult(propose({ kind: "objects", ids: targets.flatMap((t) => (t.kind === "object" ? [t.id] : [])) })));
        }
        case "createDelayedTrigger": {
            let delayedBindings: Bindings = {};
            for (const [name, target] of Object.entries(effect.capture ?? {})) {
                const targets = resolveEffectTargets(state, ctx, target);
                if (!targets.ok) return targets;
                delayedBindings = withEntry(delayedBindings, name, targets.value);
            }
            const usesLeft = effect.uses ? (effect.uses === "unlimited" ? null : effect.uses) : 1;
            const op: PrimitiveEffectOperation = { kind: "createDelayedTrigger", template: effect.template, bindings: delayedBindings, usesLeft };
            const proposal: PrimitiveEffectProposal = { kind: "inline", operation: { ...op, ...omitUndefined({ until: effect.until }) } };
            return goodResult([proposal]);
        }
        case "createReflexiveTrigger": {
            let delayedBindings: Bindings = {};
            for (const [name, target] of Object.entries(effect.capture ?? {})) {
                const targets = resolveEffectTargets(state, ctx, target);
                if (!targets.ok) return targets;
                delayedBindings = withEntry(delayedBindings, name, targets.value);
            }
            const op: PrimitiveEffectOperation = { kind: "createReflexiveTrigger", template: effect.template, bindings: delayedBindings };
            const proposal: PrimitiveEffectProposal = { kind: "inline", operation: op };
            return goodResult([proposal]);
        }
        default:
            return assertNever(effect);
    }
}

export function executeInlineOperation(state: GameState, ctx: EffectContext, operation: PrimitiveEffectOperation): ApplyResult {
    switch (operation.kind) {
        case "addMana":
            return applySequentially(
                state,
                operation.mana.map((mana) => (currentState) => addManaEffect(currentState, ctx.controller, mana.type, mana.amount)),
            );
        case "applyContinuousEffect":
            return addContinuousEffect(state, ctx, operation.template);
        case "createDelayedTrigger":
            return createDelayedTrigger(state, ctx, operation);
        case "createReflexiveTrigger":
            return createReflexiveTrigger(state, ctx, operation);
        default:
            return assertNever(operation);
    }
}

export function executeFinalProposedEvent(state: GameState, event: ProposedEvent): ApplyResult {
    switch (event.kind) {
        case "draw":
            return fail("Draw events should always be replaced with zone change events");
        case "zoneChange": {
            const moved = changeZone(state, event);
            return moved ? ok(moved.state, moved.events) : ok(state, []);
        }
        case "damageObject":
            return damageObject(state, event.target.id, event.source, event.amount, event.isCombatDamage);
        case "damagePlayer":
            return damagePlayer(state, event.target, event.source, event.amount, event.isCombatDamage);
        case "gainLife":
            return gainLife(state, event.who, event.amount);
        case "loseLife":
            return loseLife(state, event.who, event.amount);
        default:
            return assertNever(event);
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

function withTargets(state: GameState, ctx: EffectContext, t: EffectTarget, run: (targets: readonly Target[]) => Result<PrimitiveEffectProposal[]>): Result<PrimitiveEffectProposal[]> {
    const targets = resolveEffectTargets(state, ctx, t);
    return targets.ok ? run(targets.value) : badResult(targets.error);
}

//#endregion
