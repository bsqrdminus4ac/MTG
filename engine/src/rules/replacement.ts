import { isTrue } from "../core/result";
import { assertNever } from "../core/util";
import { getAllAbilities } from "../model/characteristics";
import type { ReplacementData } from "../model/continuous";
import { evalProposedEventPredicate } from "../model/evalPredicates";
import type { ProposedEvent } from "../model/events";
import type { ObjectId, PlayerId } from "../model/ids";
import { zoneChangeSubjectSnapshot } from "../model/replacement";
import type { GameState } from "../model/state";
import { getActiveRulesModifications, rulesModAffectsObject, rulesModAffectsPlayer, rulesModRefKey } from "./rulesModifications";

export function getActiveReplacements(state: GameState): ReplacementData[] | undefined {
    return getActiveRulesModifications(state)
        .get("replace")
        ?.filter((mod): mod is ReplacementData => mod.modification.kind === "replace");
}

export function replacementsAffectingEvent(state: GameState, event: ProposedEvent): [ReplacementData[], ReplacementData[]] {
    const affectedId = affectedOf(event);
    if (!affectedId) return [[], []];

    let allStatic = getActiveReplacements(state) ?? [];
    let allSelf: ReplacementData[] = [];

    // For zone change events, we also need to check the abilities of the object being moved, since those can create replacement effects for themselves that are not yet part of the global rules modifications (since they are not on the battlefield yet).
    if (event.kind === "zoneChange") {
        const objId = event.object;
        const objAbilities = getAllAbilities(state, objId);
        for (const ability of objAbilities) {
            if (ability.ability.kind !== "static") continue;
            if (ability.ability.effect.affects.kind !== "self") continue;
            for (const [i, modification] of ability.ability.effect.modifications.entries()) {
                if (modification.kind === "replace") {
                    const snapshot = zoneChangeSubjectSnapshot(state, event);
                    if (!snapshot) continue;
                    allSelf.push({
                        key: rulesModRefKey(objId, ability.ref, i),
                        source: objId,
                        sourceName: snapshot.chars.name,
                        controller: snapshot.controller,
                        affects: ability.ability.effect.affects,
                        modification,
                        modIndex: i,
                        timestamp: snapshot.timestamp,
                        sourceSnapshot: snapshot,
                    });
                }
            }
        }
    }

    const enteringSnapshot = event.kind === "zoneChange" && event.to === "battlefield" ? zoneChangeSubjectSnapshot(state, event) : undefined;

    const affectsEvent = (modData: ReplacementData) => {
        if (modData.modification.kind !== "replace") return false;
        if (
            (affectedId.kind === "object" && rulesModAffectsObject(state, affectedId.id, modData, enteringSnapshot)) ||
            (affectedId.kind === "player" && rulesModAffectsPlayer(state, affectedId.id, modData))
        ) {
            const scope = { source: modData.source, controller: modData.controller, bindings: {} };
            if (isTrue(evalProposedEventPredicate(state, scope, event, modData.modification.when))) {
                return true;
            }
        }
        return false;
    };

    return [allSelf.filter(affectsEvent), allStatic.filter(affectsEvent)];
}

export function affectedOf(event: ProposedEvent): { kind: "object"; id: ObjectId } | { kind: "player"; id: PlayerId } | null {
    switch (event.kind) {
        case "zoneChange":
            return { kind: "object", id: event.object };
        case "draw":
            return { kind: "player", id: event.player };
        case "damageObject":
            return { kind: "object", id: event.target.id };
        case "damagePlayer":
            return { kind: "player", id: event.target };
        case "gainLife":
            return { kind: "player", id: event.who };
        case "loseLife":
            return { kind: "player", id: event.who };
        default:
            return assertNever(event);
    }
}

export function choosingPlayer(state: GameState, event: ProposedEvent): PlayerId | null {
    switch (event.kind) {
        case "zoneChange":
            if (event.to === "battlefield") {
                return state.objects[event.object]?.controller ?? null;
            } else {
                return state.objects[event.object]?.owner ?? null;
            }
        case "draw":
            return event.player;
        case "damageObject":
            return event.target.controller;
        case "damagePlayer":
            return event.target;
        case "gainLife":
        case "loseLife":
            return event.who;
        default:
            return assertNever(event);
    }
}
