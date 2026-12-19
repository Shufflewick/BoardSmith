import { types } from 'node:util';
import { describe, expect, it } from 'vitest';
import { defineSchema, perSeat, piece, play, rulesFor, searchMove, start, value, viewOf, type GameRules, type Json, type State, type Views, zone } from './index.js';
import { checkers } from './examples/checkers.js';
import { candidates } from './picking.js';

const nimSchema = defineSchema({ pile: value<number>(), turn: value<number>(), winner: value<number | null>() });
const nimRules = rulesFor(nimSchema);
const take = nimRules
  .move({ label: 'Take', who: (state) => (state.winner === null ? state.turn : []) })
  .choose('count', ({ state }) => [1, 2].filter((count) => count <= state.pile))
  .apply(({ draft, seat, picks }) => {
    if (types.isProxy(draft)) throw new Error('The search made this move on a tracked draft.');
    draft.pile -= picks.count;
    if (draft.pile === 0) draft.winner = seat;
    draft.turn = 3 - seat;
  });
const nim = nimRules.game({
  name: 'Nim',
  players: { min: 2, max: 2 },
  setup: () => ({ pile: 5, turn: 1, winner: null }),
  moves: { take },
  bot: {
    fill: (view) => view,
    score: (state, seat) => (state.winner === null ? 0.5 : state.winner === seat ? 1 : 0),
  },
});

const secretSchema = defineSchema({ secrets: perSeat(value<number>(), { see: 'owner' }), turn: value<number>(), passes: value<number>() });
const secretRules = rulesFor(secretSchema);
const pass = secretRules.move({ label: 'Pass', who: (state) => (state.passes < 2 ? state.turn : []) }).apply(({ draft, seat }) => {
  draft.passes += 1;
  draft.turn = 3 - seat;
});
const filled: unknown[] = [];
const secrets = (fill: (view: { readonly secrets: { readonly mine: number }; readonly turn: number; readonly passes: number }, seat: number) => { secrets: Record<number, number>; turn: number; passes: number }) =>
  secretRules.game({
    name: 'Secrets',
    players: { min: 2, max: 2 },
    setup: () => ({ secrets: { 1: 11, 2: 22 }, turn: 1, passes: 0 }),
    moves: { pass },
    bot: {
      fill: (view, { seat }) => {
        filled.push(view);
        // @ts-expect-error The view holds only this seat's own secret.
        void view.secrets.others;
        return fill(view, seat);
      },
      score: () => 0.5,
    },
  });

const card = piece({ id: value<string>(), up: value<boolean>() });
const tableSchema = defineSchema({ hand: zone(card), table: zone(card), turn: value<number>() });
const tableRules = rulesFor(tableSchema);
const lay = tableRules
  .move({ label: 'Lay', who: (state) => state.turn })
  .choose('card', ({ state }) => Object.values(state.hand))
  .apply(({ draft, picks }) => {
    draft.table[picks.card.id] = picks.card;
    draft.table[picks.card.id]!.up = true;
    if (draft.hand[picks.card.id]!.up) throw new Error('Laying a card turned over the one in hand too.');
  });
const laying = tableRules.game({
  name: 'Laying',
  players: { min: 1, max: 1 },
  setup: () => ({ hand: { a: { id: 'a', up: false }, b: { id: 'b', up: false } }, table: {}, turn: 1 }),
  moves: { lay },
  bot: { fill: (view) => view, score: () => 0.5 },
});

function botMove<T, W extends Views>(game: GameRules<T, W>, state: State<T>, seat: number, seed: string) {
  const found = searchMove(game, { view: viewOf(game.schema, state as State<unknown>, seat), seats: Object.keys(state.steps).length, seat, seed, level: 'easy' });
  if (!found.ok) throw new Error(found.reason);
  return found;
}

describe('the bot', () => {
  it('finds the winning move, searching plain copies of the state', () => {
    const { state } = start(nim, { seed: 'nim', seats: 2 });
    expect(botMove(nim, state, 1, 'a')).toEqual({ ok: true, move: 'take', picks: { count: 2 } });
  });

  it('plays checkers against itself to the end of the game', () => {
    let { state } = start(checkers, { seed: 'bots', seats: 2 });
    for (let ply = 0; state.data.outcome === null; ply += 1) {
      const seat = state.data.turn;
      const { move, picks } = botMove(checkers, state, seat, `ply ${ply}`);
      const played = play(checkers, state, { seat, move, picks, step: state.steps[seat]! });
      if (!played.ok) throw new Error(played.reason);
      state = played.state;
    }
    expect(state.data.outcome).not.toBeNull();
  }, 60_000);

  it('gives the same move for the same view and seed', () => {
    const { state } = start(checkers, { seed: 'same', seats: 2 });
    expect(botMove(checkers, state, 1, 'seed')).toEqual(botMove(checkers, state, 1, 'seed'));
  });

  it('hands the fill only what its seat sees', () => {
    filled.length = 0;
    const game = secrets((view, seat) => ({ secrets: { [seat]: view.secrets.mine, [3 - seat]: 0 }, turn: view.turn, passes: view.passes }));
    const { state } = start(game, { seed: 's', seats: 2 });
    botMove(game, state, 1, 'fill');
    expect(filled[0]).toEqual({ secrets: { mine: 11 }, turn: 1, passes: 0 });
  });

  it('refuses a fill that changes what its seat sees', () => {
    const game = secrets((view, seat) => ({ secrets: { [seat]: view.secrets.mine + 1, [3 - seat]: 0 }, turn: view.turn, passes: view.passes }));
    const { state } = start(game, { seed: 's', seats: 2 });
    expect(() => botMove(game, state, 1, 'fill')).toThrow("Secrets's bot filled in seat 1's view as a state the seat would see differently");
  });

  it('plays its picks on copies, so a move cannot change the piece it picked where it lay', () => {
    const { state } = start(laying, { seed: 'lay', seats: 1 });
    expect(botMove(laying, state, 1, 'lay').move).toBe('lay');
  });

  it('never picks one option twice when the options repeat', () => {
    expect(candidates({ name: 'goods', kind: 'chooseMany', from: ['gold', 'gold', 'wood'], min: 2, max: 2 })).toEqual([['gold', 'wood']]);
  });

  it('names the levels when asked for another', () => {
    const { state } = start(checkers, { seed: 'level', seats: 2 });
    expect(searchMove(checkers, { view: viewOf(checkers.schema, state, 1), seats: 2, seat: 1, seed: 's', level: 'Hard' as 'hard' })).toEqual({ ok: false, reason: 'There is no bot level "Hard". Ask for easy, medium or hard.' });
  });

  it('says why it has no move to give', () => {
    const { state } = start(nim, { seed: 'nim', seats: 2 });
    expect(searchMove(nim, { view: viewOf(nim.schema, state, 2) as Json, seats: 2, seat: 2, seed: 's', level: 'easy' })).toEqual({ ok: false, reason: 'Seat 2 has no move to make now.' });
    const { bot: _none, ...withoutBot } = nim;
    expect(searchMove(withoutBot, { view: viewOf(nim.schema, state, 1), seats: 2, seat: 1, seed: 's', level: 'easy' })).toEqual({ ok: false, reason: 'Nim has no bot: give its rules a bot to fill in what a seat cannot see and score a position.' });
  });
});
