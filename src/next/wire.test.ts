import { describe, expect, it } from 'vitest';
import { audienceOf, changedPartitions, defineSchema, partitionsOf, residentState, rulesFor, schemaFromJson, start, value, view, viewOf, type GameResult, type Json, type State } from './index.js';
import { hall } from './examples/hall.js';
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
    expect(wire.canUndo(moved.state, [moved.undo], 1)).toBe(true);
    const undone = sent(wire.undo(moved.state, [moved.undo], { seat: 1, step: moved.state.steps[1]! }));
    expect(undone.ok && undone.state.data).toEqual(started.state.data);
    expect(sent(wire.play(started.state, { seat: 2, move: 'move', picks: {}, step: 0 }))).toEqual({ ok: false, reason: 'Move is not yours to make now.' });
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
