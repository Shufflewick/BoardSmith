import { defineSchema, events, perSeat, piece, rulesFor, value, zone, type DeepReadonly, type Draft, type StateOf } from '../index.js';

const card = piece({ rank: value<number>(), suit: value<'H' | 'D' | 'C' | 'S'>() });
const playedCard = piece({ rank: value<number>(), suit: value<'H' | 'D' | 'C' | 'S'>(), by: value<number>() });

export const schema = defineSchema({
  phase: value<'deal' | 'discarding' | 'play' | 'show' | 'over'>(),
  target: value<number>(),
  dealer: value<number>(),
  scores: perSeat(value<number>()),
  deck: zone(card, { see: 'nobody' }),
  hands: perSeat(zone(card), { see: 'owner' }),
  crib: zone(card, { see: 'nobody' }),
  // The crib turned face up at the show, so everyone can check its score.
  shownCrib: zone(card),
  starter: zone(card),
  // Every card played this round, with the seat that played it, so the show can score each seat's four.
  played: zone(playedCard),
  // The cards of the current count, in the order played.
  count: value<string[]>(),
  total: value<number>(),
  turn: value<number>(),
  saidGo: perSeat(value<boolean>()),
  lastToPlay: value<number | null>(),
  // Each seat's hand and the crib as scored at the show; null outside it.
  show: value<{ hands: Record<number, number>; crib: number } | null>(),
  acknowledged: perSeat(value<boolean>()),
});
type Cribbage = StateOf<typeof schema>;
type Card = DeepReadonly<Cribbage['deck'][string]>;
type Table = Draft<Cribbage>;

const SEATS = [1, 2] as const;
const points = (c: Card): number => Math.min(c.rank, 10);
const named = (c: Card): string => `${({ 1: 'A', 11: 'J', 12: 'Q', 13: 'K' } as Record<number, string>)[c.rank] ?? c.rank}${c.suit}`;
const other = (seat: number): number => 3 - seat;

function addPoints(draft: Table, seat: number, scored: number): void {
  if (draft.phase === 'over') return;
  draft.scores[seat]! += scored;
  if (draft.scores[seat]! >= draft.target) draft.phase = 'over';
}

function runPoints(ranks: readonly number[]): number {
  const counts = new Map<number, number>();
  for (const rank of ranks) counts.set(rank, (counts.get(rank) ?? 0) + 1);
  let total = 0;
  for (let low = 1; low <= 13; low += 1) {
    if (!counts.has(low) || counts.has(low - 1)) continue;
    let length = 0;
    let ways = 1;
    while (counts.has(low + length)) ways *= counts.get(low + length++)!;
    if (length >= 3) total += length * ways;
  }
  return total;
}

function fifteens(cards: readonly Card[]): number {
  let total = 0;
  for (let mask = 1; mask < 1 << cards.length; mask += 1) {
    if (cards.reduce((sum, c, i) => (mask & (1 << i) ? sum + points(c) : sum), 0) === 15) total += 2;
  }
  return total;
}

const pairs = (cards: readonly Card[]): number => cards.reduce((total, c, i) => total + 2 * cards.slice(i + 1).filter((later) => later.rank === c.rank).length, 0);

// Four of a suit in a hand score 4, or 5 with the starter; the crib scores only all five.
function flush(hand: readonly Card[], starter: Card, isCrib: boolean): number {
  if (!hand.every((c) => c.suit === hand[0]!.suit)) return 0;
  if (starter.suit === hand[0]!.suit) return 5;
  return isCrib ? 0 : 4;
}

// A hand of four (or the crib) with the starter: fifteens, pairs, runs, flush and nobs.
export function scoreHand(hand: readonly Card[], starter: Card, isCrib: boolean): number {
  const all = [...hand, starter];
  const nobs = hand.some((c) => c.rank === 11 && c.suit === starter.suit) ? 1 : 0;
  return fifteens(all) + pairs(all) + runPoints(all.map((c) => c.rank)) + flush(hand, starter, isCrib) + nobs;
}

// What laying the last card of `count` scores: fifteen, thirty-one, pairs and runs.
export function scorePegging(count: readonly Card[], total: number): number {
  let scored = total === 15 || total === 31 ? 2 : 0;
  const last = count[count.length - 1]!;
  let same = 1;
  while (same < count.length && count[count.length - 1 - same]!.rank === last.rank) same += 1;
  scored += [0, 0, 2, 6, 12][same]!;
  for (let length = count.length; length >= 3; length -= 1) {
    const ranks = count.slice(-length).map((c) => c.rank).sort((a, b) => a - b);
    if (ranks.every((rank, i) => i === 0 || rank === ranks[i - 1]! + 1)) {
      scored += length;
      break;
    }
  }
  return scored;
}

const playable = (state: DeepReadonly<Cribbage>, seat: number): string[] =>
  Object.keys(state.hands[seat]!).filter((id) => state.total + points(state.hands[seat]![id]!) <= 31);

function endCount(draft: Table): void {
  draft.count = [];
  draft.total = 0;
  for (const seat of SEATS) draft.saidGo[seat] = false;
}

function scoreShow(draft: Table): void {
  const starter = Object.values(draft.starter)[0]!;
  const nonDealer = other(draft.dealer);
  const keptBy = (seat: number) => Object.values(draft.played).filter((c) => c.by === seat);
  const hands = { [nonDealer]: scoreHand(keptBy(nonDealer), starter, false), [draft.dealer]: scoreHand(keptBy(draft.dealer), starter, false) };
  const crib = scoreHand(Object.values(draft.crib), starter, true);
  draft.show = { hands, crib };
  for (const [id, cribCard] of Object.entries(draft.crib)) {
    draft.shownCrib[id] = cribCard;
    delete draft.crib[id];
  }
  addPoints(draft, nonDealer, hands[nonDealer]!);
  addPoints(draft, draft.dealer, hands[draft.dealer]!);
  addPoints(draft, draft.dealer, crib);
  if (draft.phase !== 'over') draft.phase = 'show';
}

// The last to play pegs one for Go or the last card, unless the count reached 31, and a new count starts.
function closeCount(draft: Table): void {
  if (draft.total > 0 && draft.total < 31) addPoints(draft, draft.lastToPlay!, 1);
  endCount(draft);
}

// Pass the count to whoever can act, settling Go, the end of a count and the end of the round on the way.
function settlePegging(draft: Table): void {
  const holds = (seat: number) => Object.keys(draft.hands[seat]!).length > 0;
  const canAct = (seat: number) => holds(seat) && !draft.saidGo[seat];
  while (draft.phase === 'play') {
    if (!SEATS.some(holds)) {
      closeCount(draft);
      if (draft.phase === 'play') scoreShow(draft);
      return;
    }
    if (canAct(draft.turn)) return;
    if (canAct(other(draft.turn))) {
      draft.turn = other(draft.turn);
      return;
    }
    closeCount(draft);
    draft.turn = other(draft.lastToPlay!);
  }
}

function deal(draft: Table, shuffle: <T>(items: readonly T[]) => T[]): void {
  for (const pile of [draft.crib, draft.shownCrib, draft.starter, draft.played, ...SEATS.map((seat) => draft.hands[seat]!)]) {
    for (const [id, { rank, suit }] of Object.entries(pile)) {
      draft.deck[id] = { rank, suit };
      delete pile[id];
    }
  }
  const order = shuffle(Object.keys(draft.deck));
  const nonDealer = other(draft.dealer);
  for (let i = 0; i < 12; i += 1) {
    const id = order[i]!;
    draft.hands[i % 2 === 0 ? nonDealer : draft.dealer]![id] = draft.deck[id]!;
    delete draft.deck[id];
  }
  draft.show = null;
  for (const seat of SEATS) draft.acknowledged[seat] = false;
  draft.phase = 'discarding';
}

const rules = rulesFor(schema, { phase: 'phase', events: events<{ type: 'played'; card: Card; by: number; total: number }>() });
const pegging = (state: DeepReadonly<Cribbage>): number => state.turn;

const discard = rules
  .move({ label: 'Discard 2 cards to the crib', phase: 'discarding', who: (state) => SEATS.filter((seat) => Object.keys(state.hands[seat]!).length === 6) })
  .chooseMany('cards', ({ state, seat }) => ({ from: Object.keys(state.hands[seat]!), min: 2, max: 2 }), 'Select 2 cards to discard')
  .apply(({ draft, seat, picks, log }) => {
    log(`You laid ${picks.cards.map((id) => named(draft.hands[seat]![id]!)).join(' and ')} in the crib.`, { to: [seat] });
    log(`Seat ${seat} laid 2 cards in the crib.`);
    for (const id of picks.cards) {
      draft.crib[id] = draft.hands[seat]![id]!;
      delete draft.hands[seat]![id];
    }
  });

const playCard = rules
  .move({ label: 'Play a card', phase: 'play', who: pegging, when: ({ state, seat }) => (playable(state, seat).length > 0 ? true : 'Every card you hold would take the count past 31: say Go') })
  .choose('card', ({ state, seat }) => playable(state, seat), 'Choose a card to play')
  .apply(({ draft, seat, picks, emit, log }) => {
    const { rank, suit } = draft.hands[seat]![picks.card]!;
    delete draft.hands[seat]![picks.card];
    draft.played[picks.card] = { rank, suit, by: seat };
    draft.count = [...draft.count, picks.card];
    draft.total += Math.min(rank, 10);
    emit({ type: 'played', card: { rank, suit }, by: seat, total: draft.total });
    log(`Seat ${seat} played ${named({ rank, suit })} for ${draft.total}.`);
    draft.lastToPlay = seat;
    addPoints(draft, seat, scorePegging(draft.count.map((id) => draft.played[id]!), draft.total));
    if (draft.total === 31) endCount(draft);
    draft.turn = other(seat);
  });

const sayGo = rules
  .move({ label: 'Say "Go"', phase: 'play', who: pegging, when: ({ state, seat }) => (playable(state, seat).length === 0 ? true : 'You can still play a card') })
  .apply(({ draft, seat }) => {
    draft.saidGo[seat] = true;
    draft.turn = other(seat);
  });

const acknowledge = rules
  .move({ label: 'Continue', phase: 'show', who: (state) => SEATS.filter((seat) => !state.acknowledged[seat]) })
  .apply(({ draft, seat }) => {
    draft.acknowledged[seat] = true;
  });

export const cribbage = rules.game({
  name: 'Cribbage',
  players: { min: 2, max: 2 },
  options: { target: { type: 'number', label: 'Points to win', default: 121, min: 61, max: 121, step: 60 } },
  setup: ({ newId, random, perSeat: eachSeat, options }) => {
    const deck: Cribbage['deck'] = {};
    for (const suit of ['H', 'D', 'C', 'S'] as const) for (let rank = 1; rank <= 13; rank += 1) deck[newId()] = { rank, suit };
    return {
      phase: 'deal',
      target: options.target,
      dealer: random.nextInt(2) + 1,
      scores: eachSeat(() => 0),
      deck,
      hands: eachSeat(() => ({})),
      crib: {},
      shownCrib: {},
      starter: {},
      played: {},
      count: [],
      total: 0,
      turn: 1,
      saidGo: eachSeat(() => false),
      lastToPlay: null,
      show: null,
      acknowledged: eachSeat(() => false),
    };
  },
  after: (draft, { random }) => {
    if (draft.phase === 'show' && SEATS.every((seat) => draft.acknowledged[seat])) {
      draft.dealer = other(draft.dealer);
      draft.phase = 'deal';
    }
    if (draft.phase === 'deal') deal(draft, random.shuffle);
    if (draft.phase === 'discarding' && Object.keys(draft.crib).length === 4) {
      const cut = random.pick(Object.keys(draft.deck));
      draft.starter[cut] = draft.deck[cut]!;
      delete draft.deck[cut];
      draft.phase = 'play';
      draft.turn = other(draft.dealer);
      draft.lastToPlay = null;
      if (draft.starter[cut]!.rank === 11) addPoints(draft, draft.dealer, 2);
    }
    settlePegging(draft);
  },
  moves: { discard, playCard, sayGo, acknowledge },
});
