import { describe, expect, it } from 'vitest';
import { Action, Game, Player, actionStep, loop, sequence, type GameOptions } from '../../engine/index.js';
import { executeOp, type GameDefinitionLike } from '../../session/index.js';
import { boundaryKeyOf } from '../../session/testing/boundary-stamp.js';
import { reloadTableRules } from './table-rules-reload.js';

const STEPS = () => sequence(
  actionStep({ name: 'a', actions: ['bump'], turnScope: 'restart' }),
  actionStep({ name: 'b', actions: ['bump'], turnScope: 'restart' }),
  actionStep({ name: 'c', actions: ['bump'], turnScope: 'restart' }),
);
const LOOPED = () => sequence(loop({ name: 'rounds', maxIterations: 5, do: actionStep({ name: 'a', actions: ['bump'], turnScope: 'restart' }) }));

function counterGame(flow: () => ReturnType<typeof sequence>) {
  return class CounterGame extends Game<CounterGame, Player> {
    constructor(options: GameOptions) {
      super(options);
      this.registerAction(Action.create('bump').execute(() => {}));
      this.setFlow({ root: flow() });
    }
  };
}

const tutorial = { learnerSeat: 1, steps: [{ id: 'bump', gate: { action: 'bump' } }, { id: 'again', gate: { action: 'bump' } }] };
const before: GameDefinitionLike = { gameClass: counterGame(STEPS), gameType: 'counter', minPlayers: 1, maxPlayers: 1, bot: {}, tutorial };
const edited: GameDefinitionLike = { ...before, gameClass: counterGame(LOOPED) };

async function twoMovesIn(definition: GameDefinitionLike, started: Awaited<ReturnType<typeof executeOp<'start'>>>) {
  if (!started.success) throw new Error(started.error);
  let snapshot = started.snapshot;
  for (let move = 0; move < 2; move++) {
    const moved = await executeOp(definition, { playerCount: 1 }, snapshot, null, {
      type: 'action', actionName: 'bump', player: 1, args: {}, boundaryKey: boundaryKeyOf(snapshot),
    });
    if (!moved.success) throw new Error(moved.error);
    snapshot = moved.snapshot;
  }
  return snapshot;
}

describe('reloading the rules of a dev game whose saved position no longer fits them', () => {
  it('refuses to replay a tutorial-mode game, since a replay would skip the tutorial and its setup', async () => {
    const options = { playerCount: 1 };
    const snapshot = await twoMovesIn(before, await executeOp(before, options, null, null, { type: 'start', tutorial: true }));

    const reload = await reloadTableRules(edited, options, snapshot, { now: 0, tutorial: true });

    expect(reload.kind).toBe('failed');
    expect(reload.kind === 'failed' && reload.reason).toMatch(/tutorial/);
  });

  it('refuses to replay a game started from a scenario, since a replay would start from the normal deal (#1988)', async () => {
    const options = { playerCount: 1 };
    const fromScenario: GameDefinitionLike = { ...before, scenarios: { 'Ready to bump': () => {} } };
    const snapshot = await twoMovesIn(
      fromScenario,
      await executeOp(fromScenario, options, null, null, { type: 'start' }, { scenario: 'Ready to bump' }),
    );

    const reload = await reloadTableRules({ ...fromScenario, gameClass: counterGame(LOOPED) }, options, snapshot, { now: 0, scenario: true });

    expect(reload.kind).toBe('failed');
    expect(reload.kind === 'failed' && reload.reason).toMatch(/game started from a scenario cannot be replayed/);
  });
});
