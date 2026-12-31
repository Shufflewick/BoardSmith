import { describe, expect, it } from 'vitest';
import type { SoloMove } from '../ui/host/format.js';
import { battled, crowd, race, type Race } from './solo-games.test-helper.js';
import { defineSchema, rulesFor, value } from './index.js';
import { createSoloRun } from './solo.js';

type Run = ReturnType<typeof createSoloRun>;
const dataOf = (run: Run) => run.shown().view.data as unknown as Race;
const stepOf = (run: Run) => run.shown().view.offers!.step;
const move = (run: Run, name: string, picks: Record<string, unknown> = {}) => {
  const played = run.play({ move: name, picks, step: stepOf(run) });
  if (!played.ok) throw new Error(played.reason);
  return played.events;
};
// The work and the bots' moves, one at a time, until the player is to act.
const settle = (run: Run) => {
  while (run.step() !== null);
};
const ending = (run: Run) => run.shown().ending;
// Plays to the end, taking one roll back on the way.
const played = (seed: string): Run => {
  const run = createSoloRun(race, { seed, moves: [] });
  move(run, 'add');
  expect(run.undo({ step: stepOf(run) })).toEqual({ ok: true });
  while (ending(run) === null) {
    move(run, 'roll', { dice: 1 });
    move(run, 'done');
    settle(run);
  }
  return run;
};

describe('a solo run', () => {
  it('seats the player first and has the bot play the other seat, listing both in the order made', () => {
    const run = createSoloRun(race, { seed: 'one', moves: [] });
    expect(run.step()).toBeNull();
    move(run, 'roll', { dice: 2 });
    move(run, 'done');
    settle(run);
    const { moves } = run.run();
    expect(moves.slice(0, 2)).toEqual([{ seat: 1, move: 'roll', picks: { dice: 2 } }, { seat: 1, move: 'done', picks: {} }]);
    expect(moves.slice(2).map(({ seat }) => seat)).toEqual(moves.slice(2).map(() => 2));
    expect(moves.at(-1)).toEqual({ seat: 2, move: 'done', picks: {} });
    expect(dataOf(run).turn).toBe(1);
  });

  it('deals the same game and the same replies from a seed, so everyone given it plays the same challenge', () => {
    expect(played('shared').run()).toEqual(played('shared').run());
    expect(dataOf(played('other')).rolls).not.toEqual(dataOf(played('shared')).rolls);
  });

  it('comes to the same ending when its whole move list is replayed, the move taken back included', () => {
    const run = played('replayed');
    expect(run.run().moves).toContainEqual({ seat: 1, undo: true });
    const replay = createSoloRun(race, structuredClone(run.run()));
    expect(ending(replay)).toEqual(ending(run));
    expect(ending(replay)).not.toBeNull();
    expect(replay.shown()).toEqual(run.shown());
  });

  it('goes on from any point it was left at as if it never had been', () => {
    const whole = played('left');
    for (let left = 0; left <= whole.run().moves.length; left += 1) {
      const run = createSoloRun(race, { seed: 'left', moves: whole.run().moves.slice(0, left) });
      settle(run);
      expect(run.run().moves).toEqual(whole.run().moves.slice(0, run.run().moves.length));
    }
  });

  it('meets the same bot whether or not a move was taken back first, so an undo never shops for a better reply', () => {
    const replies = [0, 1, 2].map((undos) => {
      const run = createSoloRun(race, { seed: 'shop', moves: [] });
      for (let undone = 0; undone < undos; undone += 1) {
        move(run, 'add');
        run.undo({ step: stepOf(run) });
      }
      move(run, 'add');
      move(run, 'done');
      settle(run);
      return run.run().moves.filter(({ seat }) => seat === 2);
    });
    expect(replies[0]!.length).toBeGreaterThan(1);
    expect(replies).toEqual([replies[0], replies[0], replies[0]]);
  });

  it('takes the log lines of a move taken back out of the log, and offers no undo with nothing to take back', () => {
    const run = createSoloRun(race, { seed: 'log', moves: [] });
    expect(run.shown().view.canUndo).toBe(false);
    move(run, 'add');
    expect(run.shown().log).toEqual(['Seat 1 added one.']);
    expect(run.shown().view.canUndo).toBe(true);
    run.undo({ step: stepOf(run) });
    expect(run.shown().log).toEqual([]);
  });

  it('gives the player the events of each move, and lists nothing the rules refused', () => {
    const run = createSoloRun(race, { seed: 'told', moves: [] });
    expect(run.play({ move: 'done', picks: {}, step: stepOf(run) })).toEqual({ ok: false, reason: 'Roll first.' });
    expect(run.undo({ step: stepOf(run) })).toEqual({ ok: false, reason: 'You have no moves to take back.' });
    expect(run.run().moves).toEqual([]);
    expect(move(run, 'roll', { dice: 1 })).toEqual([{ type: 'rolled', by: 1 }]);
  });

  it('gives the player the events of the setup at the start of a new run, and none when one is gone on with (#2265)', () => {
    const dealt: typeof race = { ...race, after: (draft, { emit }) => draft.left === 2 && draft.total === 0 && emit({ type: 'rolled', by: 0 }) };
    const run = createSoloRun(dealt, { seed: 'told', moves: [] });
    expect(run.opening).toEqual([{ type: 'rolled', by: 0 }]);
    move(run, 'roll', { dice: 1 });
    expect(createSoloRun(dealt, run.run()).opening).toEqual([]);
  });

  it.each<[string, SoloMove]>([
    ['a move the rules refuse', { seat: 1, move: 'done', picks: {} }],
    ['a move they do not have', { seat: 1, move: 'jump', picks: {} }],
    ['a seat the game does not have', { seat: 7, move: 'roll', picks: { dice: 1 } }],
    ['an undo of nothing', { seat: 1, undo: true }],
  ])('says which move of a saved run does not replay: %s', (_what, bad) => {
    expect(() => createSoloRun(race, { seed: 'old', moves: [bad] })).toThrow(/^This run cannot be resumed: move 1 of it no longer plays in Race\. It may have been made in another version of the game\. /);
  });
});

// Fights the battle, so the next deployment's time starts.
const settleWork = (run: Run) => {
  while (run.timer() === null) run.step();
};

describe("a solo run's work and time limit", () => {
  it('runs the work a move leaves as a step of its own, which its list leaves out and its replay runs again', () => {
    const run = createSoloRun(battled, { seed: 'war', moves: [] });
    move(run, 'deploy', { troops: 3 });
    move(run, 'ready');
    // The bot's own ready leaves the battle to fight.
    expect(run.step()).not.toBeNull();
    expect(run.shown().view.data).toMatchObject({ battle: { round: 1 } });
    // A replay fights the battle before the next entry, so nothing may come between them.
    expect(run.shown().view.canUndo).toBe(false);
    expect(run.undo({ step: stepOf(run) })).toEqual({ ok: false, reason: 'Waiting on the battle.' });
    run.step();
    expect(run.shown().view.data).toMatchObject({ battle: null, round: 2, wins: { 1: 1 } });
    move(run, 'deploy', { troops: 1 });
    expect(run.run().moves.map((made) => ('move' in made ? made.move : 'undo'))).toEqual(['deploy', 'ready', 'ready', 'deploy']);
    expect(createSoloRun(battled, run.run()).shown().view.data).toEqual(run.shown().view.data);
  });

  it('makes the idle move of every seat still holding it when time runs out, listed as moves that replay', () => {
    const run = createSoloRun(battled, { seed: 'slow', moves: [] });
    expect(run.timer()).toMatchObject({ window: 1, seconds: 30, idle: 'ready' });
    expect(run.expire(1)).toEqual([]);
    expect(run.expire(1)).toBeNull();
    expect(run.run().moves).toEqual([{ seat: 1, move: 'ready', picks: {}, timedOut: true }, { seat: 2, move: 'ready', picks: {}, timedOut: true }]);
    settleWork(run);
    expect(createSoloRun(battled, run.run()).run()).toEqual(run.run());
  });

  it('stops bots that always have a move until the player makes one', () => {
    const run = createSoloRun(battled, { seed: 'cheers', moves: [] });
    let made = 0;
    while (run.step() !== null) made += 1;
    expect(made).toBe(50);
    move(run, 'cheer');
    expect(run.step()).not.toBeNull();
  });

  it('still refuses to take back a move made because time ran out once the run is resumed', () => {
    const run = createSoloRun(waiting, { seed: 'late', moves: [] });
    run.expire('open');
    for (const at of [run, createSoloRun(waiting, run.run())]) {
      expect(at.shown().view.canUndo).toBe(false);
      expect(at.undo({ step: stepOf(at) })).toEqual({ ok: false, reason: 'Your time ran out, so your moves before it cannot be taken back.' });
    }
  });

  it('refuses a saved run that says time ran out when no time limit made the move', () => {
    const saved = { seed: 'forged', moves: [{ seat: 1, move: 'cheer', picks: {}, timedOut: true as const }] };
    expect(() => createSoloRun(battled, saved)).toThrow(/^This run cannot be resumed: move 1 /);
    expect(() => createSoloRun(crowd, saved)).toThrow(/^This run cannot be resumed: move 1 /);
  });
});

const waitingRules = rulesFor(defineSchema({ passes: value<number>() }));
// The player's own moves change nobody else's, so only time running out fences them.
const waiting = waitingRules.game({
  name: 'Waiting',
  players: { min: 1, max: 1 },
  setup: () => ({ passes: 0 }),
  timer: () => ({ window: 'open', seconds: 10, idle: 'pass' }),
  moves: {
    pass: waitingRules.move({ label: 'Pass', who: () => 1 }).apply(({ draft }) => {
      draft.passes += 1;
    }),
  },
});

describe("a solo run's bots", () => {
  it('take turns, so one that always has a move leaves the others theirs, on from where they were when the run was left', () => {
    const run = createSoloRun(crowd, { seed: 'crowd', moves: [] });
    for (let step = 0; step < 4; step += 1) run.step();
    const seats = ({ moves }: { moves: readonly SoloMove[] }) => moves.map(({ seat }) => seat);
    expect(seats(run.run())).toEqual([2, 3, 2, 3]);
    const resumed = createSoloRun(crowd, { seed: 'crowd', moves: run.run().moves.slice(0, 3) });
    resumed.step();
    expect(resumed.run()).toEqual(run.run());
  });

  it('still wait for the player after a run they stopped in is resumed', () => {
    const run = createSoloRun(crowd, { seed: 'patient', moves: [] });
    settle(run);
    expect(run.run().moves).toHaveLength(50);
    const resumed = createSoloRun(crowd, run.run());
    expect(resumed.step()).toBeNull();
    move(resumed, 'cheer');
    expect(resumed.step()).not.toBeNull();
  });

  it('end a run whose game never comes back to the player, saying so', () => {
    const run = createSoloRun(crowd, { seed: 'endless', moves: [] });
    move(run, 'ready');
    expect(() => settle(run)).toThrow('The bots made 1000 moves in a row and the game never came back to you.');
  });

  it('leave a player who has only moves they need not make to choose one', () => {
    const rules = rulesFor(defineSchema({ waves: value<number>() }));
    const wave = rules.move({ label: 'Wave', who: () => 1, optional: true }).apply(({ draft }) => {
      draft.waves += 1;
    });
    const run = createSoloRun(rules.game({ name: 'Waves', players: { min: 1, max: 1 }, setup: () => ({ waves: 0 }), moves: { wave } }), { seed: 'idle', moves: [] });
    expect(run.step()).toBeNull();
    move(run, 'wave');
    expect(run.step()).toBeNull();
  });
});
