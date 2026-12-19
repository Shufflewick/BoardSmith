import { describe, expect, it } from 'vitest';
import { advance, canUndo, defineSchema, due, expire, finish, offers, play, rulesFor, start, value, type Json, type Played, type State, type StateOf, type UndoRow } from '../index.js';
import { DEPLOY_SECONDS, schema, skirmish } from './skirmish.js';

type Skirmish = State<StateOf<typeof schema>>;

function submitted(state: Skirmish, seat: number, move: string, picks: Record<string, unknown> = {}): Skirmish {
  const result = play(skirmish, state, { seat, move, picks, step: state.steps[seat]! });
  if (!result.ok) throw new Error(result.reason);
  return result.state;
}

// What a host does with work the game hands over: runs it a unit at a time, then hands back the result.
function fought(state: Skirmish): Played<StateOf<typeof schema>, unknown> {
  const { work } = due(skirmish, state);
  if (work === null) throw new Error('No work is waiting.');
  let progress: Json | undefined;
  for (;;) {
    const unit = advance(skirmish, { work: work.name, input: work.input, ...(progress === undefined ? {} : { progress }) });
    if ('result' in unit) return finish(skirmish, state, { work: work.name, input: work.input, result: unit.result });
    progress = unit.progress;
  }
}

describe('a timed deployment, its idle move, and a battle the platform fights', () => {
  const first = start(skirmish, { seed: 'skirmish', seats: 2 }).state;

  it('tells the platform the window, its length and the idle move it plays', () => {
    expect(due(skirmish, first)).toEqual({ timer: { window: 1, seconds: DEPLOY_SECONDS, idle: 'ready' }, work: null });
  });

  it('plays the idle move for a seat whose time ran out, which no one can take back', () => {
    const deployed = submitted(first, 1, 'deploy', { troops: 3 });
    const expired = expire(skirmish, deployed, { seat: 1, window: 1 });
    if (!expired.ok) throw new Error(expired.reason);
    expect(expired.state.data.ready[1]).toBe(true);
    expect(expired.undo).toMatchObject({ seat: 1, move: 'ready', fence: 'Your time ran out, so your moves before it cannot be taken back.' });
    expect(canUndo(skirmish, expired.state, [expired.undo], 1)).toBe('Your time ran out, so your moves before it cannot be taken back.');
    expect(expire(skirmish, expired.state, { seat: 1, window: 1 })).toEqual({ ok: false, reason: 'Seat 1 has no Ready to make now, so its time running out changes nothing.' });
    expect(expire(skirmish, deployed, { seat: 2, window: 0 })).toEqual({ ok: false, reason: 'This time limit is for a window the game has left.' });
  });

  it('pauses every move while the battle is fought, and refuses a seat that submits its result', () => {
    const locked = submitted(submitted(submitted(first, 1, 'deploy', { troops: 5 }), 1, 'ready'), 2, 'ready');
    expect(due(skirmish, locked)).toEqual({ timer: null, work: { name: 'battle', input: { round: 1, troops: [5, 0] } } });
    expect(offers(skirmish, locked)[1]!.moves).toMatchObject([{ move: 'cheer', available: false, reason: 'Waiting on the battle.' }]);
    expect(play(skirmish, locked, { seat: 1, move: 'battle', picks: { winner: 1 }, step: locked.steps[1]! })).toEqual({ ok: false, reason: 'This game has no move named "battle".' });
    expect(play(skirmish, locked, { seat: 1, move: 'cheer', picks: {}, step: locked.steps[1]! })).toEqual({ ok: false, reason: 'The game is waiting on the battle.' });
  });

  it('applies the battle as the platform’s move, opens the next window with the replay added, and fences undo', () => {
    const deployed = submitted(first, 1, 'deploy', { troops: 5 });
    const readied = play(skirmish, deployed, { seat: 1, move: 'ready', picks: {}, step: deployed.steps[1]! });
    if (!readied.ok) throw new Error(readied.reason);
    const locked = submitted(readied.state, 2, 'ready');
    const result = fought(locked);
    if (!result.ok) throw new Error(result.reason);
    expect(result.state.data).toMatchObject({ round: 2, battle: null, wins: { 1: 1, 2: 0 }, ready: { 1: false, 2: false } });
    expect(result.log).toEqual([{ what: 'Round 1: seat 1 won.' }]);
    expect(result.undo).toMatchObject({ seat: 0, move: 'battle', fence: 'The game went on with the result of the battle, so no move before it can be taken back.' });
    const rows: UndoRow[] = [readied.undo, result.undo];
    expect(canUndo(skirmish, result.state, rows, 1)).toBe("Another player's move since then changed what you may do, so your earlier moves cannot be taken back.");
    expect(due(skirmish, result.state).timer).toEqual({ window: 2, seconds: DEPLOY_SECONDS + 5, idle: 'ready' });
  });

  it('refuses a result worked out for another battle than the one waiting', () => {
    const locked = submitted(submitted(first, 1, 'ready'), 2, 'ready');
    expect(finish(skirmish, locked, { work: 'battle', input: { round: 0, troops: [0, 0] }, result: { winner: 0, ticks: 0 } })).toEqual({
      ok: false,
      reason: 'This result was worked out for another the battle than the one the game waits on.',
    });
    expect(finish(skirmish, first, { work: 'battle', input: null, result: null })).toEqual({ ok: false, reason: 'The game is not waiting on the battle.' });
    expect(finish(skirmish, first, { work: 'siege', input: null, result: null })).toEqual({ ok: false, reason: 'This game has no work named "siege".' });
  });

  it('refuses a game whose work shares a move’s name, so no seat can reach the platform’s move', () => {
    const rules = rulesFor(defineSchema({ n: value<number>() }));
    const battle = rules.move({ label: 'Battle', who: () => 1 }).apply(() => {});
    const work = rules.work({ label: 'the battle', input: () => null as number | null, advance: () => ({ result: 0 }), apply: () => {} });
    expect(() => rules.game({ name: 'Clash', players: { min: 1, max: 1 }, setup: () => ({ n: 0 }), moves: { battle }, work: { battle: work } })).toThrow(
      'Clash has a move and work both named battle. Give the work its own name, so no seat can submit its result.',
    );
  });

  it('refuses a unit of work that neither goes on nor finishes', () => {
    const rules = rulesFor(defineSchema({ n: value<number>() }));
    const stuck = rules.work({ label: 'the count', input: (state) => state.n, advance: () => ({}), apply: () => {} });
    const game = rules.game({ name: 'Count', players: { min: 1, max: 1 }, setup: () => ({ n: 0 }), moves: {}, work: { stuck } });
    expect(() => advance(game, { work: 'stuck', input: 0 })).toThrow('The work "stuck" returned neither progress nor a result. Return { progress } to go on, or { result } once it is done.');
  });

  it('types the idle move as one of the game’s moves that takes no picks', () => {
    const rules = rulesFor(defineSchema({ n: value<number>() }));
    const pick = rules.move({ label: 'Pick', who: () => 1 }).number('n', () => ({ min: 0, max: 1 })).apply(() => {});
    const pass = rules.move({ label: 'Pass', who: () => 1 }).apply(() => {});
    const game = (idle: 'pass') => rules.game({ name: 'Clock', players: { min: 1, max: 1 }, setup: () => ({ n: 0 }), moves: { pick, pass }, timer: () => ({ window: 1, seconds: 1, idle }) });
    expect(game('pass').timer).toBeDefined();
    // @ts-expect-error A move that takes picks cannot be the idle move: the platform has nothing to pick with.
    rules.game({ name: 'Clock', players: { min: 1, max: 1 }, setup: () => ({ n: 0 }), moves: { pick, pass }, timer: () => ({ window: 1, seconds: 1, idle: 'pick' }) });
  });
});
