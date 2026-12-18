import { describe, it, expect } from 'vitest';
import {
  Game,
  Player,
  Action,
  loop,
  eachPlayer,
  actionStep,
  type GameOptions,
} from '../engine/index.js';
import type { TutorialDefinition } from '../engine/tutorial/types.js';
import { createHeadlessSession } from '../testing/headless-session.js';
import { executeOp, type GameDefinitionLike } from './stateless-ops.js';
import { boundaryKeyOf } from './testing/boundary-stamp.js';

class TutorialModeGame extends Game<TutorialModeGame, Player> {
  log: string[] = [];
  openingDraw = 0;

  constructor(options: GameOptions) {
    super(options);
    this.registerActions(
      Action.create('move')
        .prompt('Move')
        .chooseFrom('target', { choices: ['a', 'b', 'c'] })
        .execute((args, ctx) => {
          (ctx.game as TutorialModeGame).log.push(`${ctx.player.seat}:move:${String(args.target)}`);
        }),
      Action.create('pass')
        .prompt('Pass')
        .execute((_args, ctx) => {
          (ctx.game as TutorialModeGame).log.push(`${ctx.player.seat}:pass`);
        }),
    );
    this.setFlow({
      root: loop({ while: () => true, maxIterations: 20, do: eachPlayer({ do: actionStep({ actions: ['move', 'pass'] }) }) }),
    });
  }
}

const moves = (game: Game) => (game as TutorialModeGame).log.length;

const TUTORIAL: TutorialDefinition = {
  learnerSeat: 1,
  seed: 'tutorial-seed',
  setup: (game) => {
    (game as TutorialModeGame).openingDraw = game.random();
  },
  steps: [
    { id: 'first-move', gate: { action: 'move' }, advanceWhen: { 'learner moved': (ctx) => moves(ctx.game) >= 1 } },
    {
      id: 'scripted-reply',
      gate: { action: 'move' },
      scriptedMove: () => ({ action: 'move', args: { target: 'c' } }),
      advanceWhen: { 'opponent replied': (ctx) => moves(ctx.game) >= 2 },
    },
    { id: 'free-reply', gate: { action: 'move' }, advanceWhen: { 'bot replied on its own': (ctx) => moves(ctx.game) >= 4 } },
  ],
};

const definition = {
  gameClass: TutorialModeGame,
  gameType: 'tutorial-mode-test',
  minPlayers: 2,
  maxPlayers: 2,
  tutorial: TUTORIAL,
  bot: {},
} satisfies GameDefinitionLike;

async function tutorialSession(def: GameDefinitionLike & { gameClass: typeof TutorialModeGame } = definition, seed = 'table-seed') {
  const session = createHeadlessSession(def, { playerCount: 2, seed, tutorial: true });
  await session.start();
  return session;
}

async function learnerMoves(session: Awaited<ReturnType<typeof tutorialSession>>) {
  const result = await session.send(1, { type: 'action', actionName: 'move', player: 1, args: { target: 'a' } });
  if (!result.success) throw new Error(result.error);
}

describe('a game created in tutorial mode', () => {
  it('opens on the first step for the learner seat only', async () => {
    const session = await tutorialSession();

    expect(session.playerState(1).tutorial?.stepId).toBe('first-move');
    expect(session.playerState(2).tutorial).toBeUndefined();
  });

  it('plays the scripted move for the bot seat on a scripted step, and lets the bot choose on an unscripted one', async () => {
    const session = await tutorialSession();

    await learnerMoves(session);
    expect(session.readGame().log).toEqual(['1:move:a', '2:move:c']);
    expect(session.playerState(1).tutorial?.stepId).toBe('free-reply');

    await learnerMoves(session);
    const log = session.readGame().log;
    expect(log).toHaveLength(4);
    expect(log[3]).toMatch(/^2:/);
  });

  it('ends the game when the learner completes the tutorial', async () => {
    const session = await tutorialSession();

    await learnerMoves(session);
    await learnerMoves(session);

    expect(session.host.isComplete).toBe(true);
    const after = await session.send(1, { type: 'action', actionName: 'move', player: 1, args: { target: 'a' } });
    expect(after.success).toBe(false);
  });

  it('ends the game when the learner exits the tutorial', async () => {
    const session = await tutorialSession();

    const exited = await session.send(1, { type: 'exitTutorial', player: 1 });

    expect(exited.success).toBe(true);
    expect(session.host.isComplete).toBe(true);
  });

  it("plays from the tutorial's own seed, whatever seed the table was given", async () => {
    const first = await tutorialSession(definition, 'one-table');
    const second = await tutorialSession(definition, 'another-table');

    expect(first.readGame().openingDraw).toBe(second.readGame().openingDraw);
  });

  it('answers a remote bot search with the scripted move, since a scripted step needs no search', async () => {
    const gameOptions = { playerCount: 2 };
    const started = await executeOp(definition, gameOptions, null, null, { type: 'start', tutorial: true });
    if (!started.success) throw new Error(started.error);
    const moved = await executeOp(definition, gameOptions, started.snapshot, null, {
      type: 'action', actionName: 'move', player: 1, args: { target: 'a' }, boundaryKey: boundaryKeyOf(started.snapshot),
    });
    if (!moved.success) throw new Error(moved.error);

    const asked = await executeOp(definition, gameOptions, moved.snapshot, null, { type: 'botPosition', seats: [2] });

    expect(asked).toMatchObject({ success: true, botPlayer: 2, suggestedAction: 'move', suggestedArgs: { target: 'c' } });
  });
});

describe('creating a tutorial-mode game', () => {
  it('is refused with a clear error when the game has no bot to play the other seats', async () => {
    const { bot: _bot, ...withoutBot } = definition;

    const result = await executeOp(withoutBot, { playerCount: 2 }, null, null, { type: 'start', tutorial: true });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toMatch(/no bot/i);
  });

  it('starts a solo game with no bot, since no seat is left for one (#2035)', async () => {
    const { bot: _bot, ...withoutBot } = definition;

    const result = await executeOp({ ...withoutBot, minPlayers: 1, maxPlayers: 1 }, { playerCount: 1 }, null, null, { type: 'start', tutorial: true });

    expect(result.success).toBe(true);
  });

  it('is refused when the game defines no tutorial', async () => {
    const { tutorial: _tutorial, ...withoutTutorial } = definition;

    const result = await executeOp(withoutTutorial, { playerCount: 2 }, null, null, { type: 'start', tutorial: true });

    expect(result.success).toBe(false);
  });
});

describe('a normal game', () => {
  it('has no way into a tutorial: the learner seat gets no step, and exiting is refused without ending the game', async () => {
    const session = createHeadlessSession(definition, { playerCount: 2, seed: 'normal' });
    await session.start();

    expect(session.playerState(1).tutorial).toBeUndefined();
    const exited = await session.send(1, { type: 'exitTutorial', player: 1 });
    expect(exited.success).toBe(false);
    expect(session.host.isComplete).toBe(false);
  });
});

describe('when the tutorial ends', () => {
  class WinningMoveGame extends Game<WinningMoveGame, Player> {
    constructor(options: GameOptions) {
      super(options);
      this.registerActions(Action.create('win').execute((_args, ctx) => ctx.game.finish([ctx.player])));
      this.setFlow({ root: loop({ while: () => true, maxIterations: 20, do: eachPlayer({ do: actionStep({ actions: ['win'] }) }) }) });
    }
  }

  class OwnEndGame extends Game<OwnEndGame, Player> {
    override isFinished(): boolean {
      return false;
    }

    constructor(options: GameOptions) {
      super(options);
      this.registerActions(Action.create('pass').execute(() => {}));
      this.setFlow({ root: loop({ while: () => true, maxIterations: 20, do: eachPlayer({ do: actionStep({ actions: ['pass'] }) }) }) });
    }
  }

  it('keeps the result a winning last move declared', async () => {
    const session = createHeadlessSession(
      {
        gameClass: WinningMoveGame, gameType: 'winning-move', minPlayers: 2, maxPlayers: 2, bot: {},
        tutorial: { learnerSeat: 1, steps: [{ id: 'win', gate: { action: 'win' }, advanceWhen: { 'won': (ctx) => ctx.game.phase === 'finished' } }] },
      },
      { playerCount: 2, seed: 'won', tutorial: true },
    );
    await session.start();

    await session.send(1, { type: 'action', actionName: 'win', player: 1, args: {} });

    expect(session.host.isComplete).toBe(true);
    expect(session.host.winners).toEqual([1]);
  });

  it('ends a game whose isFinished reads its own state', async () => {
    const session = createHeadlessSession(
      {
        gameClass: OwnEndGame, gameType: 'own-end', minPlayers: 2, maxPlayers: 2, bot: {},
        tutorial: { learnerSeat: 1, steps: [{ id: 'pass', gate: { action: 'pass' } }] },
      },
      { playerCount: 2, seed: 'own-end', tutorial: true },
    );
    await session.start();

    await session.send(1, { type: 'exitTutorial', player: 1 });

    expect(session.host.isComplete).toBe(true);
    const after = await session.send(1, { type: 'action', actionName: 'pass', player: 1, args: {} });
    expect(after.success).toBe(false);
  });

  it('refuses a tutorial-mode start from a seed snapshot rather than starting an ordinary game', async () => {
    const ordinary = await executeOp(definition, { playerCount: 2 }, null, null, { type: 'start' });
    if (!ordinary.success) throw new Error(ordinary.error);

    const result = await executeOp(definition, { playerCount: 2 }, null, null, { type: 'start', tutorial: true }, { seedSnapshot: ordinary.snapshot });

    expect(result.success).toBe(false);
  });
});
