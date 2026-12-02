import { describe, it, expect } from 'vitest';
import {
  Game,
  GameElement,
  Player,
  Piece,
  Space,
  Action,
  actionStep,
  simultaneousActionStep,
  forEach,
  loop,
  type GameOptions,
  type ElementJSON,
} from '../engine/index.js';
import { createSnapshot, snapshotTree } from '../engine/utils/index.js';
import { MCTSBot } from './mcts-bot.js';

// A hidden element keeps its real id but drops `name` in the redacted view, so look it up by id.
function findById(json: ElementJSON, id: number): ElementJSON | undefined {
  if (json.id === id) return json;
  for (const child of json.children ?? []) {
    const found = findById(child, id);
    if (found) return found;
  }
  return undefined;
}

class SecretCard extends Piece<HiddenInfoGame> {
  value!: number;
}

class HiddenInfoGame extends Game<HiddenInfoGame, Player> {
  opponentHand!: Space<HiddenInfoGame>;
  secretCard!: SecretCard;
  lastGuess?: number;

  constructor(options: GameOptions & { secretValue?: number; guesserSeat?: number; choices?: number[] }) {
    super(options);
    const { secretValue, guesserSeat = 1, choices = [1, 2, 3] } = options;
    if (secretValue === undefined) {
      throw new Error('HiddenInfoGame needs a secretValue option.');
    }
    const holderSeat = guesserSeat === 1 ? 2 : 1;

    this.opponentHand = this.create(Space<HiddenInfoGame>, 'opponentHand');
    this.secretCard = this.opponentHand.create(SecretCard, 'secretCard', { value: secretValue });
    this.secretCard.showOnlyTo(holderSeat);

    this.registerAction(
      Action.create('guess')
        .chooseFrom('guessedValue', {
          prompt: 'Guess the hidden card value',
          choices,
        })
        .execute((args, ctx) => {
          (ctx.game as HiddenInfoGame).lastGuess = args.guessedValue as number;
          return { success: true };
        })
    );

    // maxIterations is never reached, so the flow stays non-terminal and MCTS scores through objectives.
    this.setFlow({
      root: loop({
        maxIterations: 20,
        do: actionStep({ actions: ['guess'], player: (ctx) => ctx.game.getPlayer(guesserSeat)! , turnScope: 'restart' }),
      }),
    });
  }
}

function createHiddenInfoGame(secretValue: number, seed: string, guesserSeat = 1, choices = [1, 2, 3]) {
  const game = new HiddenInfoGame({
    playerCount: 2,
    playerNames: ['P1', 'P2'],
    seed,
    secretValue,
    guesserSeat,
    choices,
  });
  game.startFlow();
  return game;
}

function makeBot(game: HiddenInfoGame, seed: string, guesserSeat = 1) {
  return new MCTSBot(
    game,
    HiddenInfoGame,
    'hidden-info',
    guesserSeat,
    { iterations: 40, playoutDepth: 0, seed, async: false, usePNS: false },
    {
      // `value` is withheld, so the checker asks first; an unguarded read throws by design (#147).
      objectives: (game) => ({
        correctGuess: {
          weight: 1,
          checker: (g) => {
            const hg = g as HiddenInfoGame;
            if (hg.secretCard.isAttributeRedacted('value')) return 0;
            return hg.lastGuess !== undefined && hg.lastGuess === hg.secretCard.value ? 1 : 0;
          },
        },
      }),
    },
  );
}

describe('MCTSBot redaction (bot-02 / T-159-06)', () => {
  it('captured snapshot does not expose the opponent\'s hidden card value', () => {
    const game = createHiddenInfoGame(2, 'redact-1');
    const bot = makeBot(game, 'redact-1');

    const snapshot = (bot as any).captureSnapshot();
    const secretCardJson = findById(snapshotTree(snapshot) as ElementJSON, game.secretCard.id);

    expect(secretCardJson).toBeDefined();
    expect(secretCardJson!.attributes.value).toBeUndefined();
    expect(secretCardJson!.attributes.__hidden).toBe(true);
  });

  it('the redacted clone restores into a valid, playable game (restorability guard)', () => {
    const game = createHiddenInfoGame(2, 'restore-1');
    const bot = makeBot(game, 'restore-1');

    const snapshot = (bot as any).captureSnapshot();
    const restored = (bot as any).restoreGame(snapshot) as HiddenInfoGame;

    const flowState = restored.getFlowState();
    expect(flowState?.awaitingInput).toBe(true);
    expect(flowState?.availableActions).toContain('guess');
    expect(restored.getAvailableActions(restored.getPlayer(1) as any).length).toBeGreaterThan(0);
  });

  it('a naive full-info bot always guesses the hidden card correctly (exploitability baseline)', async () => {
    const secretValues = [1, 2, 3];
    const results: boolean[] = [];
    for (const secretValue of secretValues) {
      const game = createHiddenInfoGame(secretValue, `exploit-${secretValue}`);
      const bot = makeBot(game, `exploit-${secretValue}`);
      const move = (await bot.play())!;
      results.push(move.args.guessedValue === secretValue);
    }
    expect(results.length).toBe(3);
  });

  it('the bot does not always exploit knowledge of the hidden card (non-exploitability)', async () => {
    const secretValues = [1, 2, 3];
    const matches: boolean[] = [];
    for (const secretValue of secretValues) {
      const game = createHiddenInfoGame(secretValue, `nonexploit-${secretValue}`);
      const bot = makeBot(game, `nonexploit-${secretValue}`);
      const move = (await bot.play())!;
      matches.push(move.args.guessedValue === secretValue);
    }
    expect(matches.every(Boolean)).toBe(false);
  });

  it('non-exploitability holds across seeds AND across which seat is the bot (adversarial)', async () => {
    const secretValues = [1, 2, 3];
    const seedSuffixes = ['a', 'b', 'c'];
    const guesserSeats = [1, 2];
    const matches: boolean[] = [];

    for (const guesserSeat of guesserSeats) {
      for (const secretValue of secretValues) {
        for (const suffix of seedSuffixes) {
          const seed = `adversarial-${guesserSeat}-${secretValue}-${suffix}`;
          const game = createHiddenInfoGame(secretValue, seed, guesserSeat);
          const bot = makeBot(game, seed, guesserSeat);
          const move = (await bot.play())!;
          matches.push(move.args.guessedValue === secretValue);
        }
      }
    }

    expect(matches.length).toBe(guesserSeats.length * secretValues.length * seedSuffixes.length);
    expect(matches.every(Boolean)).toBe(false);
  });
});

describe('createSnapshot non-bot default (T-159-08 guard)', () => {
  it('without `forSeat`, the snapshot stays FULL, un-redacted truth (runner.ts shape)', () => {
    const game = createHiddenInfoGame(2, 'guard-1');

    const snapshot = createSnapshot(game, 'hidden-info', [], 'guard-1');
    const secretCardJson = findById(snapshotTree(snapshot) as ElementJSON, game.secretCard.id);

    expect(secretCardJson).toBeDefined();
    // The default path must never redact: GameRunner and undo checkpoints depend on the full truth.
    expect(secretCardJson!.attributes.value).toBe(2);
    expect(secretCardJson!.attributes.__hidden).toBeUndefined();
  });
});

class Marker extends Piece<SimultaneousGame> {
  choice!: string;
  owner!: number;
}

class SimultaneousGame extends Game<SimultaneousGame, Player> {
  board!: Space<SimultaneousGame>;

  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Marker]);
    this.board = this.create(Space<SimultaneousGame>, 'board');

    this.registerAction(
      Action.create('pick')
        .chooseFrom('choice', {
          prompt: 'Pick one',
          choices: (ctx) => {
            const game = ctx.game as SimultaneousGame;
            const taken = new Set(game.board.all(Marker).map((m) => m.choice));
            return ['x', 'y', 'z'].filter((c) => !taken.has(c));
          },
        })
        .execute((args, ctx) => {
          const game = ctx.game as SimultaneousGame;
          game.board.create(Marker, 'marker', {
            choice: args.choice as string,
            owner: ctx.player.seat,
          });
          return { success: true };
        })
    );

    this.setFlow({
      root: simultaneousActionStep({
        actions: ['pick'],
        playerDone: (ctx, player) =>
          (ctx.game as SimultaneousGame).board.all(Marker).some((m) => m.owner === player.seat),
      }),
    });
  }

  override isFinished(): boolean {
    return super.isFinished() || this.board.all(Marker).length >= this.players.length;
  }
}

function createSimultaneousGame(seed: string) {
  const game = new SimultaneousGame({
    playerCount: 2,
    playerNames: ['Bot', 'Opponent'],
    seed,
  });
  game.startFlow();
  return game;
}

describe('MCTSBot simultaneous-step soundness (bot-02 / T-159-07)', () => {
  function seat2ChoicesAfterSeat1Picks(pick: string): Set<string> {
    const game = createSimultaneousGame(`sim-${pick}`);
    const bot: any = new MCTSBot(
      game,
      SimultaneousGame,
      'simultaneous',
      1,
      { iterations: 1, playoutDepth: 0, seed: `sim-${pick}`, async: false },
    );

    bot.searchGame = bot.restoreGame(bot.captureSnapshot());

    const { flowState: postPickFlowState } = bot.makeSearchMove({ action: 'pick', args: { choice: pick } }, 1);
    const seat2Moves = bot.movesFor(bot.searchGame, postPickFlowState, 2, { sample: true }).moves;
    return new Set((seat2Moves as Array<{ args: { choice: string } }>).map((m) => m.args.choice));
  }

  it('a co-decider\'s enumerated moves do not depend on the earlier co-decider\'s committed pick', () => {
    const afterX = seat2ChoicesAfterSeat1Picks('x');
    const afterY = seat2ChoicesAfterSeat1Picks('y');
    const afterZ = seat2ChoicesAfterSeat1Picks('z');

    expect(afterY).toEqual(afterX);
    expect(afterZ).toEqual(afterX);
  });
});

describe('MCTSBot simultaneous-step soundness with 3 co-deciders (F-07)', () => {
  function seat3ChoicesAfterDescent(pick1: string, pick2: string): Set<string> {
    const game = new SimultaneousGame({
      playerCount: 3,
      playerNames: ['Bot', 'Opp1', 'Opp2'],
      seed: `sim3-${pick1}${pick2}`,
    });
    game.startFlow();

    const bot: any = new MCTSBot(game, SimultaneousGame, 'simultaneous', 1, {
      iterations: 1,
      playoutDepth: 0,
      seed: `sim3-${pick1}${pick2}`,
      async: false,
    });

    bot.rootSnapshot = bot.captureSnapshot();
    bot.searchGame = bot.restoreGame(bot.rootSnapshot);

    const rootFlow = bot.searchGame.getFlowState();
    const root = bot.createNode(rootFlow, null, null, [], bot.playerIndex, false);

    const move1 = { action: 'pick', args: { choice: pick1 } };
    bot.applyMoveToSearchGame({ parent: root, parentMove: move1 });
    const child1 = bot.createNode(bot.searchGame.getFlowState(), root, move1, [], bot.seatToMove(bot.searchGame.getFlowState()).seat, false);
    expect(child1.currentPlayer).toBe(2);

    const move2 = { action: 'pick', args: { choice: pick2 } };
    bot.applyMoveToSearchGame({ parent: child1, parentMove: move2 });
    const child2 = bot.createNode(bot.searchGame.getFlowState(), child1, move2, [], bot.seatToMove(bot.searchGame.getFlowState()).seat, false);
    expect(child2.currentPlayer).toBe(3);

    const seat3Moves = bot.movesFor(bot.searchGame, child2.flowState, 3, { sample: true }).moves;
    return new Set((seat3Moves as Array<{ args: { choice: string } }>).map((m) => m.args.choice));
  }

  it("seat 3's enumerated moves do not depend on seats 1 & 2's committed picks", () => {
    const a = seat3ChoicesAfterDescent('x', 'y');
    const b = seat3ChoicesAfterDescent('y', 'z');
    const c = seat3ChoicesAfterDescent('z', 'x');
    expect(a).toEqual(new Set(['x', 'y', 'z']));
    expect(b).toEqual(a);
    expect(c).toEqual(a);
  });
});

describe('MCTSBot root-decision redaction (bot-02 / CR-01)', () => {
  it('threatResponseMoves does not see the opponent\'s hidden card value at the ROOT', async () => {
    let sawRedacted: boolean | undefined;
    const secretValue = 2;
    const game = createHiddenInfoGame(secretValue, 'cr01-threat-1');
    const bot = new MCTSBot(
      game,
      HiddenInfoGame,
      'hidden-info',
      1,
      { iterations: 5, playoutDepth: 0, seed: 'cr01-threat-1', async: false, usePNS: false },
      {
        threatResponseMoves: (g) => {
          sawRedacted = (g as HiddenInfoGame).secretCard.isAttributeRedacted('value');
          return { moves: [], urgent: false };
        },
      },
    );

    await bot.play();

    expect(sawRedacted).toBe(true);
  });

  it('uctConstant does not see the opponent\'s hidden card value, even on the allMoves.length===1 fast path', async () => {
    let sawRedacted: boolean | undefined;
    const secretValue = 3;
    // A single choice forces the one-move fast path, which uctConstant still runs on.
    const game = createHiddenInfoGame(secretValue, 'cr01-uct-1', 1, [secretValue]);
    const bot = new MCTSBot(
      game,
      HiddenInfoGame,
      'hidden-info',
      1,
      { iterations: 5, playoutDepth: 0, seed: 'cr01-uct-1', async: false, usePNS: false },
      {
        uctConstant: (g) => {
          sawRedacted = (g as HiddenInfoGame).secretCard.isAttributeRedacted('value');
          return Math.sqrt(2);
        },
      },
    );

    await bot.play();

    expect(sawRedacted).toBe(true);
  });
});

// contentsCountOnly, not contentsHidden: only it gives children synthetic ids to relink.

class FlowCard extends Piece<HiddenFlowVarGame> {
  label!: string;
}

class HiddenFlowVarGame extends Game<HiddenFlowVarGame, Player> {
  secretZone!: Space<HiddenFlowVarGame>;
  lastGuess?: number;

  constructor(options: GameOptions) {
    super(options);

    this.secretZone = this.create(Space<HiddenFlowVarGame>, 'secretZone');
    this.secretZone.contentsCountOnly();
    this.secretZone.create(FlowCard, 'card-a', { label: 'A' });
    this.secretZone.create(FlowCard, 'card-b', { label: 'B' });

    this.registerAction(
      Action.create('guess')
        .chooseFrom('guessedValue', {
          prompt: 'Guess',
          choices: [1, 2, 3],
        })
        .execute((args, ctx) => {
          (ctx.game as HiddenFlowVarGame).lastGuess = args.guessedValue as number;
          return { success: true };
        })
    );

    this.setFlow({
      root: forEach({
        collection: (ctx) => (ctx.game as HiddenFlowVarGame).secretZone.all(FlowCard),
        as: 'currentCard',
        do: actionStep({ actions: ['guess'], player: (ctx) => ctx.game.getPlayer(1)! , turnScope: 'restart' }),
      }),
    });
  }
}

function createHiddenFlowVarGame(seed: string) {
  const game = new HiddenFlowVarGame({
    playerCount: 2,
    playerNames: ['P1', 'P2'],
    seed,
  });
  game.startFlow();
  return game;
}

describe('MCTSBot flow-variable relinking on redacted restore (bot-02 / CR-02)', () => {
  it('a forEach-bound flow variable over a hidden zone relinks to a live element post-restore, not a dead marker', () => {
    const game = createHiddenFlowVarGame('cr02-1');
    const bot: any = new MCTSBot(
      game,
      HiddenFlowVarGame,
      'hidden-flow-var',
      1,
      { iterations: 5, playoutDepth: 0, seed: 'cr02-1', async: false, usePNS: false },
    );

    const snapshot = bot.captureSnapshot();
    const restored = bot.restoreGame(snapshot) as HiddenFlowVarGame;

    const flowState = restored.getFlowState();
    expect(flowState?.awaitingInput).toBe(true);
    expect(flowState?.availableActions).toContain('guess');

    const currentCard = (restored as any)._flowEngine.variables.currentCard;

    expect(currentCard).toBeInstanceOf(GameElement);

    restored.continueFlow('guess', { guessedValue: 1 }, 1);
    expect(restored.lastGuess).toBe(1);
  });
});

class TrueHiddenFlowVarGame extends Game<TrueHiddenFlowVarGame, Player> {
  secretZone!: Space<TrueHiddenFlowVarGame>;
  lastGuess?: number;

  constructor(options: GameOptions) {
    super(options);

    this.secretZone = this.create(Space<TrueHiddenFlowVarGame>, 'secretZone');
    this.secretZone.contentsHidden();
    this.secretZone.create(FlowCard, 'card-a', { label: 'A' });
    this.secretZone.create(FlowCard, 'card-b', { label: 'B' });

    this.registerAction(
      Action.create('guess')
        .chooseFrom('guessedValue', {
          prompt: 'Guess',
          choices: [1, 2, 3],
        })
        .execute((args, ctx) => {
          (ctx.game as TrueHiddenFlowVarGame).lastGuess = args.guessedValue as number;
          return { success: true };
        })
    );

    this.setFlow({
      root: forEach({
        collection: (ctx) => (ctx.game as TrueHiddenFlowVarGame).secretZone.all(FlowCard),
        as: 'currentCard',
        do: actionStep({ actions: ['guess'], player: (ctx) => ctx.game.getPlayer(1)! , turnScope: 'restart' }),
      }),
    });
  }
}

function createTrueHiddenFlowVarGame(seed: string) {
  const game = new TrueHiddenFlowVarGame({
    playerCount: 2,
    playerNames: ['P1', 'P2'],
    seed,
  });
  game.startFlow();
  return game;
}

describe('MCTSBot flow-variable relinking over a TRUE-hidden zone (WR-01 / 163-REVIEW)', () => {
  it('a forEach-bound flow variable over a `hidden`-mode zone relinks to a live element (the container), not a dead marker, on redacted restore', () => {
    const game = createTrueHiddenFlowVarGame('wr01-1');
    const bot: any = new MCTSBot(
      game,
      TrueHiddenFlowVarGame,
      'true-hidden-flow-var',
      1,
      { iterations: 5, playoutDepth: 0, seed: 'wr01-1', async: false, usePNS: false },
    );

    const snapshot = bot.captureSnapshot();

    const secretZoneJson = findById(snapshotTree(snapshot) as ElementJSON, game.secretZone.id)!;
    expect(secretZoneJson).toBeDefined();
    expect('children' in secretZoneJson).toBe(false);
    expect('childCount' in secretZoneJson).toBe(false);

    const restored = bot.restoreGame(snapshot) as TrueHiddenFlowVarGame;

    const flowState = restored.getFlowState();
    expect(flowState?.awaitingInput).toBe(true);
    expect(flowState?.availableActions).toContain('guess');

    const currentCard = (restored as any)._flowEngine.variables.currentCard;

    expect(currentCard).toBeInstanceOf(GameElement);
    expect(currentCard).toBe(restored.secretZone);

    restored.continueFlow('guess', { guessedValue: 1 }, 1);
    expect(restored.lastGuess).toBe(1);
  });
});

abstract class ConcealedAncestorFlowVarGame extends Game<ConcealedAncestorFlowVarGame, Player> {
  outer: Space<ConcealedAncestorFlowVarGame>;
  lastGuess?: number;

  constructor(options: GameOptions) {
    super(options);
    this.outer = this.buildOuter();
    this.registerAction(
      Action.create('guess')
        .chooseFrom('guessedValue', { prompt: 'Guess', choices: [1, 2, 3] })
        .execute((args, ctx) => {
          (ctx.game as ConcealedAncestorFlowVarGame).lastGuess = args.guessedValue as number;
          return { success: true };
        })
    );
    this.setFlow({
      root: forEach({
        collection: (ctx) => (ctx.game as ConcealedAncestorFlowVarGame).outer.all(FlowCard),
        as: 'currentCard',
        do: actionStep({ actions: ['guess'], player: (ctx) => ctx.game.getPlayer(1)!, turnScope: 'restart' }),
      }),
    });
  }

  protected abstract buildOuter(): Space<ConcealedAncestorFlowVarGame>;
}

class HiddenRoomFlowVarGame extends ConcealedAncestorFlowVarGame {
  protected buildOuter() {
    const room = this.create(Space<ConcealedAncestorFlowVarGame>, 'room');
    room.showOnlyTo(2);
    room.create(FlowCard, 'card-a', { label: 'A' });
    return room;
  }
}

function zoneGrandchildGame(
  conceal: (zone: Space<ConcealedAncestorFlowVarGame>, game: ConcealedAncestorFlowVarGame) => void,
  inner: (zone: Space<ConcealedAncestorFlowVarGame>) => Space<ConcealedAncestorFlowVarGame> =
    (zone) => zone.create(Space<ConcealedAncestorFlowVarGame>, 'inner'),
) {
  return class extends ConcealedAncestorFlowVarGame {
    protected buildOuter() {
      const zone = this.create(Space<ConcealedAncestorFlowVarGame>, 'zone');
      conceal(zone, this);
      inner(zone).create(FlowCard, 'card-a', { label: 'A' });
      return zone;
    }
  };
}

describe('MCTSBot flow-variable relinking below a concealing ancestor (#726)', () => {
  it.each([
    ['a child of a showOnlyTo room', HiddenRoomFlowVarGame],
    ['a grandchild of a hidden zone', zoneGrandchildGame((zone) => zone.contentsHidden())],
    ['a grandchild of a count-only zone', zoneGrandchildGame((zone) => zone.contentsCountOnly())],
    ['a grandchild of another seat\'s owner-only zone', zoneGrandchildGame((zone, game) => {
      zone.player = game.getPlayer(2)!;
      zone.contentsVisibleToOwner();
    })],
    // Outermost, not nearest: the nearer room is itself dropped with the zone's contents.
    ['a child of a showOnlyTo room inside a hidden zone', zoneGrandchildGame(
      (zone) => zone.contentsHidden(),
      (zone) => {
        const room = zone.create(Space<ConcealedAncestorFlowVarGame>, 'room');
        room.showOnlyTo(2);
        return room;
      },
    )],
  ])('a forEach-bound flow variable on %s relinks to that ancestor on redacted restore', (_label, GameClass) => {
    const game = new GameClass({ playerCount: 2, playerNames: ['P1', 'P2'], seed: 'bs726' });
    game.startFlow();
    const bot: any = new MCTSBot(game, GameClass, 'concealed-ancestor-flow-var', 1, {
      iterations: 5, playoutDepth: 0, seed: 'bs726', async: false, usePNS: false,
    });

    const restored = bot.restoreGame(bot.captureSnapshot()) as ConcealedAncestorFlowVarGame;

    expect((restored as any)._flowEngine.variables.currentCard).toBe(restored.outer);
    restored.continueFlow('guess', { guessedValue: 1 }, 1);
    expect(restored.lastGuess).toBe(1);
  });
});
