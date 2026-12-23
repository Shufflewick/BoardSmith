import { describe, expect, it } from 'vitest';
import { campfire, MS_PER_LOG } from './examples/campfire.js';
import { checkers } from './examples/checkers.js';
import { cribbage } from './examples/cribbage.js';
import { hall } from './examples/hall.js';
import { skirmish } from './examples/skirmish.js';
import { defineSchema, piece, rulesFor, value, zone } from './index.js';
import { checkGame, checkHostedWorld, replay, table, type RecordedStep } from './testing.js';

const jumps = {
  pieces: { a: { seat: 1, king: false, square: 'c7' }, b: { seat: 2, king: false, square: 'd6' }, c: { seat: 2, king: false, square: 'd4' }, d: { seat: 2, king: false, square: 'f4' } },
  turn: 1,
  moved: false,
  outcome: null,
  pliesSinceProgress: 0,
  positions: {},
} as const;

describe('the boardsmith/stepped test kit', () => {
  it('sets up a position from one literal and plays moves by name with typed picks', () => {
    const game = table(checkers, { seats: 2, data: jumps });
    game.play(1, 'move', { piece: 'a', path: ['e5', 'g3'] });
    expect(game.data.pieces).toEqual({ a: { seat: 1, king: false, square: 'g3' }, c: { seat: 2, king: false, square: 'd4' } });
    game.play(1, 'endTurn');
    expect(game.data.turn).toBe(2);
    // @ts-expect-error checkers' move has no pick named square
    expect(() => game.play(2, 'move', { square: 'd4' })).toThrow();
  });

  it("throws the game's reason when a move is refused, and says it when one expected to be refused is not", () => {
    const game = table(checkers, { seats: 2, data: jumps });
    expect(() => game.play(2, 'endTurn')).toThrow('Seat 2 could not make "endTurn"');
    expect(game.refusal(1, 'move', { piece: 'a', path: ['b6'] })).toMatch(/./);
    expect(() => game.refusal(1, 'move', { piece: 'a', path: ['e5', 'c3'] })).toThrow('Seat 1 made "move", which was expected to be refused');
  });

  it('refuses a seat count the game is not played with, from a position or a recording as from a seed', () => {
    const refused = 'Checkers is played by 2 players, so it cannot start with 1 seat.';
    expect(() => table(checkers, { seats: 1 })).toThrow(refused);
    expect(() => table(checkers, { seats: 1, data: jumps })).toThrow(refused);
    expect(() => replay(checkers, { ...table(checkers, { seats: 2, data: jumps }).recording(), seats: 1 })).toThrow(refused);
  });

  it('starts a game as a table does when given no position', () => {
    const game = table(cribbage, { seats: 2, seed: 'kit' });
    expect(game.offers(1).moves.map((offer) => offer.move)).toContain('discard');
    expect(game.view(1).data).not.toEqual(game.view(2).data);
  });

  it('replays a recorded game to the position it recorded, and names the first move that no longer plays', () => {
    const game = table(checkers, { seats: 2, seed: 'recorded' });
    const piece = Object.keys(game.data.pieces).find((id) => game.data.pieces[id]!.square === 'b6')!;
    game.play(1, 'move', { piece, path: ['a5'] });
    game.play(1, 'endTurn');
    const recording = game.recording();
    expect(replay(checkers, recording).data).toEqual(game.data);
    const changed = { ...recording, moves: [recording.moves[1]!, recording.moves[0]!] };
    expect(() => replay(checkers, changed)).toThrow('Move 1 of the recording (seat 1 "endTurn") was refused');
    expect(() => replay(checkers, { ...recording, data: { ...(recording.data as object), turn: 1 } })).toThrow('The recording ended in another position');
  });

  it("replays a recording from the whole state it started at, so a move issues the next id that state held, and refuses one that leaves out a declared field", () => {
    const counted = rulesFor(defineSchema({ marks: value<string[]>() }));
    const game = counted.game({ name: 'Marks', players: { min: 1, max: 1 }, setup: () => ({ marks: [] }), moves: { mark: counted.move({ label: 'Mark', who: () => 1 }).apply(({ draft, newId }) => void (draft.marks = [...draft.marks, newId()])) } });
    const started = table(game, { seats: 1, data: { marks: ['1'] } });
    expect(started.recording().position).toEqual(started.state);
    const position = { ...started.state, nextId: 9 };
    expect(replay(game, { seats: 1, seed: 'test', position, moves: [{ seat: 1, move: 'mark', picks: {} }], data: { marks: ['1', '9'] } }).data).toEqual({ marks: ['1', '9'] });
    expect(() => replay(game, { seats: 1, seed: 'test', position: { ...position, data: {} }, moves: [], data: {} })).toThrow('The recording starts from a position that leaves out marks, which the schema of Marks declares. Give marks a value.');
  });

  it('refuses a recording whose position is the data alone, as older recordings kept it, saying to record it again (#2185 review F8)', () => {
    expect(() => replay(checkers, { seats: 2, seed: 'test', position: jumps as never, moves: [], data: jumps })).toThrow("The recording's position holds only the game's data, as recordings made before positions held the whole state did. Record the game again.");
  });

  it('refuses a recorded wake with no due time or clock time, naming it, as a recording made before wakes could repeat has', () => {
    const kindle = { seat: 1, move: 'kindle', picks: { logs: 1 }, now: 0 };
    const old = { wake: 'burn:1', move: 'settleBurn', args: { seat: 1 }, now: MS_PER_LOG } as never;
    expect(() => replay(campfire, { seats: 4, seed: 'old', moves: [kindle, old], data: {} })).toThrow(
      'Move 2 of the recording (the wake burn:1 "settleBurn") was refused: It gives no "at" and "until", the time the wake was due and the time the clock ran to, as a recording made before wakes could repeat does. Record the game again.',
    );
  });

  it("replays the platform's work run to its result and a seat's time running out, and names a work the game is not waiting on", () => {
    const moves: RecordedStep[] = [
      { seat: 1, move: 'deploy', picks: { troops: 3 } },
      { seat: 1, move: 'ready', picks: {} },
      { seat: 2, move: 'ready', picks: {} },
      { work: 'battle' },
      { expire: 2, window: 2 },
    ];
    const played = replay(skirmish, { seats: 2, seed: 'work', moves, data: { round: 2, troops: { 1: 0, 2: 0 }, ready: { 1: false, 2: true }, battle: null, replaySeconds: 0, wins: { 1: 1, 2: 0 } } });
    expect(played.data.wins).toEqual({ 1: 1, 2: 0 });
    expect(() => replay(skirmish, { seats: 2, seed: 'work', moves: [{ work: 'battle' }], data: {} })).toThrow('Move 1 of the recording (the work "battle") was refused: The game is not waiting on the battle.');
    expect(() => replay(skirmish, { seats: 2, seed: 'work', moves: [{ expire: 1, window: 9 }], data: {} })).toThrow("Move 1 of the recording (seat 1's time running out) was refused: This time limit is for a window the game has left.");
  });

  it('plays random games at the fewest and the most seats, and fails a game whose state outgrows the host', () => {
    const report = checkGame(cribbage, { maxStateBytes: 1_000_000, games: 2 });
    expect(report.positions).toBeGreaterThan(0);
    expect(() => checkGame(cribbage, { maxStateBytes: report.largestState - 1, games: 2 })).toThrow(
      `Cribbage's state grew to ${report.largestState} bytes in a random game, and a host keeps at most ${report.largestState - 1}.`,
    );
  });

  it('asks every random game it plays to an end who won, and fails on a result the engine refuses', () => {
    const schema = defineSchema({ over: value<boolean>() });
    const game = rulesFor(schema).game({ name: 'Instant', players: { min: 2, max: 2 }, setup: () => ({ over: true }), moves: {}, result: () => ({ winners: [5] }) });
    expect(() => checkGame(game, { maxStateBytes: 1_000_000, games: 1 })).toThrow("In random game 0 (seed \"check:2:0\") after 0 moves: Instant's result names seat 5 as a winner");
  });
});

describe("the engine's checks of a world", () => {
  it('plays random moves through a hosted world and checks what each seat is told', () => {
    expect(checkHostedWorld(hall, { games: 1 }).positions).toBeGreaterThan(100);
  });

  it("fails a world whose who or when reads a partition the seat does not see, which a host would have to load to list a seat's moves", () => {
    const schema = defineSchema({ rooms: zone(piece({ seenBy: value<number[]>(), visitors: value<number>() }), { see: 'each' }) });
    const rules = rulesFor(schema);
    const peek = rules.move({ label: 'Peek', who: () => [1, 2], when: ({ state }) => (state.rooms['b']!.visitors > 0 ? true : 'Nobody has been to b.') }).apply(() => {});
    const nosy = rules.world({ name: 'Nosy', seats: 2, setup: () => ({ rooms: { a: { seenBy: [1, 2], visitors: 0 }, b: { seenBy: [2], visitors: 0 } } }), moves: { peek } });
    expect(() => checkHostedWorld(nosy, { games: 1 })).toThrow("In the hosted world after 0 moves: A move's who or when read rooms/b, which seat 1 does not see.");
  });
});
