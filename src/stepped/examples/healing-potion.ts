import { defineSchema, piece, rulesFor, value, zone, type DeepReadonly, type Draft, type StateOf } from '../index.js';

// A Healing Potion offered out of turn, on a small fight; seat 1 plays the ogres, the others the knights.

const fighter = piece({ seat: value<number>(), room: value<string>(), health: value<number>(), potion: value<boolean>() });

export const schema = defineSchema({
  fighters: zone(fighter),
  turn: value<number>(),
  attacks: value<number>(),
  // Fighters left with no health, first asked first, and how many seats have declined for each.
  dying: value<{ fighter: string; declined: number }[]>(),
  buried: value<string[]>(),
});
type Fight = StateOf<typeof schema>;
type Read = DeepReadonly<Fight>;

const ATTACKS = 2;
const sideOf = (seat: number): string => (seat === 1 ? 'ogres' : 'knights');

// The seats whose potions may save a fighter: its own seat first when it carries one, then the others in seat order.
function askersOf(state: Read, id: string): number[] {
  const dying = state.fighters[id]!;
  const carriers = Object.entries(state.fighters).filter(([, other]) => other.potion && other.room === dying.room && sideOf(other.seat) === sideOf(dying.seat));
  const own = carriers.some(([carrier]) => carrier === id) ? [dying.seat] : [];
  const rest = [...new Set(carriers.map(([, carrier]) => carrier.seat))].filter((seat) => !own.includes(seat)).sort((a, b) => a - b);
  return [...own, ...rest];
}

function asking(state: Read): { readonly fighter: string; readonly seat: number } | null {
  const [first] = state.dying;
  const seat = first && askersOf(state, first.fighter)[first.declined];
  return first && seat !== undefined ? { fighter: first.fighter, seat } : null;
}

// Buries each fighter no seat is left to ask about.
function settle(draft: Draft<Fight>): void {
  while (draft.dying.length > 0 && asking(draft) === null) {
    const [first, ...rest] = draft.dying;
    draft.dying = rest;
    delete draft.fighters[first!.fighter];
    draft.buried = [...draft.buried, first!.fighter];
  }
}

const rules = rulesFor(schema);
const attacker = (state: Read): number => state.turn;

const attack = rules
  .move({ label: 'Attack', who: attacker, when: ({ state }) => (state.attacks > 0 ? true : 'You have no attacks left') })
  .choose('target', ({ state, seat }) => Object.keys(state.fighters).filter((id) => sideOf(state.fighters[id]!.seat) !== sideOf(seat) && state.fighters[id]!.health > 0), 'Choose a fighter to hit')
  .apply(({ draft, picks, log }) => {
    const target = draft.fighters[picks.target]!;
    target.health -= 1;
    draft.attacks -= 1;
    log(`Fighter ${picks.target} was hit.`);
    if (target.health > 0) return;
    draft.dying = [...draft.dying, { fighter: picks.target, declined: 0 }];
    settle(draft);
  });

const endTurn = rules.move({ label: 'End turn', who: attacker }).apply(({ draft }) => {
  draft.attacks = 0;
});

// The game waits on each fighter a potion may save before anything else goes on, one question at a time.
const potion = rules.reaction({ label: 'a Healing Potion', asks: (state) => asking(state)?.seat ?? null });

const usePotion = potion.move({ label: 'Use a Healing Potion' }).apply(({ draft, seat, log }) => {
  const { fighter: saved } = asking(draft)!;
  const own = draft.fighters[saved]!;
  // Its own potion when it carries one, else the first of this seat's there.
  const carriers = Object.keys(draft.fighters).filter((id) => draft.fighters[id]!.seat === seat && draft.fighters[id]!.potion && draft.fighters[id]!.room === own.room);
  const carrier = carriers.includes(saved) ? saved : carriers[0]!;
  draft.fighters[carrier]!.potion = false;
  own.health = 1;
  draft.dying = draft.dying.slice(1);
  log(`Fighter ${carrier} used a Healing Potion to save fighter ${saved}.`);
  settle(draft);
});

const declinePotion = potion.move({ label: 'Do not use the potion' }).apply(({ draft }) => {
  const [first, ...rest] = draft.dying;
  draft.dying = [{ ...first!, declined: first!.declined + 1 }, ...rest];
  settle(draft);
});

export const healingPotion = rules.game({
  name: 'Healing Potion',
  players: { min: 3, max: 3 },
  setup: () => ({
    fighters: {
      d1: { seat: 1, room: 'A', health: 3, potion: false },
      r2: { seat: 2, room: 'A', health: 1, potion: true },
      r3: { seat: 3, room: 'A', health: 2, potion: true },
      r3b: { seat: 3, room: 'B', health: 1, potion: true },
    },
    turn: 1,
    attacks: ATTACKS,
    dying: [],
    buried: [],
  }),
  // A side with no fighters left has lost, and the turn passes once the attacker has no attacks left; never while a potion is being asked about.
  after: (draft, { end }) => {
    const standing = new Set(Object.values(draft.fighters).map(({ seat }) => sideOf(seat)));
    if (standing.size === 1) return end({ winners: [1, 2, 3].filter((seat) => standing.has(sideOf(seat))) });
    if (draft.attacks > 0) return;
    draft.turn = (draft.turn % 3) + 1;
    draft.attacks = ATTACKS;
  },
  moves: { attack, endTurn, usePotion, declinePotion },
});
