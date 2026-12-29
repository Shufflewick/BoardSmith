import { skirmish } from './examples/skirmish.js';
import { defineSchema, events, perSeat, rulesFor, value, type GameRules, type StateOf } from './index.js';

const schema = defineSchema({ total: value<number>(), turn: value<number>(), left: value<number>(), rolls: value<readonly number[]>() });
export type Race = StateOf<typeof schema>;
const rules = rulesFor(schema, { events: events<{ type: 'rolled'; by: number }>() });

// Each turn adds a chosen number of dice, then ends the turn; whoever has rolled when the total passes 30 wins it all.
const roll = rules
  .move({ label: 'Roll', who: (state) => state.turn, when: ({ state }) => state.left > 0 || 'No rolls left.' })
  .choose('dice', () => [1, 2])
  .apply(({ draft, seat, picks, random, emit, log }) => {
    const rolled = Array.from({ length: picks.dice }, () => random.nextInt(6) + 1);
    draft.rolls = [...draft.rolls, ...rolled];
    draft.total += rolled.reduce((sum, die) => sum + die, 0);
    draft.left -= 1;
    emit({ type: 'rolled', by: seat });
    log(`Seat ${seat} rolled ${rolled.join(' and ')}.`);
  });
// Draws nothing, so it can be taken back.
const add = rules.move({ label: 'Add one', who: (state) => state.turn, when: ({ state }) => state.left > 0 || 'No rolls left.' }).apply(({ draft, seat, log }) => {
  draft.total += 1;
  draft.left -= 1;
  log(`Seat ${seat} added one.`);
});
const done = rules.move({ label: 'Done', who: (state) => state.turn, when: ({ state }) => state.left < 2 || 'Roll first.' }).apply(({ draft, seat, end }) => {
  if (draft.total >= 30) return end({ winners: [seat], scores: { 1: draft.total, 2: draft.rolls.length } });
  draft.turn = 3 - seat;
  draft.left = 2;
});
export const race = rules.game({
  name: 'Race',
  players: { min: 2, max: 2 },
  setup: () => ({ total: 0, turn: 1, left: 2, rolls: [] }),
  moves: { roll, add, done },
  bot: { fill: (view) => view, score: () => 0.5, levels: { medium: { iterations: 4, depth: 2 } } },
});

// Skirmish's bots may always cheer, its deployment is timed and its battle is work.
const { bot: _none, ...bare } = skirmish;
export const battled = {
  ...bare,
  bot: { fill: (view: never) => view, score: () => 0.5, candidates: (state: { ready: Record<number, boolean> }, seat: number) => [state.ready[seat] ? { move: 'cheer', picks: {} } : { move: 'ready', picks: {} }] } } as unknown as GameRules<unknown>;


const crowdSchema = defineSchema({ ready: perSeat(value<boolean>()) });
type Crowd = StateOf<typeof crowdSchema>;
const crowdRules = rulesFor(crowdSchema);
const unready = (state: { readonly ready: Readonly<Record<number, boolean>> }): number[] => [1, 2, 3].filter((seat) => !state.ready[seat]);
// Three seats, each of which readies once; both bots may cheer for ever, as the player may until ready.
export const crowd = crowdRules.game({
  name: 'Crowd',
  players: { min: 3, max: 3 },
  setup: ({ perSeat: each }) => ({ ready: each(() => false) }),
  moves: {
    ready: crowdRules.move({ label: 'Ready', who: unready }).apply(({ draft, seat }) => {
      draft.ready[seat] = true;
    }),
    cheer: crowdRules.move({ label: 'Cheer', who: (state) => (state.ready[1] ? [2, 3] : [1, 2, 3]) }).apply(() => {}),
  },
  bot: { fill: (view) => view as Crowd, score: () => 0.5, candidates: (state, seat) => [{ move: state.ready[seat] ? 'cheer' : 'ready', picks: {} }] },
});
