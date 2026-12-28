import { permanentOfType, YOU, type CardDefinition } from "@mtg/engine";
import { thisEntersTheBattlefield, triggered, whenThisDies } from "../builders/abilities";
import { creature, instant, noncreatureArtifact } from "../builders/defineCard";

export const visionarySprite: CardDefinition = creature({
    name: "Visionary Sprite",
    cost: { generic: 0, pips: ["U"] },
    power: 1,
    toughness: 1,
    subtypes: ["Faerie"],
    abilities: [
        { kind: "keyword", keyword: "flying" },
        triggered({
            trigger: thisEntersTheBattlefield(),
            effects: [{ kind: "draw", count: 1, who: { kind: "player", who: "controller" } }],
            text: "When <this> enters, draw a card.",
        }),
    ],
});

export const reclamation: CardDefinition = noncreatureArtifact({
    name: "Moldervine Reclamation",
    cost: { generic: 0, pips: ["G", "B"] },
    abilities: [
        triggered({
            trigger: {
                event: "cardMoved",
                when: {
                    kind: "cardMoved",
                    object: {
                        kind: "all",
                        of: [
                            { kind: "hasType", type: "Creature" },
                            { kind: "controlledBy", who: "you" },
                        ],
                    },
                    from: "battlefield",
                    to: "graveyard",
                },
            },
            effects: [
                { kind: "gainLife", who: { kind: "player", who: "controller" }, amount: 1 },
                { kind: "draw", count: 1, who: { kind: "player", who: "controller" } },
            ],
            text: "Whenever a creature you control dies, you gain 1 life and draw a card.",
        }),
    ],
});

export const cask: CardDefinition = creature({
    name: "Unstable Cask",
    cost: { generic: 1, pips: [] },
    power: 0,
    toughness: 1,
    abilities: [
        triggered({
            trigger: whenThisDies(),
            effects: [
                {
                    kind: "damage",
                    amount: 1,
                    to: { kind: "target", spec: 0 },
                },
                { kind: "damage", amount: 2, to: { kind: "target", spec: 1 } },
            ],
            targets: [
                {
                    minCount: 0,
                    maxCount: 1,
                    filter: {
                        kind: "object",
                        filter: {
                            kind: "all",
                            of: [
                                { kind: "hasType", type: "Creature" },
                                { kind: "inZone", zone: "battlefield" },
                            ],
                        },
                    },
                    targetName: "creatures",
                },
                { minCount: 0, maxCount: 1, filter: { kind: "player", filter: { kind: "anyPlayer" } }, targetName: "players" },
            ],
            text: "When <this> dies, it deals 1 damage to up to one target creature and 2 damage to up to one target player.",
        }),
    ],
});

export const slowInsight = instant({
    name: "Slow Insight",
    cost: "U",
    abilities: [
        {
            kind: "spell",
            effects: [
                {
                    kind: "createDelayedTrigger",
                    template: {
                        trigger: { event: "stepStarted", when: { kind: "stepStarted", step: "upkeep" } },
                        effects: [{ kind: "draw", who: YOU, count: 1 }],
                        text: "Draw a card at the beginning of the next upkeep.",
                    },
                },
            ],
            text: "Draw a card at the beginning of the next upkeep.",
        },
    ],
});

export const eveningMeal = instant({
    name: "Evening Meal",
    cost: "W",
    abilities: [
        {
            kind: "spell",
            effects: [
                {
                    kind: "createDelayedTrigger",
                    template: {
                        trigger: { event: "stepStarted", when: { kind: "stepStarted", step: "end" } },
                        effects: [{ kind: "gainLife", who: YOU, amount: 3 }],
                        text: "At the beginning of the next end step, you gain 3 life.",
                    },
                },
            ],
            text: "At the beginning of the next end step, you gain 3 life.",
        },
    ],
});

export const reapersTally = instant({
    name: "Reaper's Tally",
    cost: "1B",
    abilities: [
        {
            kind: "spell",
            targets: [{ filter: permanentOfType(["Creature"]), minCount: 1, maxCount: 1 }],
            effects: [
                { kind: "destroy", target: { kind: "target", spec: 0 } },
                {
                    kind: "createDelayedTrigger",
                    template: {
                        trigger: {
                            event: "cardMoved",
                            when: {
                                kind: "cardMoved",
                                object: {
                                    kind: "all",
                                    of: [{ kind: "hasType", type: "Creature" }],
                                },
                                from: "battlefield",
                                to: "graveyard",
                            },
                        },
                        effects: [{ kind: "draw", who: YOU, count: 1 }],
                        text: "Until end of turn, whenever a creature dies, draw a card.",
                    },
                    until: "untilEndOfTurn",
                    uses: "unlimited",
                },
            ],
            text: "Destroy target creature. Until end of turn, whenever a creature dies, draw a card.",
        },
    ],
});

export const briefExile = instant({
    name: "Brief Exile",
    cost: "1W",
    abilities: [
        {
            kind: "spell",
            targets: [{ filter: permanentOfType(["Creature"]), minCount: 1, maxCount: 1 }],
            effects: [
                { kind: "exile", target: { kind: "target", spec: 0 }, bindAs: "exiled" },
                {
                    kind: "createDelayedTrigger",
                    template: {
                        trigger: {
                            event: "stepStarted",
                            when: {
                                kind: "stepStarted",
                                step: "end",
                            },
                        },
                        effects: [{ kind: "moveToBattlefield", target: { kind: "bound", name: "exiled" } }],
                        text: "Return it to the battlefield under its owner's control at the beginning of the next end step.",
                    },
                },
            ],
            text: "Exile target creature. Return it to the battlefield under its owner's control at the beginning of the next end step.",
        },
    ],
});

export const recklessSurge = instant({
    name: "Reckless Surge",
    cost: "R",
    abilities: [
        {
            kind: "spell",
            targets: [{ filter: permanentOfType(["Creature"]), minCount: 1, maxCount: 1 }],
            effects: [
                {
                    kind: "applyContinuousEffect",
                    template: { affects: { kind: "target", target: { kind: "target", spec: 0 } }, duration: "untilEndOfTurn", modifications: [{ kind: "modifyPT", power: 3, toughness: 0 }] },
                },
                {
                    kind: "createDelayedTrigger",
                    capture: { buffed: { kind: "target", spec: 0 } },
                    template: {
                        trigger: {
                            event: "stepStarted",
                            when: {
                                kind: "stepStarted",
                                step: "end",
                            },
                        },
                        effects: [{ kind: "sacrifice", target: { kind: "bound", name: "buffed" } }],
                        text: "Sacrifice it at the beginning of the next end step.",
                    },
                },
            ],
            text: "Target creature gets +3/+0 until end of turn. Sacrifice it at the beginning of the next end step.",
        },
    ],
});

export const lastWords = instant({
    name: "Last Words",
    cost: "B",
    abilities: [
        {
            kind: "spell",
            targets: [{ filter: permanentOfType(["Creature"]), minCount: 1, maxCount: 1 }],
            effects: [
                {
                    kind: "createDelayedTrigger",
                    capture: { targeted: { kind: "target", spec: 0 } },
                    template: {
                        trigger: {
                            event: "cardMoved",
                            when: {
                                kind: "cardMoved",
                                from: "battlefield",
                                to: "graveyard",
                                object: { kind: "isBound", as: "targeted" },
                            },
                        },
                        effects: [{ kind: "draw", who: YOU, count: 2 }],
                        text: "When that creature dies this turn, draw two cards.",
                    },
                },
            ],
            text: "Choose target creature. When that creature dies this turn, draw two cards.",
        },
    ],
});

export const TRIGGER_TEST_CARDS: readonly CardDefinition[] = [visionarySprite, reclamation, cask, slowInsight, eveningMeal, reapersTally, briefExile, recklessSurge, lastWords];
