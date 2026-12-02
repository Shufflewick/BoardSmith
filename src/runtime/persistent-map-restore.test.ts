import { describe, it, expect } from 'vitest';
import {
  Game,
  Player,
  Action,
  loop,
  eachPlayer,
  actionStep,
  PersistentMap,
} from '../engine/index.js';
import type { GameStateSnapshot } from '../engine/utils/index.js';
import { GameRunner } from './runner.js';

class CounterGame extends Game<CounterGame, Player> {
  static override visibleAttributes = ['visibleRound'];

  visibleRound = 1;
  hiddenSeed = 99;

  positionCounts = this.persistentMap<string, number>('positionCounts');

  constructor(options: { playerCount: number; playerNames?: string[]; seed?: string; elementIdKey?: string }) {
    super(options);

    this.registerActions(
      Action.create('bump').execute((_args, ctx) => {
        const game = ctx.game as CounterGame;
        const key = `pos-${game.positionCounts.size}`;
        game.positionCounts.set(key, (game.positionCounts.get(key) ?? 0) + 1);
        return { success: true };
      }),
    );

    this.setFlow({
      root: loop({
        maxIterations: 20,
        do: eachPlayer({ do: actionStep({ actions: ['bump'], turnScope: 'restart' }) }),
      }),
    });
  }
}

function startedRunner(): GameRunner<CounterGame> {
  const runner = new GameRunner({
    GameClass: CounterGame,
    gameType: 'counter',
    gameOptions: { playerCount: 1, playerNames: ['Solo'], seed: 'counter', elementIdKey: '00000000000000b2' },
    // Full history: the rewind below reaches checkpoint 0, older than the turn start.
    checkpoints: { history: 'full' },
  });
  runner.start();
  return runner;
}

describe('persistentMap survives checkpoint/snapshot restore (#139)', () => {
  it('restores the field as a live PersistentMap, not a bare object', () => {
    const runner = startedRunner();
    expect(runner.performAction('bump', 1, {}).success).toBe(true);

    const snapshot: GameStateSnapshot = JSON.parse(
      JSON.stringify(runner.getSnapshot()),
    ) as GameStateSnapshot;

    const restored = GameRunner.fromSnapshot(snapshot, CounterGame);
    const game = restored.game;

    expect(game.positionCounts).toBeInstanceOf(PersistentMap);
    expect(game.positionCounts.size).toBe(1);
    expect([...game.positionCounts.values()]).toEqual([1]);

    expect(restored.performAction('bump', 1, {}).success).toBe(true);
    expect(game.positionCounts.size).toBe(2);
  });

  it('does not emit the persistentMap field into the serialized attribute bag', () => {
    const runner = startedRunner();
    runner.performAction('bump', 1, {});

    const json = runner.game.toJSON();

    expect(json.attributes).not.toHaveProperty('positionCounts');
    expect(json.settings.positionCounts).toEqual({ 'pos-0': 1 });
  });

  it('is not mistaken for a withheld attribute by a redacted restore', () => {
    // A redacted restore replaces every uncarried own field with a throwing accessor, so the map must count as known.
    const runner = startedRunner();
    runner.performAction('bump', 1, {});

    const seatView = runner.game.toJSONForPlayer(1);
    expect(seatView.redacted).toBe(true);

    const restored = new CounterGame({ playerCount: 1, playerNames: ['Solo'], seed: 'counter', elementIdKey: '00000000000000b2' });
    restored.loadSerializedState(seatView);

    expect(restored.positionCounts).toBeInstanceOf(PersistentMap);
    expect(restored.positionCounts.size).toBe(1);
  });

  it('survives a per-action checkpoint restore (rewind)', () => {
    const runner = startedRunner();
    runner.performAction('bump', 1, {});
    runner.performAction('bump', 1, {});
    expect(runner.game.positionCounts.size).toBe(2);

    const snapshot: GameStateSnapshot = JSON.parse(
      JSON.stringify(runner.getSnapshot()),
    ) as GameStateSnapshot;

    const rewound = GameRunner.fromCheckpoint(snapshot, 0, CounterGame);
    expect(rewound).not.toBeNull();

    const game = rewound!.game;
    expect(game.positionCounts).toBeInstanceOf(PersistentMap);
    expect(game.positionCounts.size).toBe(0);
    expect(rewound!.performAction('bump', 1, {}).success).toBe(true);
    expect(game.positionCounts.size).toBe(1);
  });
});
