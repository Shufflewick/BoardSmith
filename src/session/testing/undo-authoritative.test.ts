import { describe, it, expect } from 'vitest';
import { createHeadlessSession } from '../../testing/headless-session.js';
import { collectTurnsFixtureDefinition } from './fixtures/collect-turns-fixture.js';
import {
  Game,
  Player,
  Action,
  sequence,
  actionStep,
  execute,
  loop,
  type GameOptions,
} from '../../engine/index.js';
import type { GameDefinitionLike, OpResult } from '../stateless-ops.js';
import { succeeded } from '../op-result.test-helper.js';
import { snapshotFlowState, snapshotTree, type GameStateSnapshot } from '../../engine/utils/index.js';

const gameOptions = { playerCount: 2, seed: 't' };

type ValidElement = { id: number; display?: string };

function spaceChildIds(snapshot: GameStateSnapshot, spaceName: string): number[] {
  const walk = (node: any): any => {
    if (node?.name === spaceName) return node;
    for (const c of node?.children ?? []) {
      const found = walk(c);
      if (found) return found;
    }
    return null;
  };
  const space = walk(snapshotTree(snapshot));
  return (space?.children ?? []).map((c: any) => c.id as number);
}

function currentPlayer(result: OpResult): number | undefined {
  if (!result.success || !('snapshot' in result)) return undefined;
  return snapshotFlowState(result.snapshot)?.currentPlayer;
}

describe('authoritative undo across a prior pending mutation (155-03 contract)', () => {
  it('the mid-turn cross-frame undo is granted and stops at this turn\'s start -- explore+collect (turn N-1) survives untouched', async () => {
    const session = createHeadlessSession(collectTurnsFixtureDefinition, gameOptions);
    await session.start();

    const explore = succeeded(await session.send(1, { type: 'action', actionName: 'explore', player: 1, args: {} }));
    expect(explore.success).toBe(true);

    const choices = succeeded(await session.send(1, {
      type: 'resolveChoices', actionName: 'collect', player: 1, selectionName: 'item', args: {},
    }));
    expect(choices.success).toBe(true);
    const collectedId = ((choices.validElements as ValidElement[]) ?? [])[0].id;

    const collect = succeeded(await session.send(1, {
      type: 'selectionStep', player: 1, selectionName: 'item', value: collectedId,
      actionName: 'collect',
    }));
    expect(collect.success).toBe(true);
    expect(collect.actionComplete).toBe(true);
    expect(spaceChildIds(collect.snapshot, 'held-1')).toContain(collectedId);

    const p1pass = await session.send(1, { type: 'action', actionName: 'pass', player: 1, args: {} });
    expect(p1pass.success).toBe(true);
    expect(currentPlayer(p1pass)).toBe(2);

    const p2a = await session.send(2, { type: 'action', actionName: 'pass', player: 2, args: {} });
    expect(p2a.success).toBe(true);
    const p2b = await session.send(2, { type: 'action', actionName: 'pass', player: 2, args: {} });
    expect(p2b.success).toBe(true);
    expect(currentPlayer(p2b)).toBe(1);

    const p1turn3 = await session.send(1, { type: 'action', actionName: 'pass', player: 1, args: {} });
    expect(p1turn3.success).toBe(true);
    expect(currentPlayer(p1turn3)).toBe(1);

    const undo = succeeded(await session.send(1, { type: 'undo', player: 1 }));
    expect(undo.success).toBe(true);

    expect(currentPlayer(undo)).toBe(1);

    expect(spaceChildIds(undo.snapshot, 'held-1')).toContain(collectedId);
  });
});

// collect-turns steps are single-move, so this fixture keeps one step open for two moves to offer undo mid-frame

class TwoMoveTurnGame extends Game<TwoMoveTurnGame, Player> {
  activeSeat = 1;
  movesThisTurn = 0;
  score = 0;

  constructor(options: GameOptions) {
    super(options);

    this.registerAction(Action.create('move').execute(() => {
      this.movesThisTurn++;
      this.score += 1;
      return { success: true };
    }));

    const activePlayer = (ctx: { game: Game }) =>
      ctx.game.getPlayer((ctx.game as TwoMoveTurnGame).activeSeat)!;

    this.setFlow({
      root: loop({
        maxIterations: 1000,
        do: sequence(
          actionStep({
            actions: ['move'],
            player: activePlayer,
            repeatUntil: (ctx) => (ctx.game as TwoMoveTurnGame).movesThisTurn >= 2,
          }),
          execute((ctx) => {
            const game = ctx.game as TwoMoveTurnGame;
            game.movesThisTurn = 0;
            game.activeSeat = game.activeSeat >= game.players.length ? 1 : game.activeSeat + 1;
          }),
        ),
      }),
    });
  }
}

const twoMoveTurnFixtureDefinition: GameDefinitionLike = {
  gameClass: TwoMoveTurnGame,
  gameType: 'two-move-turn',
  minPlayers: 2,
  maxPlayers: 2,
};

describe('undo within the currently-active action-step frame (positive case, 155-03)', () => {
  it('one undo, mid-frame, removes exactly the pending move -- a prior turn is untouched', async () => {
    const session = createHeadlessSession(twoMoveTurnFixtureDefinition, { playerCount: 2, seed: 't' });
    await session.start();

    expect((await session.send(1, { type: 'action', actionName: 'move', player: 1, args: {} })).success).toBe(true);
    const p1turnEnd = await session.send(1, { type: 'action', actionName: 'move', player: 1, args: {} });
    expect(p1turnEnd.success).toBe(true);
    expect(currentPlayer(p1turnEnd)).toBe(2);

    const p2move1 = succeeded(await session.send(2, { type: 'action', actionName: 'move', player: 2, args: {} }));
    expect(p2move1.success).toBe(true);
    expect(currentPlayer(p2move1)).toBe(2);
    expect(snapshotTree(p2move1.snapshot).attributes.score).toBe(3);

    const undo = succeeded(await session.send(2, { type: 'undo', player: 2 }));
    expect(undo.success).toBe(true);

    expect(snapshotTree(undo.snapshot).attributes.score).toBe(2);
  });
});
