import { describe, it, expect } from 'vitest';
import { Game, Player, Action, actionStep, type GameOptions } from '../engine/index.js';
import type { GameStateSnapshot } from '../engine/utils/snapshot.js';
import { GameRunner } from '../runtime/index.js';
import { createHeadlessSession } from '../testing/headless-session.js';
import { executeOp, type GameDefinitionLike } from './stateless-ops.js';
import { boundaryKeyOf } from './testing/boundary-stamp.js';
import { succeeded } from './op-result.test-helper.js';

class CallGame extends Game<CallGame, Player> {
  called: number[] = [];

  constructor(options: GameOptions) {
    super(options);
    this.registerAction(
      Action.create('call')
        .chooseFrom('n', { choices: () => [1, 2, 3] })
        .execute((args, ctx) => {
          (ctx.game as CallGame).called.push(args.n);
          return { success: true };
        }),
    );
    this.setFlow({
      root: actionStep({
        actions: ['call'],
        player: (ctx) => ctx.game.getPlayer(1)!,
        repeatUntil: () => false,
        maxMoves: 10,
      }),
    });
  }
}

const definition: GameDefinitionLike = { gameClass: CallGame, gameType: 'call', minPlayers: 2, maxPlayers: 2 };
// A fixed seed on purpose: two games dealt from the same seed are still two games.
const gameOptions = { playerCount: 2, seed: 'game-instance-356' };

function newRunner(): GameRunner<CallGame> {
  const runner = new GameRunner({ GameClass: CallGame, gameType: 'call', gameOptions });
  runner.start();
  return runner;
}

async function newSession() {
  const session = createHeadlessSession(definition, { ...gameOptions, playerNames: ['Ada', 'Bo'] });
  await session.start();
  return session;
}

async function start(seedSnapshot?: GameStateSnapshot): Promise<GameStateSnapshot> {
  const result = succeeded(await executeOp(definition, gameOptions, null, null, { type: 'start' }, { seedSnapshot }));
  expect(result.success).toBe(true);
  return result.snapshot as GameStateSnapshot;
}

describe('#356: a game has an identity of its own', () => {
  it('a new runner has one, and two new games from the same seed do not share it', () => {
    const first = newRunner();
    const second = newRunner();
    expect(first.gameInstanceId).toMatch(/\S/);
    expect(second.gameInstanceId).not.toBe(first.gameInstanceId);
  });

  it('survives the snapshot boundary, and a plain rehydration is the same game', () => {
    const runner = newRunner();
    const snapshot = JSON.parse(JSON.stringify(runner.getSnapshot())) as GameStateSnapshot;
    expect(snapshot.gameInstanceId).toBe(runner.gameInstanceId);
    expect(GameRunner.fromSnapshot(snapshot, CallGame).gameInstanceId).toBe(runner.gameInstanceId);
  });

  it('is kept by an undo, which moves restoreEpoch instead', async () => {
    const session = await newSession();
    const before = session.playerState(1).gameInstanceId;
    expect((await session.send(1, { type: 'action', actionName: 'call', player: 1, args: { n: 2 } })).success).toBe(true);
    expect((await session.send(1, { type: 'undo', player: 1 })).success).toBe(true);

    const after = session.playerState(1);
    expect(after.restoreEpoch).toBe(1);
    expect(after.gameInstanceId).toBe(before);
  });

  it('is kept by every stateless op on the same game', async () => {
    const started = await start();
    const acted = succeeded(await executeOp(definition, gameOptions, started, null, {
      type: 'action', actionName: 'call', player: 1, args: { n: 3 },
      boundaryKey: boundaryKeyOf(started),
    }));
    expect(acted.success).toBe(true);
    expect((acted.snapshot as GameStateSnapshot).gameInstanceId).toBe(started.gameInstanceId);
  });

  it('is new on every start, including every start from the same saved seed position', async () => {
    const first = await start();
    const second = await start();
    expect(second.gameInstanceId).not.toBe(first.gameInstanceId);

    const seeded1 = await start(first);
    const seeded2 = await start(first);
    expect(seeded1.gameInstanceId).not.toBe(first.gameInstanceId);
    expect(seeded2.gameInstanceId).not.toBe(seeded1.gameInstanceId);
  });

  it('is published to every seat, spectators included', async () => {
    const session = await newSession();
    const spectator = (session.spectatorViews.at(-1) as { state: { gameInstanceId: string } }).state;
    const published = [spectator.gameInstanceId, session.playerState(1).gameInstanceId, session.playerState(2).gameInstanceId];
    expect(published[0]).toMatch(/\S/);
    expect(new Set(published).size).toBe(1);
  });
});
