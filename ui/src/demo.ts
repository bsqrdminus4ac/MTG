import { changeZone, createGame, moveObject, playerId, proposeZoneChangeForDraw, withPriorityDecision, type CardDefId, type GameState, type PlayerId } from "@mtg/engine";

import {
    ALL_DEFINITIONS,
    altar,
    arcaneElf,
    bear,
    bloodIdol,
    bolt,
    cask,
    clockworkScribe,
    confluence,
    discardLife,
    drake,
    dustyFilter,
    emberPriest,
    forest,
    giantGrowth,
    gloriousAnthem,
    grove,
    infusion,
    island,
    llanowar,
    manaBargain,
    medallion,
    mountain,
    overgrownTomb,
    painfulPeak,
    pitchBolt,
    plains,
    pyroAdept,
    reclamation,
    sacOutlet,
    scrapIdol,
    scrapShooter,
    skeins,
    swamp,
    taxSphere,
    tollBooth,
    treasureChest,
    visionarySprite,
    wingSplicer,
} from "@mtg/definitions";

export const ALICE = playerId("Alice");
export const BOB = playerId("Bob");

/** Three repeats of a 7-card cycle plus an Overgrown Tomb. The last card is the top of the library. */
const CYCLE = [forest, bear, mountain, bolt, discardLife, drake, skeins];
const deck = (): CardDefId[] => [...Array.from({ length: 3 }, () => CYCLE.map((c) => c.id)).flat(), overgrownTomb.id];

function drawCardForGameStart(state: GameState, player: PlayerId): GameState {
    const event = proposeZoneChangeForDraw(state, { kind: "draw", player });
    if (!event.success) throw new Error("Unable to draw card");
    const moveResult = changeZone(state, event.event);
    if (!moveResult) throw new Error("Unable to draw card");
    return moveResult.state;
}

/** Two players, unshuffled 22-card decks, and a 7-card hand each. */
export function newDemoGame(): GameState {
    let state = createGame(ALL_DEFINITIONS, [
        { id: ALICE, deck: deck() },
        { id: BOB, deck: deck() },
    ]);
    for (const player of [ALICE, BOB]) {
        for (let i = 0; i < 7; i++) {
            state = drawCardForGameStart(state, player);
        }
    }
    // Drawing happened outside the engine's turn flow, so ask the opening question again.
    return withPriorityDecision(state);
}

/** A fixed activation-testing scenario with all activation cards on the battlefield. */
export function activationTestGame(): GameState {
    const permanents = [
        { player: ALICE, cards: [pyroAdept, clockworkScribe, arcaneElf, scrapIdol, treasureChest, dustyFilter, grove] },
        { player: BOB, cards: [scrapShooter, treasureChest, painfulPeak, dustyFilter] },
    ] as const;
    let state = createGame(
        ALL_DEFINITIONS,
        permanents.map(({ player, cards }) => ({
            id: player,
            deck: cards.map((card) => card.id),
        })),
    );

    for (const { player, cards } of permanents) {
        for (const card of cards) {
            const cardInLibrary = state.players[player]?.library.find((id) => state.objects[id]?.definitionId === card.id);
            if (cardInLibrary === undefined) throw new Error(`Missing ${card.name} in ${player}'s library`);
            const moved = moveObject(state, cardInLibrary, "battlefield", { kind: "effect" });
            if (!moved) throw new Error(`Unable to move ${card.name} to the battlefield`);
            state = moved.state;
        }
    }

    state = {
        ...state,
        turn: { number: 2, activePlayer: ALICE, step: "precombatMain" },
        priority: { holder: ALICE, consecutivePasses: 0 },
    };
    return withPriorityDecision(state);
}

/** A mixed-card scenario for entering-the-battlefield and dies-trigger testing. */
export function triggeredAbilityTestGame(): GameState {
    const decks = [
        {
            player: ALICE,
            cards: [mountain, forest, island, reclamation, bear, visionarySprite, bolt, drake, bear, bolt, drake, bear, visionarySprite, cask, emberPriest],
            battlefield: [forest, island, mountain, reclamation, cask],
        },
        {
            player: BOB,
            cards: [forest, mountain, bear, bolt, drake, bear, bolt, drake, bear, bolt, drake, bear, cask],
            battlefield: [forest, mountain, cask],
        },
    ] as const;
    let state = createGame(
        ALL_DEFINITIONS,
        decks.map(({ player, cards }) => ({
            id: player,
            deck: cards.map((card) => card.id),
        })),
    );

    for (const { player, battlefield } of decks) {
        for (const card of battlefield) {
            const cardInLibrary = state.players[player]?.library.find((id) => state.objects[id]?.definitionId === card.id);
            if (cardInLibrary === undefined) throw new Error(`Missing ${card.name} in ${player}'s library`);
            const moved = moveObject(state, cardInLibrary, "battlefield", { kind: "effect" });
            if (!moved) throw new Error(`Unable to move ${card.name} to the battlefield`);
            state = moved.state;
        }
    }

    for (const player of [ALICE, BOB]) {
        for (let i = 0; i < 5; i++) {
            state = drawCardForGameStart(state, player);
        }
    }

    state = {
        ...state,
        turn: { number: 2, activePlayer: ALICE, step: "precombatMain" },
        priority: { holder: ALICE, consecutivePasses: 0 },
    };
    return withPriorityDecision(state);
}

/** A mixed-card scenario for continuous-effect testing. */
export function continuousAbilityTestGame(): GameState {
    const players = [
        {
            player: ALICE,
            cards: [plains, forest, island, mountain, gloriousAnthem, wingSplicer, bear, giantGrowth, bolt, drake, discardLife, skeins, reclamation],
            battlefield: [plains, forest, island, mountain, gloriousAnthem, wingSplicer, bear],
            hand: [giantGrowth, bolt, drake],
        },
        {
            player: BOB,
            cards: [forest, swamp, island, mountain, llanowar, bear, infusion, bolt, drake, reclamation, cask, skeins],
            battlefield: [forest, swamp, island, mountain, llanowar, bear],
            hand: [infusion, bolt, drake],
        },
    ] as const;
    let state = createGame(
        ALL_DEFINITIONS,
        players.map(({ player, cards }) => ({
            id: player,
            deck: cards.map((card) => card.id),
        })),
    );

    for (const { player, battlefield, hand } of players) {
        for (const [cards, zone] of [
            [battlefield, "battlefield"],
            [hand, "hand"],
        ] as const) {
            for (const card of cards) {
                const cardInLibrary = state.players[player]?.library.find((id) => state.objects[id]?.definitionId === card.id);
                if (cardInLibrary === undefined) throw new Error(`Missing ${card.name} in ${player}'s library`);
                const moved = moveObject(state, cardInLibrary, zone, { kind: "effect" });
                if (!moved) throw new Error(`Unable to move ${card.name} to ${zone}`);
                state = moved.state;
            }
        }
    }

    state = {
        ...state,
        turn: { number: 2, activePlayer: ALICE, step: "precombatMain" },
        priority: { holder: ALICE, consecutivePasses: 0 },
    };
    return withPriorityDecision(state);
}

/** A two-player scenario for testing spell and activated-ability cost modifications. */
export function costTestGame(): GameState {
    const players = [
        {
            player: ALICE,
            cards: [plains, forest, island, confluence, medallion, bloodIdol, tollBooth, sacOutlet, altar, bear, manaBargain, taxSphere, pitchBolt, bear, drake, bolt],
            battlefield: [plains, forest, island, confluence, medallion, bloodIdol, tollBooth, sacOutlet, altar, bear],
            hand: [manaBargain, taxSphere, pitchBolt, bear],
        },
        {
            player: BOB,
            cards: [plains, island, forest, confluence, taxSphere, tollBooth, sacOutlet, altar, bear, manaBargain, medallion, bloodIdol, pitchBolt, bear, drake, bolt],
            battlefield: [plains, island, forest, confluence, taxSphere, tollBooth, sacOutlet, altar, bear],
            hand: [manaBargain, medallion, bloodIdol, pitchBolt, bear],
        },
    ] as const;
    let state = createGame(
        ALL_DEFINITIONS,
        players.map(({ player, cards }) => ({
            id: player,
            deck: cards.map((card) => card.id),
        })),
    );

    for (const { player, battlefield, hand } of players) {
        for (const [cards, zone] of [
            [battlefield, "battlefield"],
            [hand, "hand"],
        ] as const) {
            for (const card of cards) {
                const cardInLibrary = state.players[player]?.library.find((id) => state.objects[id]?.definitionId === card.id);
                if (cardInLibrary === undefined) throw new Error(`Missing ${card.name} in ${player}'s library`);
                const moved = moveObject(state, cardInLibrary, zone, { kind: "effect" });
                if (!moved) throw new Error(`Unable to move ${card.name} to ${zone}`);
                state = moved.state;
            }
        }
    }

    state = {
        ...state,
        turn: { number: 2, activePlayer: ALICE, step: "precombatMain" },
        priority: { holder: ALICE, consecutivePasses: 0 },
    };
    return withPriorityDecision(state);
}
