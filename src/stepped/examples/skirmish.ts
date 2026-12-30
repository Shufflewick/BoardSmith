import { defineSchema, perSeat, rulesFor, value, type DeepReadonly, type StateOf } from '../index.js';

// An auto-battler's round in miniature: a timed deployment, its idle move, and a battle the platform fights.

export const schema = defineSchema({
  round: value<number>(),
  troops: perSeat(value<number>()),
  ready: perSeat(value<boolean>()),
  // The forces both seats locked, while the platform fights their battle.
  battle: value<{ readonly round: number; readonly troops: readonly number[] } | null>(),
  // How long the last battle takes to watch, added to the next round's deployment.
  replaySeconds: value<number>(),
  wins: perSeat(value<number>()),
});
type Skirmish = StateOf<typeof schema>;

export const DEPLOY_SECONDS = 30;
const ROUNDS = 3;
const SEATS = [1, 2];

const rules = rulesFor(schema);
const deploying = (state: DeepReadonly<Skirmish>): number[] => (state.battle === null ? SEATS.filter((seat) => !state.ready[seat]) : []);

const deploy = rules
  .move({ label: 'Deploy', who: deploying })
  .number('troops', () => ({ min: 1, max: 5 }))
  .apply(({ draft, seat, picks }) => {
    draft.troops[seat]! += picks.troops;
  });

const ready = rules.move({ label: 'Ready', who: deploying }).apply(({ draft, seat }) => {
  draft.ready[seat] = true;
});

// Any seat may cheer at any time the game is not waiting on something else.
const cheer = rules.move({ label: 'Cheer', who: () => SEATS }).apply(({ seat, log }) => {
  log(`Seat ${seat} cheers.`);
});

// Each unit fights one tick, in which the side with more troops loses one fewer.
const battle = rules.work({
  label: 'the battle',
  input: (state) => state.battle,
  advance: (input, progress: { readonly left: readonly number[]; readonly ticks: number } | undefined) => {
    const { left, ticks } = progress ?? { left: input.troops, ticks: 0 };
    if (left.some((troops) => troops <= 0)) return { result: { winner: left[0]! > left[1]! ? 1 : left[1]! > left[0]! ? 2 : 0, ticks } };
    return { progress: { left: left.map((troops, index) => troops - (troops >= left[1 - index]! ? 1 : 2)), ticks: ticks + 1 } };
  },
  apply: ({ draft, result, log, end }) => {
    if (result.winner !== 0) draft.wins[result.winner]! += 1;
    log(result.winner === 0 ? `Round ${draft.round}: a draw.` : `Round ${draft.round}: seat ${result.winner} won.`);
    draft.battle = null;
    draft.replaySeconds = result.ticks;
    if (draft.round === ROUNDS) {
      const most = Math.max(...SEATS.map((seat) => draft.wins[seat]!));
      const winners = SEATS.filter((seat) => draft.wins[seat] === most);
      end(winners.length === 1 ? { winners, scores: draft.wins } : { draw: true, scores: draft.wins });
      return;
    }
    draft.round += 1;
    for (const seat of SEATS) {
      draft.ready[seat] = false;
      draft.troops[seat] = 0;
    }
  },
});

export const skirmish = rules.game({
  name: 'Skirmish',
  players: { min: 2, max: 2 },
  setup: ({ perSeat: eachSeat }) => ({ round: 1, troops: eachSeat(() => 0), ready: eachSeat(() => false), battle: null, replaySeconds: 0, wins: eachSeat(() => 0) }),
  after: (draft) => {
    if (SEATS.every((seat) => draft.ready[seat])) draft.battle = { round: draft.round, troops: SEATS.map((seat) => draft.troops[seat]!) };
  },
  timer: (state) => (deploying(state).length === 0 ? null : { window: state.round, seconds: DEPLOY_SECONDS + state.replaySeconds, idle: 'ready' }),
  moves: { deploy, ready, cheer },
  work: { battle },
});
