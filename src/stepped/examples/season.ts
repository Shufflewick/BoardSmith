import { defineSchema, worldRulesFor, value, wakes, type Json } from '../index.js';

// A season the steward opens: it closes once thirty days have passed, when the steward calls it, or when the steward gives up their seat.

export const SEASON_SEATS = 3;
export const STEWARD = 1;
export const DAY_MS = 86_400_000;
export const SEASON_MS = 30 * DAY_MS;

const schema = defineSchema({
  open: value<boolean>(),
  days: value<number>(),
  points: value<Record<number, number>>(),
});

// A wake's args come back from the host's store, which outlives the code that wrote them.
function noArgs(stored: Json): null {
  if (stored === null) return null;
  throw new Error(`The season's wakes take no args; this one gives ${JSON.stringify(stored)}.`);
}

const rules = worldRulesFor(schema, { wakes: wakes<{ noon: null; close: null }>() });
const everyone = () => Array.from({ length: SEASON_SEATS }, (_, i) => i + 1);

const open = rules
  .move({ label: 'Open the season', who: () => [STEWARD], when: ({ state }) => (state.open ? 'The season is already open.' : true) })
  .apply(({ draft, now, wake }) => {
    draft.open = true;
    wake('noon', { at: now + DAY_MS / 2, every: DAY_MS, move: 'noon', args: null });
    wake('close', { at: now + SEASON_MS, move: 'close', args: null });
  });

const score = rules
  .move({ label: 'Score', who: everyone, when: ({ state }) => (state.open ? true : 'The season has not opened yet.') })
  .apply(({ draft, seat }) => {
    draft.points[seat]! += 1;
  });

const call = rules
  .move({ label: 'Call the season', who: () => [STEWARD], when: ({ state }) => (state.open ? true : 'The season has not opened yet.') })
  .apply(({ log, end }) => {
    log('The steward calls the season.');
    end();
  });

export const season = rules.world({
  name: 'Season',
  seats: SEASON_SEATS,
  setup: () => ({ open: false, days: 0, points: Object.fromEntries(everyone().map((seat) => [seat, 0])) }),
  moves: { open, score, call },
  wakes: {
    noon: rules.wake({
      args: noArgs,
      apply: ({ draft, missed }) => {
        draft.days += 1 + missed;
      },
    }),
    close: rules.wake({
      args: noArgs,
      apply: ({ log, end }) => {
        log('Thirty days have passed: the season is over.');
        end();
      },
    }),
  },
  presence: {
    leave: ({ seat, log, end }) => {
      if (seat !== STEWARD) return;
      log('The steward gave up their seat, so the season is over.');
      end();
    },
  },
});
