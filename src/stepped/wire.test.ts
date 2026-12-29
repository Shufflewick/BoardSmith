import { describe, expect, it } from 'vitest';
import { applyChanges, audienceOf, changedPartitions, choices, defineSchema, partitionsOf, residentState, rulesFor, schemaFromJson, start, value, view, viewOf, wakes, worldRulesFor, type Change, type GameRules, type Json, type State, type UndoRow } from './index.js';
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

const table = (seats: number, options: Readonly<Record<string, Json>> = {}) => ({ seed: 'wire', seats, options, seatOptions: {}, carried: null });
const applied = <S extends State<unknown>>(state: S, { changes }: { readonly changes: readonly Change[] }): S => applyChanges(state, changes) as S;

describe('the rules wire', () => {
  const wire = rulesWire(checkers);

  it('plays from plain JSON state, as a host holding no game code sends it', () => {
    const started = sent(wire.setup(table(2)));
    expect(started.state).toEqual(start(checkers, { seed: 'wire', seats: 2 }).state);
    expect(started.offers[1]!.moves.map((offer) => offer.move)).toEqual(['move', 'endTurn']);
    const { pieces } = started.state.data as { pieces: Record<string, { square: string }> };
    const piece = Object.keys(pieces).find((id) => pieces[id]!.square === 'b6')!;
    expect(sent(wire.nextPick(started.state, { seat: 1, move: 'move', picks: { piece } }))).toMatchObject({ ok: true, next: { name: 'path', options: [['a5'], ['c5']] } });
    const moved = sent(wire.play(started.state, [], { seat: 1, move: 'move', picks: { piece, path: ['a5'] }, step: 0 }));
    if (!moved.ok) throw new Error(moved.reason);
    const after = applied(started.state, moved);
    expect(moved.offers).toEqual(sent(choices(checkers, after as State<never>)));
    expect(moved.undoable).toEqual([1]);
    const undone = sent(wire.undo(after, moved.rows, { seat: 1, step: after.steps[1]! }));
    if (!undone.ok) throw new Error(undone.reason);
    expect(applied(after, undone).data).toEqual(started.state.data);
    expect([undone.rows, undone.undoable, undone.events, undone.log]).toEqual([[], [], [], []]);
    expect(sent(wire.play(started.state, [], { seat: 2, move: 'move', picks: {}, step: 0 }))).toEqual({ ok: false, reason: 'Move is not yours to make now.' });
  });

  it('refuses a seat a host sends as text, naming it as sent', () => {
    const { state } = sent(wire.setup(table(2)));
    const refused = { ok: false, reason: 'There is no seat "1" in this game.' };
    expect(sent(wire.play(state, [], { seat: '1' as never, move: 'endTurn', picks: {}, step: 0 }))).toEqual(refused);
    expect(sent(wire.undo(state, [], { seat: '1' as never, step: 0 }))).toEqual(refused);
    expect(sent(wire.nextPick(state, { seat: '1' as never, move: 'move', picks: {} }))).toEqual(refused);
    const schema = schemaFromJson(sent(wire.about).schema);
    expect(() => viewOf(schema, state, '1' as never)).toThrow('There is no seat "1" in this game');
    expect(sent(wire.bot({ view: viewOf(schema, state, 1), seats: 2, seat: '1' as never, seed: 'bot', level: 'easy' }))).toEqual(refused);
  });

  it('ships the schema and the derived values the host sends with each view', () => {
    const cribbageWire = rulesWire(cribbage);
    const { state } = sent(cribbageWire.setup(table(2, { target: 61 })));
    const schema = schemaFromJson(sent(cribbageWire.about).schema);
    const spectator = viewOf(schema, state, 'spectator');
    const mine = viewOf(schema, state, 1);
    const derived = sent(cribbageWire.derived({ spectator, seats: { 1: mine } }));
    expect({ data: mine, derived: derived.seats[1] }).toEqual(sent(view(cribbage, state as State<never>, 1)));
    expect(derived.spectator).toEqual(sent(view(cribbage, state as State<never>, 'spectator').derived));
    expect(Object.keys(derived.seats)).toEqual(['1']);
    expect((state.data as { target: Json }).target).toBe(61);
  });

  it("searches a bot seat's move from the view a host builds without game code", () => {
    const { state } = sent(wire.setup(table(2)));
    const seatView = viewOf(schemaFromJson(sent(wire.about).schema), state, 1);
    const found = sent(wire.bot({ view: seatView, seats: 2, seat: 1, seed: 'bot', level: 'easy' }));
    if (!found.ok) throw new Error(found.reason);
    expect(sent(wire.play(state, [], { seat: 1, move: found.move, picks: found.picks, step: 0 })).ok).toBe(true);
  });

  it('hands the host the clock and the work, and takes the idle move and the result back as the platform', () => {
    const skirmishWire = rulesWire(skirmish);
    const started = sent(skirmishWire.setup(table(2)));
    expect([started.timer, started.work]).toEqual([{ window: 1, seconds: 30, idle: 'ready' }, null]);
    const { state } = started;
    const expired = sent(skirmishWire.expire(state, [], 1));
    if (!expired.ok) throw new Error(expired.reason);
    expect([expired.seats, expired.refused, expired.timer]).toEqual([[1, 2], [], null]);
    const both = applied(state, expired);
    expect(sent(skirmishWire.expire(both, expired.rows, 1))).toEqual({ ok: false, reason: 'This time limit is for a window the game has left.' });
    const { work } = expired;
    expect(work).toEqual({ name: 'battle', input: { round: 1, troops: [0, 0] } });
    const unit = sent(skirmishWire.advance({ work: work!.name, input: work!.input }));
    if (!('result' in unit)) throw new Error('A battle of no troops ends at once.');
    const fought = sent(skirmishWire.finish(both, expired.rows, { work: work!.name, input: work!.input, result: unit.result }));
    expect(fought.ok && fought.log).toEqual([{ what: 'Round 1: a draw.' }]);
  });

  it('makes the idle move for each seat the rules let make it, and names those they refuse it to', () => {
    const idling = rulesFor(defineSchema({ done: value<number[]>() }));
    const game = idling.game({
      name: 'Idling',
      players: { min: 3, max: 3 },
      setup: () => ({ done: [] }),
      timer: () => ({ window: 1, seconds: 5, idle: 'pass' }),
      moves: {
        pass: idling
          .move({ label: 'Pass', who: (state) => [1, 2, 3].filter((seat) => !state.done.includes(seat)) })
          .check(({ seat }) => (seat === 2 ? 'Seat 2 may not pass.' : true))
          .apply(({ draft, seat, log }) => {
            draft.done = [...draft.done, seat];
            log(`Seat ${seat} passes.`);
          }),
      },
    });
    const idleWire = rulesWire(game);
    const { state } = sent(idleWire.setup(table(3)));
    const expired = sent(idleWire.expire(state, [], 1));
    if (!expired.ok) throw new Error(expired.reason);
    expect([expired.seats, expired.refused]).toEqual([[1, 3], [{ seat: 2, reason: 'Seat 2 may not pass.' }]]);
    expect(expired.log).toEqual([{ what: 'Seat 1 passes.' }, { what: 'Seat 3 passes.' }]);
    expect(applied(state, expired).data).toEqual({ done: [1, 3] });
  });

  it('keeps no undo row from before the fence before the last, which no undo can reach past', () => {
    const row = (seat: number, fence?: string): UndoRow => ({ seat, move: 'endTurn', picks: {}, nextId: 1, inverses: [], raised: [seat], ...(fence === undefined ? {} : { fence }) });
    const { state } = sent(wire.setup(table(2)));
    const { pieces } = state.data as { pieces: Record<string, { square: string }> };
    const piece = Object.keys(pieces).find((id) => pieces[id]!.square === 'b6')!;
    const rows = [row(1), row(2, 'first'), row(1), row(2, 'second'), row(2)];
    const moved = sent(wire.play(state, rows, { seat: 1, move: 'move', picks: { piece, path: ['a5'] }, step: 0 }));
    expect(moved.ok && moved.rows.map(({ seat, fence }) => fence ?? seat)).toEqual(['first', 1, 'second', 2, 1]);
  });

  it('runs a world move on the partitions a host loads, asking for each one it reaches', () => {
    const hallWire = rulesWire(hall);
    const schema = schemaFromJson(sent(hallWire.about).schema);
    const { state } = sent(hallWire.worldSetup({ seed: 'wire', seats: 40 }));
    const { data, ...engine } = state;
    const stored = partitionsOf(schema, data as Record<string, Json>);
    const seen = Object.keys(stored).filter((name) => {
      const audience = audienceOf(schema, name, stored[name]!);
      return audience === 'everyone' || audience.includes(1);
    });
    expect(seen).toEqual(['standing', 'rooms/hall']);
    const resident = (names: string[]) => ({ state: residentState(schema, engine, Object.fromEntries(names.map((name) => [name, stored[name]!]))), absent: [] });
    const submission = { seat: 1, move: 'move', picks: { to: 'garden' }, step: 0, now: 0 };
    const views = { view: viewOf(schema, resident(seen).state, 1), spectator: viewOf(schema, resident(seen).state, 'spectator') };
    expect(sent(hallWire.worldSeat(resident(seen), { seat: 1, ...views })).offers.moves.map((offer) => offer.move)).toEqual(['look', 'move', 'say']);
    expect(sent(hallWire.worldMove(resident(seen), submission))).toEqual({ ok: false, missing: ['rooms/garden'] });
    const moved = sent(hallWire.worldMove(resident([...seen, 'rooms/garden']), submission));
    if (!moved.ok) throw new Error('missing' in moved ? moved.missing.join() : moved.reason);
    expect(Object.keys(changedPartitions(schema, applied(resident([...seen, 'rooms/garden']).state, moved), moved.changes).written).sort()).toEqual(['rooms/garden', 'rooms/hall', 'standing']);
  });

});

describe("a world's clock on the wire", () => {
  const wire = rulesWire(campfire);
  const schema = schemaFromJson(sent(wire.about).schema);
  const { data, ...engine } = sent(wire.worldSetup({ seed: 'wire', seats: 4 })).state;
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
    const after = { state: applied(everything.state, moved), absent: [] };
    const run = { key: 'burn:1', move: 'settleBurn', args: { seat: 1 }, at: 2 * MS_PER_LOG, until: 2 * MS_PER_LOG };
    expect(sent(wire.worldWake({ state: residentState(schema, engine, { hearth: 0 }), absent: [] }, run))).toEqual({ ok: false, missing: ['holdings/1'] });
    const woken = sent(wire.worldWake(after, run));
    expect(woken.ok && woken.log).toEqual([{ what: "Seat 1's slow burn reaches the fire and makes 6 embers." }]);
    expect(woken.ok && woken.wakes).toEqual({ set: [], unset: [] });
  });

  it("refuses a stored wake whose args its move's parser rejects, or which names no wake move", () => {
    expect(sent(wire.worldWake(everything, { key: 'burn:9', move: 'settleBurn', args: { seat: 9 }, at: 1, until: 1 }))).toEqual({
      ok: false,
      reason: 'The wake burn:9\'s stored args do not fit settleBurn: A burn names the seat whose logs burn, from 1 to 4; this one gives {"seat":9}.',
    });
    expect(sent(wire.worldWake(everything, { key: 'old', move: 'smoulder', args: null, at: 1, until: 1 }))).toEqual({ ok: false, reason: "The wake old names smoulder, which is not one of Campfire's wakes now." });
  });

});

describe("a world's presence handlers on the wire", () => {
  const wire = rulesWire(notes);
  const schema = schemaFromJson(sent(wire.about).schema);
  const { data, ...engine } = sent(wire.worldSetup({ seed: 'wire', seats: 3 })).state;
  const opening = residentState(schema, engine, partitionsOf(schema, data as Record<string, Json>));
  const remind = sent(wire.worldMove({ state: opening, absent: [] }, { seat: 2, move: 'remind', picks: {}, step: 0, now: 0 }));
  if (!remind.ok) throw new Error('missing' in remind ? remind.missing.join() : remind.reason);
  const reminded = { state: applied(opening, remind) };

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
    expect(() => wire.worldSeat(everything, { seat: '2' as never, view: {}, spectator: {} })).toThrow('There is no seat "2" in this world.');
  });

  it('changes nothing for a change the world has no handler for', () => {
    const campWire = rulesWire(campfire);
    const camp = sent(campWire.worldSetup({ seed: 'wire', seats: 4 })).state;
    const { data: campData, ...campEngine } = camp;
    const campSchema = schemaFromJson(sent(campWire.about).schema);
    const arrived = sent(campWire.worldPresence({ state: residentState(campSchema, campEngine, partitionsOf(campSchema, campData as Record<string, Json>)), absent: [] }, { seat: 1, change: 'arrive', now: 1 }));
    expect(arrived).toMatchObject({ ok: true, changes: [], log: [], wakes: { set: [], unset: [] } });
  });
});

describe('a repeating wake on the wire', () => {
  const schema = defineSchema({ beats: value<{ now: number; missed: number }[]>() });
  const rules = worldRulesFor(schema, { wakes: wakes<{ beat: null }>() });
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
  const { data, ...engine } = sent(wire.worldSetup({ seed: 'wire', seats: 1 })).state;
  const resident = { state: residentState(schemaFromJson(sent(wire.about).schema), engine, partitionsOf(metronome.schema, data as Record<string, Json>)), absent: [] };
  const startMove = { seat: 1, move: 'start', picks: {}, step: 0, now: 0 };

  it('hands the host the interval, and runs a wake woken 72 hours late once, setting it again for its next', () => {
    const started = sent(wire.worldMove(resident, startMove));
    if (!started.ok) throw new Error('missing' in started ? started.missing.join() : started.reason);
    const [row] = started.wakes.set;
    expect(row).toEqual({ key: 'beat', at: 60_000, every: 60_000, move: 'beat', args: null });
    const woken = sent(wire.worldWake({ state: applied(resident.state, started), absent: [] }, { ...row!, until: 72 * 3_600_000 + 30_000 }));
    expect(woken.ok && woken.changes).toEqual([{ op: 'set', path: ['data', 'beats'], value: [{ now: 72 * 3_600_000, missed: 72 * 60 - 1 }] }]);
    expect(woken.ok && woken.wakes).toEqual({ set: [{ key: 'beat', at: 72 * 3_600_000 + 60_000, every: 60_000, move: 'beat', args: null }], unset: [] });
  });

  it('sets no wake for a host to store in a run that ends the world, which will run none', () => {
    const ended = sent(wire.worldMove(resident, { ...startMove, move: 'last' }));
    expect(ended.ok && ended.wakes).toEqual({ set: [], unset: [] });
  });

  it('refuses a wake the host runs before it is due', () => {
    expect(sent(wire.worldWake(resident, { key: 'beat', at: 60_000, every: 60_000, move: 'beat', args: null, until: 59_999 }))).toEqual({
      ok: false,
      reason: 'The wake beat is due at 60000, later than the time the host ran the clock to (59999). Run a wake once it is due.',
    });
  });
});

describe('a world that ends on the wire', () => {
  const wire = rulesWire(season);
  const schema = schemaFromJson(sent(wire.about).schema);
  const { data, ...engine } = sent(wire.worldSetup({ seed: 'wire', seats: 3 })).state;
  const resident = { state: residentState(schema, engine, partitionsOf(schema, data as Record<string, Json>)), absent: [] };
  const opened = sent(wire.worldMove(resident, { seat: STEWARD, move: 'open', picks: {}, step: 0, now: 0 }));
  if (!opened.ok) throw new Error('missing' in opened ? opened.missing.join() : opened.reason);
  const open = applied(resident.state, opened);
  const calling = { seat: STEWARD, move: 'call', picks: {}, step: 1, now: 10 };

  it("hands the host the world's end as a change to its state, which every later call refuses or offers nothing on", () => {
    const called = sent(wire.worldMove({ state: open, absent: [] }, calling));
    if (!called.ok) throw new Error('missing' in called ? called.missing.join() : called.reason);
    expect(called.changes).toContainEqual({ op: 'set', path: ['ended'], value: true });
    const ended = { state: applied(open, called), absent: [] };
    expect(wire.worldSeat(ended, { seat: 2, view: viewOf(schema, ended.state, 2), spectator: viewOf(schema, ended.state, 'spectator') }).offers).toMatchObject({ moves: [], first: {} });
    const refused = { ok: false, reason: 'This world has ended, so nothing more can happen in it.' };
    expect(sent(wire.worldMove(ended, { seat: 2, move: 'score', picks: {}, step: 0, now: 20 }))).toEqual(refused);
    expect(sent(wire.worldWake(ended, { ...opened.wakes.set[0]!, until: DAY_MS }))).toEqual(refused);
    expect(sent(wire.worldPresence(ended, { seat: 2, change: 'arrive', now: 20 }))).toEqual(refused);
  });
});

describe('referrals on the wire', () => {
  const wire = rulesWire(frontier);
  const schema = schemaFromJson(sent(wire.about).schema);
  const { data, ...engine } = sent(wire.worldSetup({ seed: 'wire', seats: 4 })).state;
  const resident = { state: residentState(schema, engine, partitionsOf(schema, data as Record<string, Json>)), absent: [] };

  it('names the move a referred seat founds with, so a host claims the referral when that seat makes it, and null for a world that takes none', () => {
    expect(sent(wire.about).founding).toBe('settle');
    expect(sent(rulesWire(notes).about).founding).toBeNull();
  });

  it("runs onJoin with the host's trusted inviter seat, and onGrant with the platform's grant", () => {
    const joined = sent(wire.worldJoin(resident, { seat: 2, inviterSeat: 1, now: 5 }));
    expect(joined.ok && joined.changes).toEqual([{ op: 'set', path: ['data', 'plots', '2'], value: 11 }]);
    const granted = sent(wire.worldGrant({ ...resident, absent: ['rewards/1'] }, { seat: 1, grant: { id: 'g', ordinal: 1, claimedAt: 5 }, now: 5 }));
    expect(granted.ok && granted.changes).toEqual([{ op: 'set', path: ['data', 'rewards', '1'], value: { grants: ['g'], stars: 1 } }]);
  });

  it('answers a host delivering a referral to a world that takes none with a refusal it can show', () => {
    const notesWire = rulesWire(notes);
    const notesSchema = schemaFromJson(sent(notesWire.about).schema);
    const started = sent(notesWire.worldSetup({ seed: 'wire', seats: 3 })).state;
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

describe("each seat's moves on the wire", () => {
  const squads = rulesFor(defineSchema({ turn: value<number>() }));
  const moves = {
    rearrange: squads.move({ label: 'Rearrange squads', who: () => 2, optional: true }).apply(() => {}),
    end: squads.move({ label: 'End turn', who: (state) => state.turn }).apply(({ draft }) => {
      draft.turn = 3 - draft.turn;
    }),
  };
  const game = (more: object = {}) => squads.game({ name: 'Squads', players: { min: 2, max: 2 }, setup: () => ({ turn: 1 }), moves: { ...moves, ...more } });
  const offered = (rules: unknown) => sent(rulesWire(rules as GameRules<unknown>).setup(table(2))).offers;

  it('marks a move no seat is waited on for, so a host asks a bot to move only for a seat with another open move', () => {
    const offers = offered(game());
    expect(offers[2]!.moves).toEqual([{ move: 'rearrange', label: 'Rearrange squads', order: 0, optional: true, available: true }]);
    expect(offers[1]!.moves).toEqual([{ move: 'end', label: 'End turn', order: 0, available: true }]);
  });

  it('gives null as the first pick of a move that takes none', () => {
    expect([offered(game())[1]!.first, offered(game())[2]!.first]).toEqual([{ end: null }, { rearrange: null }]);
  });

  it('leaves out a first pick that fails, so the game goes on, and says what failed once it is asked for', () => {
    const broken = game({ choke: squads.move({ label: 'Choke', who: () => 1 }).choose('on', (): string[] => { throw new Error('no such bone'); }).apply(() => {}), refuse: squads.move({ label: 'Refuse', who: () => 1 }).check(() => 'Not today.').apply(() => {}) });
    const wire = rulesWire(broken as unknown as GameRules<unknown>);
    const { state, offers } = sent(wire.setup(table(2)));
    expect([offers[1]!.moves.map(({ move, available }) => [move, available]), offers[1]!.first]).toEqual([[['end', true], ['choke', true], ['refuse', true]], { end: null }]);
    expect(sent(wire.play(state, [], { seat: 1, move: 'end', picks: {}, step: 0 }))).toMatchObject({ ok: true });
    expect(() => wire.nextPick(state, { seat: 1, move: 'choke', picks: {} })).toThrow('no such bone');
    expect(sent(wire.nextPick(state, { seat: 1, move: 'refuse', picks: {} }))).toEqual({ ok: false, reason: 'Not today.' });
  });

  it("leaves a seat's step as it was when only what it may pick first changed, so its turn's time runs on", () => {
    const hand = rulesFor(defineSchema({ pile: value<number>() }));
    const piling = hand.game({
      name: 'Piling',
      players: { min: 2, max: 2 },
      setup: () => ({ pile: 3 }),
      moves: {
        take: hand.move({ label: 'Take', who: () => 1 }).number('many', ({ state }) => ({ min: 1, max: state.pile })).apply(({ draft, picks }) => {
          draft.pile -= picks.many;
        }),
        add: hand.move({ label: 'Add', who: () => 2 }).apply(({ draft }) => {
          draft.pile += 1;
        }),
      },
    });
    const wire = rulesWire(piling);
    const { state, offers } = sent(wire.setup(table(2)));
    const added = sent(wire.play(state, [], { seat: 2, move: 'add', picks: {}, step: 0 }));
    if (!added.ok) throw new Error(added.reason);
    expect(added.offers[1]!.first).toEqual({ take: { name: 'many', kind: 'number', min: 1, max: 4 } });
    expect([added.offers[1]!.step, added.offers[1]!.moves]).toEqual([offers[1]!.step, offers[1]!.moves]);
  });
});

describe('what a pick is offered on the wire', () => {
  const schema = defineSchema({ age: value<number>() });
  const picks = rulesFor(schema);
  const worldPicks = worldRulesFor(schema);
  const range = () => ({ min: 16, max: 65, initial: 35 });
  const age = { name: 'age', kind: 'number', min: 16, max: 65, initial: 35 };
  const ways = () => ['north', 'east'];
  const walled = { when: ({ option }: { readonly option: string }) => (option === 'north' ? 'A wall.' : true) };
  const way = { name: 'way', kind: 'choose', options: ['east'], unavailable: [{ option: 'north', at: 0, reason: 'A wall.' }] };

  it("carries a number's starting value and the options that may not be picked now, at a table", () => {
    const wire = rulesWire(
      picks.game({
        name: 'Picks',
        players: { min: 1, max: 1 },
        setup: () => ({ age: 0 }),
        moves: { join: picks.move({ label: 'Join', who: () => [1] }).number('age', range).apply(() => {}), walk: picks.move({ label: 'Walk', who: () => [1] }).choose('way', ways, walled).apply(() => {}) },
      }),
    );
    const { state, offers } = sent(wire.setup(table(1)));
    expect(offers[1]!.first).toEqual({ join: age, walk: way });
    expect(sent(wire.nextPick(state, { seat: 1, move: 'join', picks: {} }))).toEqual({ ok: true, next: age });
  });

  it('carries both in a world', () => {
    const wire = rulesWire(
      worldPicks.world({
        name: 'Picks',
        seats: 1,
        setup: () => ({ age: 0 }),
        moves: { join: worldPicks.move({ label: 'Join', who: () => [1] }).number('age', range).apply(() => {}), walk: worldPicks.move({ label: 'Walk', who: () => [1] }).choose('way', ways, walled).apply(() => {}) },
      }),
    );
    const resident = { state: sent(wire.worldSetup({ seed: 'wire', seats: 1 })).state, absent: [] };
    expect(sent(wire.worldSeat(resident, { seat: 1, view: resident.state.data as Json, spectator: resident.state.data as Json })).offers.first).toEqual({ join: age, walk: way });
    expect(sent(wire.worldNextPick(resident, { seat: 1, move: 'walk', picks: {} }))).toEqual({ ok: true, next: way });
  });
});
