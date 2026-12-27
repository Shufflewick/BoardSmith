import { describe, expect, it } from 'vitest';
import { audienceOf, changedPartitions, defineSchema, partitionsOf, residentState, rulesFor, schemaFromJson, start, value, view, viewOf, wakes, type GameResult, type Json, type State } from './index.js';
import { hall } from './examples/hall.js';
import { campfire, MS_PER_LOG } from './examples/campfire.js';
import { notes } from './examples/notes.js';
import { frontier } from './examples/frontier.js';
import { DAY_MS, season, STEWARD } from './examples/season.js';
import { rulesWire } from './wire.js';
import { checkers } from './examples/checkers.js';
import { cribbage } from './examples/cribbage.js';
import { skirmish } from './examples/skirmish.js';

// What a host gets across the sandbox boundary: plain JSON, nothing frozen and nothing shared.
const sent = <X>(value: X): X => JSON.parse(JSON.stringify(value)) as X;

describe('the rules wire', () => {
  const wire = rulesWire(checkers);

  it('plays from plain JSON state, as a host holding no game code sends it', () => {
    const started = sent(wire.setup({ seed: 'wire', seats: 2, options: {} }));
    expect(started.state).toEqual(start(checkers, { seed: 'wire', seats: 2 }).state);
    expect(started.offers[1]!.moves.map((offer) => offer.move)).toEqual(['move', 'endTurn']);
    const { pieces } = started.state.data as { pieces: Record<string, { square: string }> };
    const piece = Object.keys(pieces).find((id) => pieces[id]!.square === 'b6')!;
    expect(sent(wire.nextPick(started.state, { seat: 1, move: 'move', picks: { piece } }))).toMatchObject({ ok: true, next: { name: 'path', options: [['a5'], ['c5']] } });
    const moved = sent(wire.play(started.state, { seat: 1, move: 'move', picks: { piece, path: ['a5'] }, step: 0 }));
    if (!moved.ok) throw new Error(moved.reason);
    expect(moved.offers).toEqual(sent(wire.offers(moved.state)));
    expect(wire.canUndo(moved.state, [moved.undo], 1)).toBe(true);
    const undone = sent(wire.undo(moved.state, [moved.undo], { seat: 1, step: moved.state.steps[1]! }));
    if (!undone.ok) throw new Error(undone.reason);
    expect(undone.state.data).toEqual(started.state.data);
    expect(undone.offers).toEqual(sent(wire.offers(undone.state)));
    expect(sent(wire.play(started.state, { seat: 2, move: 'move', picks: {}, step: 0 }))).toEqual({ ok: false, reason: 'Move is not yours to make now.' });
  });

  it('refuses a seat a host sends as text, naming it as sent', () => {
    const { state } = sent(wire.setup({ seed: 'wire', seats: 2, options: {} }));
    const refused = { ok: false, reason: 'There is no seat "1" in this game.' };
    expect(sent(wire.play(state, { seat: '1' as never, move: 'endTurn', picks: {}, step: 0 }))).toEqual(refused);
    expect(sent(wire.undo(state, [], { seat: '1' as never, step: 0 }))).toEqual(refused);
    expect(wire.canUndo(state, [], '1' as never)).toBe(refused.reason);
    expect(sent(wire.nextPick(state, { seat: '1' as never, move: 'move', picks: {} }))).toEqual(refused);
    expect(sent(wire.expire(state, { seat: '1' as never, window: 0 }))).toEqual(refused);
    const schema = schemaFromJson(sent(wire.schema));
    expect(() => viewOf(schema, state, '1' as never)).toThrow('There is no seat "1" in this game');
    expect(() => wire.derived(viewOf(schema, state, 'spectator'), { view: viewOf(schema, state, 1), seat: '1' as never })).toThrow('There is no seat "1" in this game.');
    expect(sent(wire.bot({ view: viewOf(schema, state, 1), seats: 2, seat: '1' as never, seed: 'bot', level: 'easy' }))).toEqual(refused);
  });

  it('ships the schema and the derived values the host sends with each view', () => {
    const cribbageWire = rulesWire(cribbage);
    const { state } = sent(cribbageWire.setup({ seed: 'wire', seats: 2, options: { target: 61 } }));
    const schema = schemaFromJson(sent(cribbageWire.schema));
    const spectator = viewOf(schema, state, 'spectator');
    const seat = { view: viewOf(schema, state, 1), seat: 1 };
    expect({ data: seat.view, derived: cribbageWire.derived(spectator, seat) }).toEqual(view(cribbage, state as State<never>, 1));
    expect(cribbageWire.derived(spectator)).toEqual(view(cribbage, state as State<never>, 'spectator').derived);
    expect((state.data as { target: Json }).target).toBe(61);
  });

  it("searches a bot seat's move from the view a host builds without game code", () => {
    const { state } = sent(wire.setup({ seed: 'wire', seats: 2, options: {} }));
    const seatView = viewOf(schemaFromJson(sent(wire.schema)), state, 1);
    const found = sent(wire.bot({ view: seatView, seats: 2, seat: 1, seed: 'bot', level: 'easy' }));
    if (!found.ok) throw new Error(found.reason);
    expect(sent(wire.play(state, { seat: 1, move: found.move, picks: found.picks, step: 0 })).ok).toBe(true);
  });

  it('hands the host the clock and the work, and takes the idle move and the result back as the platform', () => {
    const skirmishWire = rulesWire(skirmish);
    const { state } = sent(skirmishWire.setup({ seed: 'wire', seats: 2, options: {} }));
    expect(sent(skirmishWire.due(state))).toEqual({ timer: { window: 1, seconds: 30, idle: 'ready' }, work: null });
    const first = sent(skirmishWire.expire(state, { seat: 1, window: 1 }));
    if (!first.ok) throw new Error(first.reason);
    const both = sent(skirmishWire.expire(first.state, { seat: 2, window: 1 }));
    if (!both.ok) throw new Error(both.reason);
    const { work } = sent(skirmishWire.due(both.state));
    expect(work).toEqual({ name: 'battle', input: { round: 1, troops: [0, 0] } });
    const unit = sent(skirmishWire.advance({ work: work!.name, input: work!.input }));
    if (!('result' in unit)) throw new Error('A battle of no troops ends at once.');
    const fought = sent(skirmishWire.finish(both.state, { work: work!.name, input: work!.input, result: unit.result }));
    expect(fought.ok && fought.log).toEqual([{ what: 'Round 1: a draw.' }]);
  });

  it('runs a world move on the partitions a host loads, asking for each one it reaches', () => {
    const hallWire = rulesWire(hall);
    const schema = schemaFromJson(sent(hallWire.schema));
    const { state } = sent(hallWire.setup({ seed: 'wire', seats: 40, options: {} }));
    const { data, ...engine } = state;
    const stored = partitionsOf(schema, data as Record<string, Json>);
    const seen = Object.keys(stored).filter((name) => {
      const audience = audienceOf(schema, name, stored[name]!);
      return audience === 'everyone' || audience.includes(1);
    });
    expect(seen).toEqual(['standing', 'rooms/hall']);
    const resident = (names: string[]) => ({ state: residentState(schema, engine, Object.fromEntries(names.map((name) => [name, stored[name]!]))), absent: [] });
    const submission = { seat: 1, move: 'move', picks: { to: 'garden' }, step: 0 };
    expect(sent(hallWire.worldOffers(resident(seen), 1)).moves.map((offer) => offer.move)).toEqual(['look', 'move', 'say']);
    expect(sent(hallWire.worldPlay(resident(seen), submission))).toEqual({ ok: false, missing: ['rooms/garden'] });
    const moved = sent(hallWire.worldPlay(resident([...seen, 'rooms/garden']), submission));
    if (!moved.ok) throw new Error('missing' in moved ? moved.missing.join() : moved.reason);
    expect(Object.keys(changedPartitions(schema, moved.state, moved.changes).written).sort()).toEqual(['rooms/garden', 'rooms/hall', 'standing']);
  });

  it('tells the host who won a game that has ended, and refuses to before it has', () => {
    const { state } = sent(wire.setup({ seed: 'wire', seats: 2, options: {} }));
    expect(() => wire.result(state)).toThrow('Checkers has not ended, so it has no result yet.');
  });
});

describe("a world's clock on the wire", () => {
  const wire = rulesWire(campfire);
  const schema = schemaFromJson(sent(wire.schema));
  const { data, ...engine } = sent(wire.setup({ seed: 'wire', seats: 4, options: {} })).state;
  const stored = partitionsOf(schema, data as Record<string, Json>);
  const everything = { state: residentState(schema, engine, stored), absent: [] };
  const kindle = { seat: 1, move: 'kindle', picks: { logs: 2 }, step: 0 };

  it('stamps a world move with the time the host gives it, and hands back the wakes it set', () => {
    const moved = sent(wire.worldMove(everything, { ...kindle, now: 5000 }));
    expect(moved.ok && moved.wakes).toEqual({ set: [{ key: 'burn:1', at: 5000 + 2 * MS_PER_LOG, move: 'settleBurn', args: { seat: 1 } }], unset: [] });
  });

  it('runs a stored wake at its due time, loading what it reaches', () => {
    const moved = sent(wire.worldMove(everything, { ...kindle, now: 0 }));
    if (!moved.ok) throw new Error('missing' in moved ? moved.missing.join() : moved.reason);
    const after = { state: moved.state, absent: [] };
    const run = { key: 'burn:1', move: 'settleBurn', args: { seat: 1 }, now: 2 * MS_PER_LOG };
    expect(sent(wire.worldWake({ state: residentState(schema, engine, { hearth: 0 }), absent: [] }, run))).toEqual({ ok: false, missing: ['holdings/1'] });
    const woken = sent(wire.worldWake(after, run));
    expect(woken.ok && woken.log).toEqual([{ what: "Seat 1's slow burn reaches the fire and makes 6 embers." }]);
    expect(woken.ok && woken.wakes).toEqual({ set: [], unset: [] });
  });

  it("refuses a stored wake whose args its move's parser rejects, or which names no wake move", () => {
    expect(sent(wire.worldWake(everything, { key: 'burn:9', move: 'settleBurn', args: { seat: 9 }, now: 1 }))).toEqual({
      ok: false,
      reason: 'The wake burn:9\'s stored args do not fit settleBurn: A burn names the seat whose logs burn, from 1 to 4; this one gives {"seat":9}.',
    });
    expect(sent(wire.worldWake(everything, { key: 'old', move: 'smoulder', args: null, now: 1 }))).toEqual({ ok: false, reason: "The wake old names smoulder, which is not one of Campfire's wakes now." });
  });

  it('throws when a host built for an earlier wire plays a move that reads the time', () => {
    expect(() => wire.worldPlay(everything, kindle)).toThrow('The host gave this world move no time. A host built for rules wire 6 runs a world move with worldMove, which gives it the time; worldPlay and play give none.');
  });
});

describe("a world's presence handlers on the wire", () => {
  const wire = rulesWire(notes);
  const schema = schemaFromJson(sent(wire.schema));
  const { data, ...engine } = sent(wire.setup({ seed: 'wire', seats: 3, options: {} })).state;
  const reminded = sent(wire.worldMove({ state: residentState(schema, engine, partitionsOf(schema, data as Record<string, Json>)), absent: [] }, { seat: 2, move: 'remind', picks: {}, step: 0, now: 0 }));
  if (!reminded.ok) throw new Error('missing' in reminded ? reminded.missing.join() : reminded.reason);

  it("runs a seat's handler at the time the host gives it, naming what to load, and hands back the wakes it took back", () => {
    const run = { seat: 2, change: 'leave', now: 10 } as const;
    expect(sent(wire.worldPresence({ state: reminded.state, absent: [] }, run))).toEqual({ ok: false, missing: ['boxes/2'] });
    const left = sent(wire.worldPresence({ state: reminded.state, absent: ['boxes/2'] }, run));
    expect(left.ok && left.wakes).toEqual({ set: [], unset: ['remind:2'] });
  });

  it('refuses a change that is not arrive, depart or leave, and a seat the world does not have', () => {
    const everything = { state: reminded.state, absent: ['boxes/1', 'boxes/2', 'boxes/3'] };
    expect(sent(wire.worldPresence(everything, { seat: 1, change: 'wander' as never, now: 1 }))).toEqual({ ok: false, reason: '"wander" is not a presence change. A host tells a world that a seat arrives, departs or leaves.' });
    expect(sent(wire.worldPresence(everything, { seat: 9, change: 'arrive', now: 1 }))).toEqual({ ok: false, reason: 'There is no seat 9 in this world.' });
  });

  it('refuses a seat a host sends as text, naming it as sent', () => {
    const everything = { state: reminded.state, absent: ['boxes/1', 'boxes/2', 'boxes/3'] };
    const refused = { ok: false, reason: 'There is no seat "2" in this world.' };
    expect(sent(wire.worldPresence(everything, { seat: '2' as never, change: 'leave', now: 1 }))).toEqual(refused);
    expect(sent(wire.worldMove(everything, { seat: '2' as never, move: 'remind', picks: {}, step: 1, now: 1 }))).toEqual(refused);
    expect(() => wire.worldOffers(everything, '2' as never)).toThrow('There is no seat "2" in this world.');
  });

  it('changes nothing for a change the world has no handler for', () => {
    const campWire = rulesWire(campfire);
    const camp = sent(campWire.setup({ seed: 'wire', seats: 4, options: {} })).state;
    const { data: campData, ...campEngine } = camp;
    const campSchema = schemaFromJson(sent(campWire.schema));
    const arrived = sent(campWire.worldPresence({ state: residentState(campSchema, campEngine, partitionsOf(campSchema, campData as Record<string, Json>)), absent: [] }, { seat: 1, change: 'arrive', now: 1 }));
    expect(arrived).toMatchObject({ ok: true, changes: [], log: [], wakes: { set: [], unset: [] } });
  });
});

describe('a repeating wake on the wire', () => {
  const schema = defineSchema({ beats: value<{ now: number; missed: number }[]>() });
  const rules = rulesFor(schema, { wakes: wakes<{ beat: null }>() });
  const metronome = rules.world({
    name: 'Metronome',
    seats: 1,
    setup: () => ({ beats: [] }),
    moves: {
      start: rules.move({ label: 'Start', who: () => [1] }).apply(({ now, wake }) => wake('beat', { at: now + 60_000, every: 60_000, move: 'beat', args: null })),
      last: rules.move({ label: 'Last beat', who: () => [1] }).apply(({ now, wake, end }) => {
        wake('beat', { at: now + 60_000, move: 'beat', args: null });
        end();
      }),
    },
    wakes: {
      beat: rules.wake({
        args: () => null,
        apply: ({ draft, now, missed }) => {
          draft.beats = [...draft.beats, { now, missed }];
        },
      }),
    },
  });
  const wire = rulesWire(metronome);
  const { data, ...engine } = sent(wire.setup({ seed: 'wire', seats: 1, options: {} })).state;
  const resident = { state: residentState(schemaFromJson(sent(wire.schema)), engine, partitionsOf(metronome.schema, data as Record<string, Json>)), absent: [] };
  const startMove = { seat: 1, move: 'start', picks: {}, step: 0, now: 0 };

  it('hands the host the interval, and runs a wake woken 72 hours late once, setting it again for its next', () => {
    const started = sent(wire.worldMoveRepeating(resident, startMove));
    if (!started.ok) throw new Error('missing' in started ? started.missing.join() : started.reason);
    const [row] = started.wakes.set;
    expect(row).toEqual({ key: 'beat', at: 60_000, every: 60_000, move: 'beat', args: null });
    const woken = sent(wire.worldWakeRepeating({ state: started.state, absent: [] }, { ...row!, until: 72 * 3_600_000 + 30_000 }));
    expect(woken.ok && woken.state.data).toEqual({ beats: [{ now: 72 * 3_600_000, missed: 72 * 60 - 1 }] });
    expect(woken.ok && woken.wakes).toEqual({ set: [{ key: 'beat', at: 72 * 3_600_000 + 60_000, every: 60_000, move: 'beat', args: null }], unset: [] });
  });

  it('sets no wake for a host to store in a run that ends the world, which will run none', () => {
    const ended = sent(wire.worldMoveEnding(resident, { ...startMove, move: 'last' }));
    expect(ended.ok && ended.wakes).toEqual({ set: [], unset: [] });
  });

  it('refuses a wake the host runs before it is due', () => {
    expect(sent(wire.worldWakeRepeating(resident, { key: 'beat', at: 60_000, every: 60_000, move: 'beat', args: null, until: 59_999 }))).toEqual({
      ok: false,
      reason: 'The wake beat is due at 60000, later than the time the host ran the clock to (59999). Run a wake once it is due.',
    });
  });

  it('refuses a repeating wake to a host built for an earlier wire, which would run it only once', () => {
    expect(sent(wire.worldMove(resident, startMove))).toEqual({
      ok: false,
      reason: 'This sets the wake beat to repeat, which this host cannot run: it was built for rules wire 8 or earlier. A host built for rules wire 9 calls worldMoveRepeating, worldWakeRepeating and worldPresenceRepeating.',
    });
  });
});

describe("a game's result", () => {
  const schema = defineSchema({ over: value<boolean>() });
  // A game with no moves has ended as soon as it starts.
  const over = (result?: () => GameResult) => {
    const game = rulesFor(schema).game({ name: 'Instant', players: { min: 2, max: 2 }, setup: () => ({ over: true }), moves: {}, ...(result === undefined ? {} : { result }) });
    const wire = rulesWire(game);
    return () => wire.result(sent(wire.setup({ seed: 'result', seats: 2, options: {} })).state);
  };

  it('is a loss for every seat when the game declares none', () => {
    expect(over()()).toEqual({ winners: [] });
  });

  it('gives the winners or the draw the game declares', () => {
    expect(over(() => ({ winners: [2, 1] }))()).toEqual({ winners: [2, 1] });
    expect(over(() => ({ draw: true }))()).toEqual({ draw: true });
  });

  it("refuses a result naming a seat the game does not have, or one seat twice, as the author's mistake", () => {
    expect(over(() => ({ winners: [3] }))).toThrow("Instant's result names seat 3 as a winner, but this game's seats are the numbers 1, 2. Name only seats at the table.");
    expect(over(() => ({ winners: ['1'] }) as never)).toThrow(`Instant's result names seat "1" as a winner, but this game's seats are the numbers 1, 2.`);
    expect(over(() => ({ winners: [1, 1] }))).toThrow("Instant's result names seat 1 as a winner twice. Name each winning seat once.");
  });

  it('refuses a result that gives both winners and a draw, or neither', () => {
    // @ts-expect-error a result is winners or a draw, never both
    expect(over(() => ({ winners: [1], draw: true }))).toThrow("Instant's result gives winners and a draw. Return { winners: [seats] } or { draw: true }, not both.");
    expect(over(() => null as never)).toThrow("Instant's result gives neither winners nor a draw.");
    expect(over(() => ({}) as never)).toThrow("Instant's result gives neither winners nor a draw. Return { winners: [seats] }, with none for a loss for everyone, or { draw: true }.");
  });
});

describe('a world that ends on the wire', () => {
  const wire = rulesWire(season);
  const schema = schemaFromJson(sent(wire.schema));
  const { data, ...engine } = sent(wire.setup({ seed: 'wire', seats: 3, options: {} })).state;
  const resident = { state: residentState(schema, engine, partitionsOf(schema, data as Record<string, Json>)), absent: [] };
  const opened = sent(wire.worldMoveEnding(resident, { seat: STEWARD, move: 'open', picks: {}, step: 0, now: 0 }));
  if (!opened.ok) throw new Error('missing' in opened ? opened.missing.join() : opened.reason);
  const calling = { seat: STEWARD, move: 'call', picks: {}, step: 1, now: 10 };

  it("hands a host built for rules wire 10 the world's end in its state, which every later call refuses or offers nothing on", () => {
    const called = sent(wire.worldMoveEnding({ state: opened.state, absent: [] }, calling));
    if (!called.ok) throw new Error('missing' in called ? called.missing.join() : called.reason);
    expect(called.state.ended).toBe(true);
    expect(called.changes).toContainEqual({ op: 'set', path: ['ended'], value: true });
    const ended = { state: called.state, absent: [] };
    expect(wire.worldOffers(ended, 2).moves).toEqual([]);
    const refused = { ok: false, reason: 'This world has ended, so nothing more can happen in it.' };
    expect(sent(wire.worldMoveEnding(ended, { seat: 2, move: 'score', picks: {}, step: 0, now: 20 }))).toEqual(refused);
    expect(sent(wire.worldWakeEnding(ended, { ...opened.wakes.set[0]!, until: DAY_MS }))).toEqual(refused);
    expect(sent(wire.worldPresenceEnding(ended, { seat: 2, change: 'arrive', now: 20 }))).toEqual(refused);
  });

  it('refuses a run that ends the world to a host built for an earlier wire, which would never learn it ended', () => {
    const refused = {
      ok: false,
      reason: 'This ends the world, which this host cannot record: it was built for rules wire 9 or earlier. A host built for rules wire 10 calls worldMoveEnding, worldWakeEnding and worldPresenceEnding.',
    };
    const before = { state: opened.state, absent: [] };
    expect(sent(wire.worldMoveRepeating(before, calling))).toEqual(refused);
    expect(sent(wire.worldMove(before, calling))).toEqual(refused);
    expect(sent(wire.worldPlay(before, { seat: STEWARD, move: 'call', picks: {}, step: 1 }))).toEqual(refused);
    expect(sent(wire.worldPresenceRepeating(before, { seat: STEWARD, change: 'leave', now: 10 }))).toEqual(refused);
  });
});

describe('referrals on the wire', () => {
  const wire = rulesWire(frontier);
  const schema = schemaFromJson(sent(wire.schema));
  const { data, ...engine } = sent(wire.setup({ seed: 'wire', seats: 4, options: {} })).state;
  const resident = { state: residentState(schema, engine, partitionsOf(schema, data as Record<string, Json>)), absent: [] };

  it('names the move a referred seat founds with, so a host claims the referral when that seat makes it, and null for a world that takes none', () => {
    expect(sent(wire.founding)).toBe('settle');
    expect(sent(rulesWire(notes).founding)).toBeNull();
  });

  it("runs onJoin with the host's trusted inviter seat, and onGrant with the platform's grant", () => {
    const joined = sent(wire.worldJoin(resident, { seat: 2, inviterSeat: 1, now: 5 }));
    expect(joined.ok && joined.changes).toEqual([{ op: 'set', path: ['data', 'plots', '2'], value: 11 }]);
    const granted = sent(wire.worldGrant({ ...resident, absent: ['rewards/1'] }, { seat: 1, grant: { id: 'g', ordinal: 1, claimedAt: 5 }, now: 5 }));
    expect(granted.ok && granted.changes).toEqual([{ op: 'set', path: ['data', 'rewards', '1'], value: { grants: ['g'], stars: 1 } }]);
  });

  it('answers a host delivering a referral to a world that takes none with a refusal it can show', () => {
    const notesWire = rulesWire(notes);
    const notesSchema = schemaFromJson(sent(notesWire.schema));
    const started = sent(notesWire.setup({ seed: 'wire', seats: 3, options: {} })).state;
    const { data: notesData, ...notesEngine } = started;
    const idle = { state: residentState(notesSchema, notesEngine, partitionsOf(notesSchema, notesData as Record<string, Json>)), absent: [] };
    expect(sent(notesWire.worldGrant(idle, { seat: 1, grant: { id: 'g', ordinal: 1, claimedAt: 0 }, now: 0 }))).toEqual({ ok: false, reason: 'Notes takes no referrals: it declares no referral.' });
  });

  it('refuses a grant that is not an object, as a host may send', () => {
    expect(sent(wire.worldGrant(resident, { seat: 1, grant: null as never, now: 5 }))).toEqual({ ok: false, reason: 'A referral grant is an object with its id, ordinal and claimedAt; this one gives null.' });
  });

  it('refuses a seat a host sends as text, so a referred seat cannot pass as its own inviter', () => {
    expect(sent(wire.worldJoin(resident, { seat: 2, inviterSeat: '2' as never, now: 5 }))).toEqual({
      ok: false,
      reason: 'Seat 2 was referred by seat "2", which is not a seat in this world. Give the inviter\'s seat from 1 to 4.',
    });
    expect(sent(wire.worldJoin(resident, { seat: '2' as never, inviterSeat: 1, now: 5 }))).toEqual({ ok: false, reason: 'There is no seat "2" in this world.' });
  });

  it('refuses a referral in a world that has ended', () => {
    const ended = { ...resident, state: { ...resident.state, ended: true as const } };
    expect(sent(wire.worldJoin(ended, { seat: 2, inviterSeat: 1, now: 5 }))).toEqual({ ok: false, reason: 'This world has ended, so nothing more can happen in it.' });
  });
});

describe('optional moves on the wire', () => {
  it('names the moves no seat is waited on for, so a host asks a bot to move only for a seat with another open move', () => {
    const squads = rulesFor(defineSchema({ turn: value<number>() }));
    const game = squads.game({
      name: 'Squads',
      players: { min: 2, max: 2 },
      setup: () => ({ turn: 1 }),
      moves: {
        rearrange: squads.move({ label: 'Rearrange squads', who: () => 2, optional: true }).apply(() => {}),
        end: squads.move({ label: 'End turn', who: (state) => state.turn }).apply(({ draft }) => {
          draft.turn = 3 - draft.turn;
        }),
      },
    });
    expect(sent(rulesWire(game).optional)).toEqual(['rearrange']);
    expect(sent(rulesWire(checkers).optional)).toEqual([]);
  });
});

describe("a number pick's starting value on the wire", () => {
  const ages = rulesFor(defineSchema({ age: value<number>() }));
  const join = ages.move({ label: 'Join', who: () => [1] }).number('age', () => ({ min: 16, max: 65, initial: 35 })).apply(({ draft, picks }) => {
    draft.age = picks.age;
  });
  const offered = { name: 'age', kind: 'number', min: 16, max: 65 };

  it('reaches a host built for rules wire 14, and is left out for one built earlier, which does not know it', () => {
    const wire = rulesWire(ages.game({ name: 'Ages', players: { min: 1, max: 1 }, setup: () => ({ age: 0 }), moves: { join } }));
    const { state } = sent(wire.setup({ seed: 'wire', seats: 1, options: {} }));
    const partial = { seat: 1, move: 'join', picks: {} };
    expect(sent(wire.nextPickInitial(state, partial))).toEqual({ ok: true, next: { ...offered, initial: 35 } });
    expect(sent(wire.nextPick(state, partial))).toEqual({ ok: true, next: offered });
  });

  it('reaches a world host built for rules wire 14, and is left out for one built earlier', () => {
    const wire = rulesWire(ages.world({ name: 'Ages', seats: 1, setup: () => ({ age: 0 }), moves: { join } }));
    const resident = { state: sent(wire.setup({ seed: 'wire', seats: 1, options: {} })).state, absent: [] };
    const partial = { seat: 1, move: 'join', picks: {} };
    expect(sent(wire.worldNextPickInitial(resident, partial))).toEqual({ ok: true, next: { ...offered, initial: 35 } });
    expect(sent(wire.worldNextPick(resident, partial))).toEqual({ ok: true, next: offered });
  });
});

describe('options listed as unavailable on the wire', () => {
  const maze = rulesFor(defineSchema({ went: value<string>() }));
  const walk = maze.move({ label: 'Walk', who: () => [1] }).choose('way', () => ['north', 'east'], { when: ({ option }) => (option === 'north' ? 'A wall.' : true) }).apply(({ draft, picks }) => {
    draft.went = picks.way;
  });
  const offered = { name: 'way', kind: 'choose', options: ['east'] };
  const unavailable = [{ option: 'north', at: 0, reason: 'A wall.' }];

  it('reach a host built for rules wire 15, and are left out for one built earlier, which does not know them', () => {
    const wire = rulesWire(maze.game({ name: 'Maze', players: { min: 1, max: 1 }, setup: () => ({ went: '' }), moves: { walk } }));
    const { state } = sent(wire.setup({ seed: 'wire', seats: 1, options: {} }));
    const partial = { seat: 1, move: 'walk', picks: {} };
    expect(sent(wire.nextPickReasons(state, partial))).toEqual({ ok: true, next: { ...offered, unavailable } });
    expect(sent(wire.nextPickInitial(state, partial))).toEqual({ ok: true, next: offered });
    expect(sent(wire.nextPick(state, partial))).toEqual({ ok: true, next: offered });
  });

  it('reach a world host built for rules wire 15, and are left out for one built earlier', () => {
    const wire = rulesWire(maze.world({ name: 'Maze', seats: 1, setup: () => ({ went: '' }), moves: { walk } }));
    const resident = { state: sent(wire.setup({ seed: 'wire', seats: 1, options: {} })).state, absent: [] };
    const partial = { seat: 1, move: 'walk', picks: {} };
    expect(sent(wire.worldNextPickReasons(resident, partial))).toEqual({ ok: true, next: { ...offered, unavailable } });
    expect(sent(wire.worldNextPickInitial(resident, partial))).toEqual({ ok: true, next: offered });
    expect(sent(wire.worldNextPick(resident, partial))).toEqual({ ok: true, next: offered });
  });
});
