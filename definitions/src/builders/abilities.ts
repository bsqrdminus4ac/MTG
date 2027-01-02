import {
    COLORS,
    omitUndefined,
    parseCost,
    YOU,
    type Ability,
    type AbilityOfKind,
    type Amount,
    type AsEntersEffect,
    type BindingRef,
    type Condition,
    type CostComponent,
    type Effect,
    type EventBindingNames,
    type EventPredicate,
    type EventTrigger,
    type Keyword,
    type ManaCost,
    type ManaType,
    type ObjectPredicate,
    type PlayerMatch,
    type RulesModification,
    type StaticEffect,
    type Step,
    type TargetSpec,
    type Zone,
} from "@mtg/engine";

export const fromEvent = <K extends keyof EventBindingNames>(_event: K, name: EventBindingNames[K]): BindingRef => ({ kind: "bound", name });

export const tapThis: CostComponent = { kind: "tapSelf" };
export const sacrificeThis: CostComponent = { kind: "sacrificeSelf" };

export const tapForMana = (mana: ManaType): Ability => ({
    kind: "activated",
    cost: [tapThis],
    isManaAbility: true,
    targets: [],
    effects: [{ kind: "addMana", mana: { kind: "mana", type: mana }, amount: 1 }],
    activateableZones: ["battlefield"],
    timingRestriction: "instantSpeed",
    text: `Tap: Add ${mana}.`,
});

export const manaOfAnyColor = (includeColorless?: boolean): ManaType[] => (includeColorless ? [...COLORS, "C"] : [...COLORS]);

export const drawCards = (amount: number): Effect => ({ kind: "draw", count: amount, who: { kind: "player", who: "controller" } });

export const triggered = (a: { trigger: EventTrigger; effects: Effect[]; targets?: TargetSpec[]; triggerableZones?: Zone[]; text: string }): Ability => ({
    kind: "triggered",
    trigger: a.trigger,
    effects: a.effects,
    targets: a.targets ?? [],
    triggerableZones: a.triggerableZones ?? ["battlefield"],
    text: a.text,
});

export const staticAbility = (a: { effect: StaticEffect; activeZones?: Zone[] | "all"; text: string }): Ability => ({
    kind: "static",
    effect: a.effect,
    activeZones: a.activeZones ?? ["battlefield"],
    text: a.text,
});

export const thisEntersTheBattlefield = (interveningIf?: Condition): EventTrigger =>
    interveningIf
        ? {
              event: "cardMoved",
              when: {
                  kind: "cardMoved",
                  object: { kind: "isSource" },
                  to: "battlefield",
              },
              interveningIf,
          }
        : {
              event: "cardMoved",
              when: {
                  kind: "cardMoved",
                  object: { kind: "isSource" },
                  to: "battlefield",
              },
          };

export const atBeginningOfStep = (which: "your" | "any", step: Step): EventPredicate => ({
    kind: "stepStarted",
    step,
    player: which === "your" ? { kind: "you" } : { kind: "anyPlayer" },
});

export const discardThenGainLife = (): Ability => ({
    kind: "spell",
    targets: [{ filter: { kind: "player", filter: { kind: "anyPlayer" } }, minCount: 1, maxCount: 1 }],
    effects: [
        {
            kind: "choose",
            chooser: { kind: "target", spec: 0 },
            from: { kind: "hand", of: { kind: "target", spec: 0 } },
            min: 0,
            max: 10,
            bindAs: "cardsToDiscard",
            prompt: "Discard any number of cards (the caster gains 1 life for each)",
        },
        { kind: "discard", cards: { kind: "bound", name: "cardsToDiscard" } },
        { kind: "gainLife", who: YOU, amount: { kind: "bound", name: "cardsToDiscard" } },
    ],
    text: "Target player discards any number of cards. You gain 1 life for each card discarded this way.",
});

export const eachPlayerDiscards = (amount: number): Ability => ({
    kind: "spell",
    targets: [],
    effects: [
        {
            kind: "forEach",
            over: { kind: "player", who: "eachPlayer" },
            as: "p",
            body: [
                {
                    kind: "choose",
                    bindAs: "picked",
                    prompt: "Discard a card",
                    chooser: { kind: "bound", name: "p" },
                    from: { kind: "hand", of: { kind: "bound", name: "p" } },
                    max: amount,
                    min: amount,
                },
                { kind: "discard", cards: { kind: "bound", name: "picked" } },
            ],
        },
    ],
    text: "Each player discards a card.",
});

export const anthem = (filter: ObjectPredicate, power: Amount, toughness: Amount, text: string) =>
    staticAbility({ effect: { affects: { kind: "matchingObjects", filter }, modifications: [{ kind: "modifyPT", power, toughness }] }, text });

export const grantKeyword = (filter: ObjectPredicate, keywords: Keyword[], text: string) =>
    staticAbility({ effect: { affects: { kind: "matchingObjects", filter }, modifications: [{ kind: "addKeywords", keywords }] }, text });

export const thisGets = (power: Amount, toughness: Amount, text: string) => staticAbility({ effect: { affects: { kind: "self" }, modifications: [{ kind: "modifyPT", power, toughness }] }, text });

export const allCreatures = (): ObjectPredicate => ({
    kind: "all",
    of: [
        { kind: "inZone", zone: "battlefield" },
        { kind: "hasType", type: "Creature" },
    ],
});

export const creaturesYouControl = (excludeSource?: boolean): ObjectPredicate => ({
    kind: "all",
    of: [
        { kind: "inZone", zone: "battlefield" },
        { kind: "hasType", type: "Creature" },
        { kind: "controlledBy", who: "you" },
        ...(excludeSource ? [{ kind: "not", of: { kind: "isSource" } } as ObjectPredicate] : []),
    ],
});

export const whenThisDies = (): EventTrigger => ({ event: "cardMoved", when: { kind: "cardMoved", from: "battlefield", to: "graveyard", object: { kind: "isSource" } } });

export const affectsAllPlayers: PlayerMatch = { kind: "matchingPlayers", filter: { kind: "anyPlayer" } };
export const affectsYou: PlayerMatch = { kind: "matchingPlayers", filter: { kind: "you" } };

export const costsMore = (costOf: "spell" | "activated", amount: ManaCost | string, what?: ObjectPredicate, includeManaAbilities?: boolean, times?: Amount): RulesModification => ({
    kind: "modifyCost",
    costOf,
    increase: parseCost(amount),
    ...omitUndefined({ what, includeManaAbilities, times }),
});

export const costsLess = (costOf: "spell" | "activated", amount: ManaCost | string, what?: ObjectPredicate, includeManaAbilities?: boolean, times?: Amount): RulesModification => ({
    kind: "modifyCost",
    costOf,
    reduce: parseCost(amount),
    ...omitUndefined({ what, includeManaAbilities, times }),
});

export const payLifeOrEnterTapped = (amount: number): AsEntersEffect[] => {
    const tapped: AsEntersEffect = { kind: "enterWith", changes: { tapped: true } };
    return [
        {
            kind: "if",
            condition: { kind: "canPayLife", amount },
            then: [
                { kind: "askYesNo", who: YOU, prompt: `Pay ${amount} life?`, bindAs: "paid" },
                { kind: "if", condition: { kind: "flag", name: "paid" }, then: [{ kind: "payLife", amount }], else: [tapped] },
            ],
            else: [tapped],
        },
    ];
};

export const asThisEnters = (effects: AsEntersEffect[], fullText: string, replacementDescription: string): AbilityOfKind<"static"> => ({
    kind: "static",
    effect: {
        affects: { kind: "self" },
        modifications: [{ kind: "replace", when: { kind: "zoneChange", to: "battlefield" }, action: { kind: "asEnters", do: effects }, description: replacementDescription }],
    },
    activeZones: ["battlefield"],
    text: fullText,
});