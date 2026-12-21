import { describe, expect, expectTypeOf, it } from 'vitest';
import { addressedTo, defineSchema, events, perSeat, piece, play, rulesFor, start, value, zone, type GameEvent, type StateOf } from './index.js';

const card = piece({ rank: value<number>() });
const schema = defineSchema({
  deck: zone(card, { see: 'nobody' }),
  hands: perSeat(zone(card), { see: 'owner' }),
  table: zone(card),
  turn: value<number>(),
});
type Card = StateOf<typeof card>;
const rules = rulesFor(schema, { events: events<{ type: 'played'; card: Card; by: number } | { type: 'dealt'; count: number }>() });

const draw = rules.move({ label: 'Draw', who: (state) => state.turn }).apply(({ draft, seat, log }) => {
  const [id] = Object.keys(draft.deck);
  draft.hands[seat]![id!] = draft.deck[id!]!;
  delete draft.deck[id!];
  log(`You drew a ${draft.hands[seat]![id!]!.rank}.`, { to: [seat] });
  log(`Seat ${seat} drew a card.`);
});

const playCard = rules
  .move({ label: 'Play', who: (state) => state.turn })
  .choose('card', ({ state, seat }) => Object.keys(state.hands[seat]!))
  .apply(({ draft, seat, picks, emit }) => {
    draft.table[picks.card] = draft.hands[seat]![picks.card]!;
    delete draft.hands[seat]![picks.card];
    emit({ type: 'played', card: draft.table[picks.card]!, by: seat });
    draft.table[picks.card]!.rank += 100;
    draft.turn = 3 - seat;
  });

const talk = rules.move({ label: 'Talk', who: (state) => state.turn }).apply(({ log }) => {
  log('Nothing happens.');
});

const loop = rules.move({ label: 'Loop', who: (state) => state.turn }).apply(({ draft, emit }) => {
  const looped = draft.table as Record<string, unknown>;
  looped['self'] = looped;
  emit({ type: 'dealt', count: 0, looped } as never);
});

const misaddressed = rules.move({ label: 'Whisper', who: (state) => state.turn }).apply(({ log }) => {
  log('Psst.', { to: [3] });
});

const game = rules.game({
  name: 'Test',
  players: { min: 1, max: 4 },
  setup: ({ newId }) => {
    const deck: StateOf<typeof schema>['deck'] = {};
    for (let rank = 1; rank <= 5; rank += 1) deck[newId()] = { rank };
    return { deck, hands: { 1: {}, 2: {} }, table: {}, turn: 1 };
  },
  after: (draft, { emit }) => {
    if (Object.keys(draft.deck).length === 5) emit({ type: 'dealt', count: 5 });
  },
  moves: { draw, playCard, talk, misaddressed, loop },
});

function made(move: string, picks: Record<string, unknown> = {}, state = start(game, { seed: 's', seats: 2 }).state) {
  const result = play(game, state, { seat: 1, move, picks, step: state.steps[1]! });
  if (!result.ok) throw new Error(result.reason);
  return result;
}

describe('events and log lines', () => {
  it('types the events a game emits from what its rules declared', () => {
    expectTypeOf<GameEvent<typeof game>>().toEqualTypeOf<{ type: 'played'; card: Card; by: number } | { type: 'dealt'; count: number }>();
    rules.move({ label: 'Stray', who: () => 1 }).apply(({ emit }) => {
      // @ts-expect-error an event the rules did not declare
      emit({ type: 'scored', points: 2 });
    });
    rulesFor(schema).move({ label: 'Silent', who: () => 1 }).apply(({ emit }) => {
      // @ts-expect-error a game that declares no events emits none
      emit({ type: 'played' });
    });
  });

  it('returns events and log lines beside the changes, including those after writes at the start', () => {
    expect(start(game, { seed: 's', seats: 2 }).events).toEqual([{ what: { type: 'dealt', count: 5 } }]);
    const drawn = made('draw');
    const id = Object.keys(drawn.state.data.hands[1]!)[0]!;
    const result = made('playCard', { card: id }, drawn.state);
    expect(result.events).toEqual([{ what: { type: 'played', card: { rank: drawn.state.data.hands[1]![id]!.rank }, by: 1 } }]);
  });

  it('gives a log line addressed to one seat to that seat alone', () => {
    const { log } = made('draw');
    expect(addressedTo(log, 1)).toEqual(['You drew a 1.', 'Seat 1 drew a card.']);
    expect(addressedTo(log, 2)).toEqual(['Seat 1 drew a card.']);
    expect(addressedTo(log, 'spectator')).toEqual(['Seat 1 drew a card.']);
  });

  it('keeps the log out of the game state', () => {
    const before = start(game, { seed: 's', seats: 2 }).state;
    const result = made('talk', {}, before);
    expect(result.state.data).toBe(before.data);
    expect(result.changes.every((change) => change.path[0] === 'steps')).toBe(true);
  });

  it('says plainly when an event holds itself', () => {
    expect(() => made('loop')).toThrow(/Cannot store event.looped.self inside itself/);
  });

  it('refuses a line addressed to a seat the game does not have', () => {
    expect(() => made('misaddressed')).toThrow(/addressed to seat 3, but this game's seats are 1, 2/);
  });
});
