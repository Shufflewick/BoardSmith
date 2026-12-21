import { defineSchema, perSeat, rulesFor, value } from '../index.js';

// A frontier that takes referrals: a referred settler is given a plot beside the one who invited them, and each referral the platform grants earns the inviter stars, once per grant.

export const FRONTIER_SEATS = 4;
export const PLOTS_APART = 10;

const schema = defineSchema({
  plots: value<Record<number, number>>(),
  settled: value<number[]>(),
  rewards: perSeat(value<{ grants: string[]; stars: number }>(), { see: 'owner' }),
});

const rules = rulesFor(schema);
const everyone = () => Array.from({ length: FRONTIER_SEATS }, (_, i) => i + 1);

const settle = rules
  .move({ label: 'Settle', who: everyone, when: ({ state, seat }) => (state.settled.includes(seat) ? 'You have settled already.' : true) })
  .apply(({ draft, seat, log }) => {
    draft.plots[seat] ??= seat * PLOTS_APART;
    draft.settled = [...draft.settled, seat];
    log(`Seat ${seat} settles plot ${draft.plots[seat]}.`);
  });

export const frontier = rules.world({
  name: 'Frontier',
  seats: FRONTIER_SEATS,
  setup: () => ({ plots: {}, settled: [], rewards: {} }),
  moves: { settle },
  referral: {
    founding: 'settle',
    onJoin: ({ draft, seat, inviterSeat }) => {
      draft.plots[seat] = (draft.plots[inviterSeat] ?? inviterSeat * PLOTS_APART) + 1;
    },
    onGrant: ({ draft, seat, grant, log }) => {
      const box = draft.rewards[seat] ?? { grants: [], stars: 0 };
      if (box.grants.includes(grant.id)) return;
      draft.rewards[seat] = { grants: [...box.grants, grant.id], stars: box.stars + (grant.ordinal % 5 === 0 ? 5 : 1) };
      log(`Your referral number ${grant.ordinal} earned you stars.`, { to: [seat] });
    },
  },
});
