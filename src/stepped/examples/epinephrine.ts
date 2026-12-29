import { defineSchema, piece, rulesFor, value, zone, type DeepReadonly, type Draft, type StateOf } from '../index.js';

// MERC's Epinephrine Shot (accessory-healing claims 46, 53; Decision 879) on a small fight; seat 1 is the dictator, the others rebels.

const merc = piece({ seat: value<number>(), sector: value<string>(), health: value<number>(), shot: value<boolean>() });

export const schema = defineSchema({
  mercs: zone(merc),
  turn: value<number>(),
  attacks: value<number>(),
  // MERCs left with no health, first asked first, and how many seats have declined for each.
  dying: value<{ merc: string; declined: number }[]>(),
  buried: value<string[]>(),
});
type Fight = StateOf<typeof schema>;
type Read = DeepReadonly<Fight>;

const ATTACKS = 2;
const sideOf = (seat: number): string => (seat === 1 ? 'dictator' : 'rebels');

// The seats whose shots may save a MERC: its own seat first when it carries one, then the others in seat order.
function askersOf(state: Read, id: string): number[] {
  const dying = state.mercs[id]!;
  const carriers = Object.entries(state.mercs).filter(([, other]) => other.shot && other.sector === dying.sector && sideOf(other.seat) === sideOf(dying.seat));
  const own = carriers.some(([carrier]) => carrier === id) ? [dying.seat] : [];
  const rest = [...new Set(carriers.map(([, carrier]) => carrier.seat))].filter((seat) => !own.includes(seat)).sort((a, b) => a - b);
  return [...own, ...rest];
}

function asking(state: Read): { readonly merc: string; readonly seat: number } | null {
  const [first] = state.dying;
  const seat = first && askersOf(state, first.merc)[first.declined];
  return first && seat !== undefined ? { merc: first.merc, seat } : null;
}

// Buries each MERC no seat is left to ask about.
function settle(draft: Draft<Fight>): void {
  while (draft.dying.length > 0 && asking(draft) === null) {
    const [first, ...rest] = draft.dying;
    draft.dying = rest;
    delete draft.mercs[first!.merc];
    draft.buried = [...draft.buried, first!.merc];
  }
}

const rules = rulesFor(schema);
const attacker = (state: Read): number => state.turn;

const attack = rules
  .move({ label: 'Attack', who: attacker, when: ({ state }) => (state.attacks > 0 ? true : 'You have no attacks left') })
  .choose('target', ({ state, seat }) => Object.keys(state.mercs).filter((id) => sideOf(state.mercs[id]!.seat) !== sideOf(seat) && state.mercs[id]!.health > 0), 'Choose a MERC to hit')
  .apply(({ draft, picks, log }) => {
    const target = draft.mercs[picks.target]!;
    target.health -= 1;
    draft.attacks -= 1;
    log(`MERC ${picks.target} was hit.`);
    if (target.health > 0) return;
    draft.dying = [...draft.dying, { merc: picks.target, declined: 0 }];
    settle(draft);
  });

const endTurn = rules.move({ label: 'End turn', who: attacker }).apply(({ draft }) => {
  draft.attacks = 0;
});

// The game waits on each MERC a shot may save before anything else goes on, one question at a time.
const shot = rules.reaction({ label: 'an Epinephrine Shot', asks: (state) => asking(state)?.seat ?? null });

const useEpinephrine = shot.move({ label: 'Use an Epinephrine Shot' }).apply(({ draft, seat, log }) => {
  const { merc: saved } = asking(draft)!;
  const own = draft.mercs[saved]!;
  // Its own shot when it carries one, else the first of this seat's there.
  const carriers = Object.keys(draft.mercs).filter((id) => draft.mercs[id]!.seat === seat && draft.mercs[id]!.shot && draft.mercs[id]!.sector === own.sector);
  const carrier = carriers.includes(saved) ? saved : carriers[0]!;
  draft.mercs[carrier]!.shot = false;
  own.health = 1;
  draft.dying = draft.dying.slice(1);
  log(`MERC ${carrier} used an Epinephrine Shot to save MERC ${saved}.`);
  settle(draft);
});

const declineEpinephrine = shot.move({ label: 'Do not use the shot' }).apply(({ draft }) => {
  const [first, ...rest] = draft.dying;
  draft.dying = [{ ...first!, declined: first!.declined + 1 }, ...rest];
  settle(draft);
});

export const epinephrine = rules.game({
  name: 'Epinephrine Shot',
  players: { min: 3, max: 3 },
  setup: () => ({
    mercs: {
      d1: { seat: 1, sector: 'A', health: 3, shot: false },
      r2: { seat: 2, sector: 'A', health: 1, shot: true },
      r3: { seat: 3, sector: 'A', health: 2, shot: true },
      r3b: { seat: 3, sector: 'B', health: 1, shot: true },
    },
    turn: 1,
    attacks: ATTACKS,
    dying: [],
    buried: [],
  }),
  // A side with no MERCs left has lost, and the turn passes once the attacker has no attacks left; never while a shot is being asked about.
  after: (draft, { end }) => {
    const standing = new Set(Object.values(draft.mercs).map(({ seat }) => sideOf(seat)));
    if (standing.size === 1) return end({ winners: [1, 2, 3].filter((seat) => standing.has(sideOf(seat))) });
    if (draft.attacks > 0) return;
    draft.turn = (draft.turn % 3) + 1;
    draft.attacks = ATTACKS;
  },
  moves: { attack, endTurn, useEpinephrine, declineEpinephrine },
});
