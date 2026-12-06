import { describe, it, expect, vi } from 'vitest';
import {
  Game,
  Player,
  Piece,
  Space,
  Action,
  actionStep,
  loop,
  eachPlayer,
  type GameOptions,
} from '../engine/index.js';
import { GameRunner } from '../runtime/index.js';
import { createHeadlessSession } from '../testing/headless-session.js';
import { SnapshotSessionHost, type SnapshotHostState } from './snapshot-session-host.js';
import { executeOp, type GameDefinitionLike } from './stateless-ops.js';
import { runnerFromSnapshot } from './runner-from-snapshot.js';
import { boundaryKeyOfHost } from './testing/boundary-stamp.js';
import { succeeded } from './op-result.test-helper.js';
import type { PlayerGameState } from './types.js';
import type { TutorialDefinition } from '../engine/tutorial/types.js';
import { PickCollectGame as CollectGame, Token } from './testing/fixtures/pick-collect-fixture.js';

function coldStored(state: SnapshotHostState): SnapshotHostState {
  return JSON.parse(JSON.stringify(state)) as SnapshotHostState;
}

function restoredHost(def: GameDefinitionLike, options: Parameters<typeof executeOp>[1], state: SnapshotHostState) {
  const published: Array<Array<{ state: PlayerGameState }>> = [];
  const host = SnapshotSessionHost.restore(
    {
      playerCount: options.playerCount,
      debug: true,
      executeOp: (snap, pend, op) => executeOp(def, options, snap, pend, op, { debug: true }),
      record: (views) => published.push(views.players as Array<{ state: PlayerGameState }>),
      push: () => {},
    },
    { ...state, botSeats: [] },
  );
  return { host, published };
}

const collectDef = { gameClass: CollectGame, gameType: 'collect', minPlayers: 2, maxPlayers: 2 } satisfies GameDefinitionLike;
const collectOptions = { playerCount: 2, playerNames: ['Alice', 'Bob'], seed: 'f42-seed' };

async function buildPlayedSession() {
  const session = createHeadlessSession(collectDef, collectOptions);
  await session.start();

  const pick = (selectionName: string, value: string) =>
    session.send(1, { type: 'selectionStep', player: 1, selectionName, value, actionName: 'collect' });
  expect((await pick('first', 'p1')).success).toBe(true);
  expect((await pick('second', 'p2')).success).toBe(true);
  const done = succeeded(await pick('done', 'stop'));
  expect(done.actionComplete).toBe(true);

  return { session, stored: coldStored(session.host.durableState()) };
}

function tokenNames(space: Space<CollectGame>): string[] {
  return space
    .all(Token)
    .map((t) => t.name)
    .filter((n): n is string => n !== undefined)
    .sort();
}

describe('F42: a restored SnapshotSessionHost is snapshot-authoritative', () => {
  it('persists a snapshot and reconstructs the exact post-multi-step state', async () => {
    const { session, stored } = await buildPlayedSession();

    const liveGame = session.readGame();
    expect(tokenNames(liveGame.hand)).toEqual(['p1', 'p2']);
    expect(tokenNames(liveGame.stash)).toEqual(['p3']);
    const liveJson = JSON.stringify(liveGame.toJSON());

    expect(stored.snapshot).not.toBeNull();
    const { host } = restoredHost(collectDef, collectOptions, stored);

    const restoredGame = runnerFromSnapshot(host.snapshot!, { ...collectDef, randomness: 'allowed' }).game as CollectGame;
    expect(JSON.stringify(restoredGame.toJSON())).toEqual(liveJson);
    expect(tokenNames(restoredGame.hand)).toEqual(['p1', 'p2']);
    expect(tokenNames(restoredGame.stash)).toEqual(['p3']);

    const history = succeeded(await host.handleOp(1, { type: 'debugHistory' })).actionHistory;
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ name: 'collect' });
  });

  it('rebuilds with GameRunner.fromSnapshot and never GameRunner.replay', async () => {
    const { stored } = await buildPlayedSession();

    const fromSnapshotSpy = vi.spyOn(GameRunner, 'fromSnapshot');
    const replaySpy = vi.spyOn(GameRunner, 'replay');

    try {
      const { host } = restoredHost(collectDef, collectOptions, stored);
      expect(host.snapshot).toEqual(stored.snapshot);
      expect((await host.handleOp(1, { type: 'undo', player: 1 })).success).toBe(true);

      expect(fromSnapshotSpy).toHaveBeenCalled();
      expect(fromSnapshotSpy.mock.calls[0][0]).toEqual(stored.snapshot);
      expect(replaySpy).not.toHaveBeenCalled();
    } finally {
      fromSnapshotSpy.mockRestore();
      replaySpy.mockRestore();
    }
  });

  it('supports undo after restore (dead under the old replay restore)', async () => {
    const { stored } = await buildPlayedSession();
    const { host } = restoredHost(collectDef, collectOptions, stored);

    const undo = await host.handleOp(1, { type: 'undo', player: 1 });
    expect(undo.success).toBe(true);
    expect(succeeded(await host.handleOp(1, { type: 'debugHistory' })).actionHistory).toHaveLength(0);
  });

  it('supports time-travel (debugStateAt) after restore', async () => {
    const { stored } = await buildPlayedSession();
    const { host } = restoredHost(collectDef, collectOptions, stored);

    expect((await host.handleOp(1, { type: 'debugStateAt', actionIndex: 0, player: 1 })).success).toBe(true);
    expect((await host.handleOp(1, { type: 'debugStateAt', actionIndex: 1, player: 1 })).success).toBe(true);

    const game = runnerFromSnapshot(host.snapshot!, { ...collectDef, randomness: 'allowed' }).game as CollectGame;
    expect(tokenNames(game.hand)).toEqual(['p1', 'p2']);
  });

  it('fails loud when stored state has no snapshot (no silent replay fallback)', async () => {
    const { stored } = await buildPlayedSession();

    expect(() => restoredHost(collectDef, collectOptions, { ...stored, snapshot: null, status: null })).toThrow(
      /restore requires the snapshot of a started game/,
    );
  });
});

class TutorialRestoreGame extends Game<TutorialRestoreGame, Player> {
  moves = 0;

  constructor(options: GameOptions) {
    super(options);

    const moveAction = Action.create('move')
      .prompt('Move')
      .chooseFrom('piece', { choices: ['a', 'b', 'c'] })
      .execute(() => {
        this.moves += 1;
      });

    const passAction = Action.create('pass')
      .prompt('Pass')
      .execute(() => {});

    this.registerActions(moveAction, passAction);

    this.setFlow(
      {
        root: loop({
          while: () => true,
          maxIterations: 20,
          do: eachPlayer({
            do: actionStep({ actions: ['move', 'pass'] }),
          }),
        }),
      }
    );
  }
}

const RESTORE_TUTORIAL: TutorialDefinition = {
  learnerSeat: 1,
  steps: [
    {
      id: 'step-1',
      gate: { action: 'move' },
      advanceWhen: { 'a piece has moved': ({ game }) => (game as TutorialRestoreGame).moves > 0 },
    },
    { id: 'step-2', gate: { action: 'pass' } },
  ],
};

const tutorialDef = {
  gameClass: TutorialRestoreGame,
  gameType: 'tutorial-restore',
  minPlayers: 2,
  maxPlayers: 2,
  tutorial: RESTORE_TUTORIAL,
} satisfies GameDefinitionLike;

async function storedTutorialTable(seed: string) {
  const options = { playerCount: 2, playerNames: ['Alice', 'Bob'], seed };
  const session = createHeadlessSession(tutorialDef, options);
  await session.start();
  expect((await session.send(1, { type: 'startTutorial', player: 1 })).success).toBe(true);
  return { options, stored: coldStored(session.host.durableState()) };
}

describe('BL-01: a restored SnapshotSessionHost keeps the tutorial definition', () => {
  it('gating survives snapshot → restore', async () => {
    const { options, stored } = await storedTutorialTable('bl01-seed');
    const { host } = restoredHost(tutorialDef, options, stored);

    const pass = await host.handleOp(1, {
      type: 'action', actionName: 'pass', player: 1, args: {}, boundaryKey: boundaryKeyOfHost(host),
    });
    expect(pass).toMatchObject({ success: false, error: expect.stringContaining('Tutorial step requires') });

    const move = await host.handleOp(1, {
      type: 'action', actionName: 'move', player: 1, args: { piece: 'a' }, boundaryKey: boundaryKeyOfHost(host),
    });
    expect(move.success).toBe(true);
  });

  it('the running step advances after restore', async () => {
    const { options, stored } = await storedTutorialTable('bl01-seed-2');
    const { host, published } = restoredHost(tutorialDef, options, stored);

    const move = await host.handleOp(1, {
      type: 'action', actionName: 'move', player: 1, args: { piece: 'a' }, boundaryKey: boundaryKeyOfHost(host),
    });
    expect(move.success).toBe(true);
    const pass = await host.handleOp(2, {
      type: 'action', actionName: 'pass', player: 2, args: {}, boundaryKey: boundaryKeyOfHost(host),
    });
    expect(pass.success).toBe(true);

    const seat1 = published.at(-1)![0]!.state;
    expect(seat1.tutorial?.stepId).toBe('step-2');
    expect(seat1.disabledActions?.['move']).toBeTruthy();
    expect(seat1.disabledActions?.['pass']).toBeUndefined();
  });
});

// A plain Space, not Deck or Hand: those reapply their own hidden default and would mask a restore that drops it

class SecretCard extends Piece<ZoneGame> {
  suit!: string;
}

class SecretZone extends Space<ZoneGame> {}

class ZoneGame extends Game<ZoneGame, Player> {
  hiddenZone!: SecretZone;

  constructor(options: GameOptions) {
    super(options);

    this.hiddenZone = this.create(SecretZone, 'hidden-zone');
    this.hiddenZone.contentsHidden();
    this.hiddenZone.createMany(3, SecretCard, 'card', (i) => ({ suit: ['H', 'S', 'D'][i] }));

    this.registerAction(Action.create('noop').execute(() => ({ success: true })));

    this.setFlow(
      {
        root: actionStep({
          actions: ['noop'],
          player: (ctx) => ctx.game.getPlayer(1)!,
          repeatUntil: () => false,
          maxMoves: 5,
        }),
      }
    );
  }
}

const zoneDef = { gameClass: ZoneGame, gameType: 'zone-vis-session-test', minPlayers: 2, maxPlayers: 2 } satisfies GameDefinitionLike;

describe('SEC-01/F1/F7 companion: a restored SnapshotSessionHost preserves zone visibility', () => {
  it("the opponent's view of a hidden zone is byte-identical with and without a cold restore", async () => {
    const options = { playerCount: 2, playerNames: ['Alice', 'Bob'], seed: 'sec01-seed' };
    const session = createHeadlessSession(zoneDef, options);
    await session.start();
    const { host, published } = restoredHost(zoneDef, options, coldStored(session.host.durableState()));

    expect((await session.send(1, { type: 'action', actionName: 'noop', player: 1, args: {} })).success).toBe(true);
    const restoredMove = await host.handleOp(1, {
      type: 'action', actionName: 'noop', player: 1, args: {}, boundaryKey: boundaryKeyOfHost(host),
    });
    expect(restoredMove.success).toBe(true);

    const before = session.playerState(2).view;
    expect(JSON.stringify(before)).not.toContain('"suit"');
    expect(JSON.stringify(published.at(-1)![1]!.state.view)).toBe(JSON.stringify(before));
  });
});
