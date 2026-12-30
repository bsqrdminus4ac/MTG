import { anyTarget, permanentOfType, YOU, type CardDefinition } from "@mtg/engine";
import { creaturesYouControl, thisEntersTheBattlefield, triggered, whenThisDies } from "../builders/abilities";
import { creature, enchantment, instant, noncreatureArtifact } from "../builders/defineCard";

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

export const echoScholar = creature({
    name: "Echo Scholar",
    cost: "2U",
    power: 2,
    toughness: 2,
    abilities: [
        {
            kind: "triggered",
            trigger: { event: "spellCast", when: { kind: "spellCast", by: { kind: "you" } }, nth: { op: "==", value: 2 } },
            effects: [{ kind: "draw", who: YOU, count: 1 }],
            triggerableZones: ["battlefield"],
            text: "Whenever you cast your second spell each turn, draw a card.",
        },
    ],
});

export const shrine = enchantment({
    name: "Welcoming Shrine",
    cost: "W",
    abilities: [
        {
            kind: "triggered",
            trigger: { event: "cardMoved", when: { kind: "cardMoved", to: "battlefield", object: creaturesYouControl() } },
            triggerableZones: ["battlefield"],
            effects: [{ kind: "gainLife", who: YOU, amount: 1 }],
            limitPerTurn: 1,
            text: "Whenever a creature you control enters, you gain 1 life. This ability triggers only once each turn.",
        },
    ],
});

export const chainBolt = instant({
    name: "Chain Bolt",
    cost: "1R",
    abilities: [
        {
            kind: "spell",
            targets: [{ filter: anyTarget(), minCount: 1, maxCount: 1 }],
            effects: [
                {
                    kind: "if",
                    condition: { kind: "numMatchingEventsThisTurn", matching: { kind: "spellCast", by: { kind: "you" } }, op: ">=", num: 2 },
                    then: [
                        {
                            kind: "damage",
                            amount: 4,
                            to: { kind: "target", spec: 0 },
                        },
                    ],
                    else: [
                        {
                            kind: "damage",
                            amount: 2,
                            to: { kind: "target", spec: 0 },
                        },
                    ],
                },
            ],
            text: "<this> deals 2 damage to any target. If you've cast two or more spells this turn, <this> deals 4 damage instead",
        },
    ],
});

export const emberPriest = creature({
    name: "Ember Priest",
    cost: "2R",
    power: 2,
    toughness: 2,
    abilities: [
        {
            kind: "triggered",
            trigger: thisEntersTheBattlefield(),
            effects: [
                { kind: "askYesNo", who: YOU, bindAs: "optional", prompt: "Sacrifice another creature?" },
                {
                    kind: "if",
                    condition: { kind: "flag", name: "optional" },
                    then: [
                        { kind: "choose", from: { kind: "permanents", filter: creaturesYouControl(true) }, chooser: YOU, min: 1, max: 1, bindAs: "toSac", prompt: "Choose a creature to sacrifice." },
                        { kind: "sacrifice", target: { kind: "bound", name: "toSac" } },
                        {
                            kind: "if",
                            condition: { kind: "flag", name: "optional" },
                            then: [
                                {
                                    kind: "createReflexiveTrigger",
                                    template: {
                                        trigger: "reflexive",
                                        targets: [{ filter: anyTarget(), minCount: 1, maxCount: 1 }],
                                        effects: [{ kind: "damage", amount: 3, to: { kind: "target", spec: 0 } }],
                                        text: "<this> deals 3 damage to any target.",
                                    },
                                },
                            ],
                        },
                    ],
                },
            ],
            triggerableZones: ["battlefield"],
            text: "When <this> enters, you may sacrifice another creature. When you do, <this> deals 3 damage to any target.",
        },
    ],
});

export const TRIGGER_TEST_CARDS: readonly CardDefinition[] = [
    visionarySprite,
    reclamation,
    cask,
    slowInsight,
    eveningMeal,
    reapersTally,
    briefExile,
    recklessSurge,
    lastWords,
    echoScholar,
    shrine,
    chainBolt,
    emberPriest,
];
