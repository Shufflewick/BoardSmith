import { describe, expect, it } from 'vitest';
import { SeededRandom } from '../../utils/random.js';
import { canUndo, createState, nextPick, offers, play, start, undo, view, type State, type StateOf, type UndoRow } from '../index.js';
import { cribbage, schema, scoreHand } from './cribbage.js';

type Cribbage = StateOf<typeof schema>;

function submitted(state: State<Cribbage>, seat: number, move: string, picks: Record<string, unknown> = {}): State<Cribbage> {
  const result = play(cribbage, state, { seat, move, picks, step: state.steps[seat]! });
  if (!result.ok) throw new Error(result.reason);
  return result.state;
}

const card = (text: string) => ({ rank: { A: 1, J: 11, Q: 12, K: 13 }[text.slice(0, -1)] ?? Number(text.slice(0, -1)), suit: text.slice(-1) as 'H' });

// A round already in the play: each seat's four cards, seat 2 dealing, so seat 1 leads.
function pegging(hands: Record<number, string[]>, starter = 'KS'): State<Cribbage> {
  return createState({
    schema,
    seed: 'pegging',
    seats: 2,
    setup: ({ perSeat }) => ({
      phase: 'play',
      target: 121,
      dealer: 2,
      scores: perSeat(() => 0),
      deck: {},
      hands: perSeat((seat) => Object.fromEntries(hands[seat]!.map((c) => [c, card(c)]))),
      shownCrib: {},
      crib: Object.fromEntries(['2C', '3C', '4C', '9D'].map((c) => [`crib-${c}`, card(c)])),
      starter: { [starter]: card(starter) },
      played: {},
      count: [],
      total: 0,
      turn: 1,
      saidGo: perSeat(() => false),
      lastToPlay: null,
      show: null,
      acknowledged: perSeat(() => false),
    }),
  });
}

describe('cribbage on plain-data state', () => {
  it('deals six cards each on its own, then cuts and starts the play once both seats discard at the same time', () => {
    const dealt = start(cribbage, { seed: 'crib', seats: 2 }).state;
    expect(dealt.data.phase).toBe('discarding');
    expect(Object.keys(dealt.data.hands[1]!)).toHaveLength(6);
    expect(Object.keys(dealt.data.hands[2]!)).toHaveLength(6);
    const firstTwo = (seat: number) => Object.keys(dealt.data.hands[seat]!).slice(0, 2);
    const oneDiscarded = submitted(dealt, 2, 'discard', { cards: firstTwo(2) });
    expect(oneDiscarded.steps[1]).toBe(dealt.steps[1]);
    const playing = submitted(oneDiscarded, 1, 'discard', { cards: firstTwo(1) });
    expect(playing.data.phase).toBe('play');
    expect(Object.keys(playing.data.starter)).toHaveLength(1);
    expect(playing.data.turn).toBe(3 - playing.data.dealer);
  });

  it("lets a seat take back its discard until the other seat's discard cuts the starter", () => {
    const rows: UndoRow[] = [];
    const move = (state: State<Cribbage>, seat: number, cards: string[]) => {
      const result = play(cribbage, state, { seat, move: 'discard', picks: { cards }, step: state.steps[seat]! });
      if (!result.ok) throw new Error(result.reason);
      rows.push(result.undo);
      return result.state;
    };
    const dealt = start(cribbage, { seed: 'crib', seats: 2 }).state;
    const hand = (seat: number) => Object.keys(dealt.data.hands[seat]!);
    const discarded = move(dealt, 2, hand(2).slice(0, 2));
    const taken = undo(cribbage, discarded, rows, { seat: 2, step: discarded.steps[2]! });
    if (!taken.ok) throw new Error(taken.reason);
    expect(taken.state.data).toEqual(dealt.data);
    rows.splice(0, rows.length, ...taken.rows);
    const playing = move(move(taken.state, 2, hand(2).slice(2, 4)), 1, hand(1).slice(0, 2));
    expect(playing.data.phase).toBe('play');
    expect(canUndo(cribbage, playing, rows, 1)).toBe('Your last move led to a random draw, so it cannot be taken back.');
    expect(canUndo(cribbage, playing, rows, 2)).toBe('A move since then cannot be taken back, so neither can your earlier ones.');
  });

  it('scores the show: the 29 hand, a flush, and a crib flush only with the starter', () => {
    expect(scoreHand(['5H', '5D', '5C', 'JS'].map(card), card('5S'), false)).toBe(29);
    expect(scoreHand(['2H', '4H', '6H', '8H'].map(card), card('KS'), false)).toBe(4);
    expect(scoreHand(['2H', '4H', '6H', '8H'].map(card), card('KS'), true)).toBe(0);
    expect(scoreHand(['2H', '4H', '6H', '8H'].map(card), card('QH'), true)).toBe(5);
  });

  it('pegs fifteens, pairs, runs, thirty-one, Go and the last card', () => {
    let state = pegging({ 1: ['5H', '6H', '10S', 'AC'], 2: ['10H', '4D', '5D', 'QD'] });
    state = submitted(state, 1, 'playCard', { card: '5H' });
    state = submitted(state, 2, 'playCard', { card: '10H' });
    expect(state.data.scores).toEqual({ 1: 0, 2: 2 });
    state = submitted(state, 1, 'playCard', { card: '6H' });
    state = submitted(state, 2, 'playCard', { card: '4D' });
    expect(state.data.total).toBe(25);
    expect(state.data.scores).toEqual({ 1: 0, 2: 2 });
    state = submitted(state, 1, 'playCard', { card: 'AC' });
    expect(state.data.total).toBe(26);
    state = submitted(state, 2, 'playCard', { card: '5D' });
    expect(state.data.scores).toEqual({ 1: 0, 2: 4 });
    expect(state.data.total).toBe(0);
    expect(state.data.turn).toBe(1);
    state = submitted(state, 1, 'playCard', { card: '10S' });
    state = submitted(state, 2, 'playCard', { card: 'QD' });
    expect(state.data.phase).toBe('show');
    expect(Object.keys(view(cribbage, state, 1).data.shownCrib).sort()).toEqual(['crib-2C', 'crib-3C', 'crib-4C', 'crib-9D']);
    expect(view(cribbage, state, 'spectator').data.crib).toEqual({ hidden: true, count: 0 });
    expect(state.data.scores[2]).toBe(4 + 1 + scoreHand([card('10H'), card('4D'), card('5D'), card('QD')], card('KS'), false) + scoreHand(['2C', '3C', '4C', '9D'].map(card), card('KS'), true));
  });

  it('offers Go only to a seat that cannot play, and gives the point to the last to play when neither can', () => {
    let state = pegging({ 1: ['KH', 'QH', '9S', 'AC'], 2: ['JH', '8D', '7D', '3D'] });
    state = submitted(state, 1, 'playCard', { card: 'KH' });
    state = submitted(state, 2, 'playCard', { card: 'JH' });
    expect(offers(cribbage, state)[1]!.moves.map(({ move, available }) => [move, available])).toEqual([['playCard', true], ['sayGo', false]]);
    state = submitted(state, 1, 'playCard', { card: '9S' });
    expect(offers(cribbage, state)[2]!.moves.map(({ move, available }) => [move, available])).toEqual([['playCard', false], ['sayGo', true]]);
    state = submitted(state, 2, 'sayGo');
    expect(state.data.turn).toBe(1);
    state = submitted(state, 1, 'playCard', { card: 'AC' });
    expect(state.data.total).toBe(30);
    state = submitted(state, 1, 'sayGo');
    expect(state.data.scores).toEqual({ 1: 1, 2: 0 });
    expect(state.data.total).toBe(0);
    expect(state.data.turn).toBe(2);
  });

  it.each([
    [121, {}],
    [61, { target: 61 }],
  ])('plays whole games to %i from the moves it offers', (target, options) => {
    for (const seed of ['one', 'two', 'three']) {
      const random = new SeededRandom(seed);
      let state = start(cribbage, { seed, seats: 2, options }).state;
      while (state.data.phase !== 'over') {
        const [seat, { moves }] = Object.entries(offers(cribbage, state)).find(([, seatOffers]) => seatOffers.moves.some((offer) => offer.available))!;
        const move = random.pick(moves.filter((offer) => offer.available)).move;
        const picks: Record<string, unknown> = {};
        for (let next = nextPick(cribbage, state, { seat: Number(seat), move, picks }); next.ok && next.next; next = nextPick(cribbage, state, { seat: Number(seat), move, picks })) {
          const stage = next.next;
          if (stage.kind === 'choose') picks[stage.name] = random.pick(stage.options);
          else if (stage.kind === 'chooseMany') picks[stage.name] = random.shuffle(stage.from).slice(0, stage.min);
          else throw new Error(`Cribbage has no ${stage.kind} pick.`);
        }
        state = submitted(state, Number(seat), move, picks);
      }
      expect(Math.max(...Object.values(state.data.scores))).toBeGreaterThanOrEqual(target);
      expect(Math.max(...Object.values(state.data.scores))).toBeLessThan(target + 30);
      expect(Object.values(offers(cribbage, state)).every((seatOffers) => seatOffers.moves.length === 0)).toBe(true);
    }
  });
});
