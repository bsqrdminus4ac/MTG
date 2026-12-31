import { goodResult, type Result } from "../core/result";
import { assertNever } from "../core/util";
import { getChoiceBinding } from "./bindings";
import type { EffectContext, EffectTarget, PlayerRef } from "./effects";
import type { PlayerId } from "./ids";
import { getRemainingPlayersInTurnOrder, type GameState, type Target } from "./state";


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
                })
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

export function resolvePlayers(state: GameState, ctx: EffectContext, ref: PlayerRef): PlayerId[] {
    if (ref === "controller") return [ctx.controller];
    if (ref === "owner") {
        const owner = state.objects[ctx.source]?.owner;
        return owner ? [owner] : [];
    }
    if (ref === "eachOpponent") return getRemainingPlayersInTurnOrder(state).filter((p) => p !== ctx.controller) as PlayerId[];
    return getRemainingPlayersInTurnOrder(state) as PlayerId[];
}

export function targetsFromBinding(ctx: EffectContext, name: string): Result<Target[]> {
    const choices = getChoiceBinding(ctx.bindings, name);
    if (!choices.ok) return choices;
    const targets: Target[] = [];
    for (const choice of choices.value) {
        if (choice.kind === "object") targets.push({ kind: "object", id: choice.id });
        else if (choice.kind === "player") targets.push({ kind: "player", id: choice.id });
    }
    return goodResult(targets);
}

