import { goodResult, type Result } from "../../core/result";
import { assertNever } from "../../core/util";
import { getChoiceBinding } from "../bindings";
import type { EffectTarget, PlayerRef } from "../effects";
import type { PlayerId } from "../ids";
import { getRemainingPlayersInTurnOrder, type EvalScope, type GameState, type Target } from "../state";
import type { AmountScope } from "./amounts";

export function resolveEffectTargets(state: GameState, scope: AmountScope, t: EffectTarget): Result<Target[]> {
    switch (t.kind) {
        case "target": {
            const targets = scope.targets?.[t.spec];
            const legality = scope.legalTargets?.[t.spec];
            if (!targets || !legality) return goodResult([]);
            return goodResult(targets.filter((_, i) => legality[i])); // illegal target: the effect does nothing
        }
        case "allTargets":
            return goodResult(
                scope.targets
                    ? scope.targets.flatMap((spec, i) => {
                          const legality = scope.legalTargets?.[i];
                          if (!legality) return [];
                          return spec.filter((_, j) => legality[j]);
                      })
                    : [],
            );
        case "self":
            return goodResult([{ kind: "object", id: scope.source }]);
        case "player":
            return goodResult(resolvePlayers(state, scope, t.who).map((id) => ({ kind: "player", id })));
        case "bound":
            return targetsFromBinding(scope, t.name);

        default:
            return assertNever(t);
    }
}

export function resolvePlayers(state: GameState, scope: EvalScope, ref: PlayerRef): PlayerId[] {
    if (ref === "controller") return [scope.controller];
    if (ref === "owner") {
        const owner = state.objects[scope.source]?.owner;
        return owner ? [owner] : [];
    }
    if (ref === "eachOpponent") return getRemainingPlayersInTurnOrder(state).filter((p) => p !== scope.controller) as PlayerId[];
    return getRemainingPlayersInTurnOrder(state) as PlayerId[];
}

export function targetsFromBinding(scope: EvalScope, name: string): Result<Target[]> {
    const choices = getChoiceBinding(scope.bindings, name);
    if (!choices.ok) return choices;
    const targets: Target[] = [];
    for (const choice of choices.value) {
        if (choice.kind === "object") targets.push({ kind: "object", id: choice.id });
        else if (choice.kind === "player") targets.push({ kind: "player", id: choice.id });
    }
    return goodResult(targets);
}

