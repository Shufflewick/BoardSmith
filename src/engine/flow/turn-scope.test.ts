import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { _clearShownWarnings } from '../../utils/dev.js';
import { createHeadlessSession } from '../../testing/headless-session.js';
import {
  Game,
  Player,
  Action,
  sequence,
  actionStep,
  loop,
  eachPlayer,
  execute,
  type GameOptions,
} from '../index.js';
import type { GameDefinitionLike, Op } from '../../session/stateless-ops.js';
import { succeeded } from '../../session/op-result.test-helper.js';
import { snapshotTree, type GameStateSnapshot } from '../utils/index.js';

const opts = { playerCount: 1, seed: 't' };
const twoSeatOpts = { playerCount: 2, seed: 't' };

function def(cls: GameDefinitionLike['gameClass'], gameType: string, maxPlayers = 1): GameDefinitionLike {
  return {
    gameClass: cls,
    gameType,
    minPlayers: 1,
    maxPlayers,
  };
}

function scoreOf(snapshot: GameStateSnapshot): unknown {
  return snapshotTree(snapshot).attributes.score;
}

abstract class ScoreGame extends Game<ScoreGame, Player> {
  score = 0;
  moves = 0;

  constructor(options: GameOptions) {
    super(options);
    this.registerAction(
      Action.create('act').execute(() => {
        this.score += 1;
        this.moves += 1;
        return { success: true };
      }),
    );
  }
}

const seatOne = (ctx: { game: Game }) => ctx.game.getPlayer(1)!;

class ContinueLoopGame extends ScoreGame {
  constructor(options: GameOptions) {
    super(options);
    this.setFlow({
      root: loop({
        name: 'turn-loop',
        while: (ctx) => (ctx.game as ContinueLoopGame).moves < 4,
        maxIterations: 10,
        do: sequence(
          execute(() => {}),
          actionStep({ name: 'act-step', actions: ['act'], player: seatOne, turnScope: 'continue' }),
        ),
      }),
    });
  }
}

class RestartLoopGame extends ScoreGame {
  constructor(options: GameOptions) {
    super(options);
    this.setFlow({
      root: loop({
        name: 'turn-loop',
        while: (ctx) => (ctx.game as RestartLoopGame).moves < 4,
        maxIterations: 10,
        do: actionStep({ name: 'act-step', actions: ['act'], player: seatOne, turnScope: 'restart' }),
      }),
    });
  }
}

class UndeclaredLoopGame extends ScoreGame {
  constructor(options: GameOptions) {
    super(options);
    this.setFlow({
      root: loop({
        name: 'turn-loop',
        while: (ctx) => (ctx.game as UndeclaredLoopGame).moves < 4,
        maxIterations: 10,
        do: actionStep({ name: 'act-step', actions: ['act'], player: seatOne }),
      }),
    });
  }
}

class SequenceTurnGame extends ScoreGame {
  constructor(options: GameOptions) {
    super(options);
    this.registerAction(
      Action.create('finish').execute(() => {
        this.score += 10;
        this.moves += 1;
        return { success: true };
      }),
    );
    this.setFlow({
      root: sequence(
        actionStep({ name: 'first', actions: ['act'], player: seatOne }),
        actionStep({ name: 'second', actions: ['act'], player: seatOne, turnScope: 'continue' }),
        actionStep({ name: 'third', actions: ['finish'], player: seatOne, turnScope: 'continue' }),
      ),
    });
  }
}

class AlternatingGame extends ScoreGame {
  constructor(options: GameOptions) {
    super(options);
    this.setFlow({
      root: loop({
        name: 'game-loop',
        while: (ctx) => (ctx.game as AlternatingGame).moves < 4,
        maxIterations: 10,
        do: eachPlayer({
          name: 'seats',
          do: actionStep({ name: 'place', actions: ['act'] }),
        }),
      }),
    });
  }
}

async function act(session: ReturnType<typeof createHeadlessSession>, seat = 1) {
  return session.send(seat, { type: 'action', actionName: 'act', player: seat, args: {} });
}

async function undo(session: ReturnType<typeof createHeadlessSession>, seat = 1) {
  return session.send(seat, { type: 'undo', player: seat });
}

describe("turnScope: 'continue' gives a re-entered step real undo reach", () => {
  it('rewinds the whole run of the turn, not just nothing', async () => {
    const session = createHeadlessSession(def(ContinueLoopGame, 'continue-loop'), opts);
    await session.start();

    expect(scoreOf(succeeded(await act(session)).snapshot)).toBe(1);
    expect(scoreOf(succeeded(await act(session)).snapshot)).toBe(2);
    const third = succeeded(await act(session));
    expect(scoreOf(third.snapshot)).toBe(3);

    const rewound = succeeded(await undo(session));
    expect(rewound.success).toBe(true);
    expect(scoreOf(rewound.snapshot)).toBe(0);
  });

  it('publishes the run length as moveCount at every decision point', async () => {
    const session = createHeadlessSession(def(ContinueLoopGame, 'continue-loop'), opts);
    await session.start();

    const counts: Array<number | undefined> = [];
    for (let i = 0; i < 3; i++) {
      const result = succeeded(await act(session));
      counts.push((result.snapshot as { flowState?: { moveCount?: number } })?.flowState?.moveCount);
    }
    expect(counts).toEqual([1, 2, 3]);
  });

  it('carries across a sequence of DIFFERENT steps, which repeatUntil cannot express', async () => {
    const session = createHeadlessSession(def(SequenceTurnGame, 'sequence-turn'), opts);
    await session.start();

    expect(scoreOf(succeeded(await act(session)).snapshot)).toBe(1);
    expect(scoreOf(succeeded(await act(session)).snapshot)).toBe(2);

    const rewound = succeeded(await undo(session));
    expect(rewound.success).toBe(true);
    expect(scoreOf(rewound.snapshot)).toBe(0);
  });
});

describe("turnScope: 'restart' keeps each entry its own turn", () => {
  it('reaches back nothing, and says so in the refusal', async () => {
    const session = createHeadlessSession(def(RestartLoopGame, 'restart-loop'), opts);
    await session.start();

    await act(session);
    await act(session);

    const refused = await undo(session);
    expect(refused.success).toBe(false);
    expect((refused as { error?: string }).error).toBe('No actions to undo');
  });
});

describe('an undeclared same-seat re-entry is loud, not a silent zero', () => {
  beforeEach(() => {
    _clearShownWarnings();
  });
  afterEach(() => {
    _clearShownWarnings();
  });

  it('warns in dev the first time the flow reaches the shape', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const session = createHeadlessSession(def(UndeclaredLoopGame, 'undeclared-loop'), opts);
      await session.start();

      expect(warn).not.toHaveBeenCalled();

      expect((await act(session)).success).toBe(true);
      expect(warn).toHaveBeenCalledTimes(1);

      expect((await act(session)).success).toBe(true);
      expect(warn).toHaveBeenCalledTimes(1);

      const message = warn.mock.calls[0]?.[0] as string;
      expect(message).toContain('[BoardSmith]');
      expect(message).toContain("Flow step 'act-step'");
      expect(message).toContain('seat 1');
      expect(message).toContain("turnScope: 'continue'");
      expect(message).toContain("turnScope: 'restart'");
    } finally {
      warn.mockRestore();
    }
  });

  it('refuses the undo with the reason, not with the misleading "No actions to undo"', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const session = createHeadlessSession(def(UndeclaredLoopGame, 'undeclared-loop'), opts);
      await session.start();

      await act(session);
      await act(session);

      const refused = await undo(session);
      expect(refused.success).toBe(false);
      const message = (refused as { error?: string }).error ?? '';
      expect(message).not.toBe('No actions to undo');
      expect(message).toContain("flow step 'act-step'");
      expect(message).toContain("turnScope: 'continue'");
      expect(message).toContain("turnScope: 'restart'");
    } finally {
      warn.mockRestore();
    }
  });
});

describe('alternating seats are not ambiguous and are left alone', () => {
  it('needs no declaration and still refuses undo once the turn has passed', async () => {
    const session = createHeadlessSession(def(AlternatingGame, 'alternating', 2), twoSeatOpts);
    await session.start();

    const first = await act(session, 1);
    expect(first.success).toBe(true);

    const refused = await undo(session, 1);
    expect(refused.success).toBe(false);
    expect((refused as { error?: string }).error).toBe("It's not your turn");

    const second = await act(session, 2);
    expect(second.success).toBe(true);
  });
});
