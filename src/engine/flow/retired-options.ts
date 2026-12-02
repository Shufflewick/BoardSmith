// The surface hash names every key here, so retiring one stops older worlds routing to this engine (#1843).
const TIME_LIMIT_MS_REMEDY =
  'The step would never time out. Remove timeLimitMs and set timed: true on the step. The table chooses ' +
  'the time per turn, starting from the optional "defaultTimePerTurn" in boardsmith.json (5m when unset), and a ' +
  'timed step needs "idleAction" declared there too.';

export const RETIRED_OPTIONS = {
  actionStep: {
    timeLimitMs: TIME_LIMIT_MS_REMEDY,
    minMoves:
      'Remove minMoves. To keep the step open until enough moves are taken, return false from repeatUntil until then.',
  },
  simultaneousActionStep: {
    timeLimitMs: TIME_LIMIT_MS_REMEDY,
  },
} satisfies Record<string, Readonly<Record<string, string>>>;

export function refuseRetiredOptions(builder: keyof typeof RETIRED_OPTIONS, config: { name?: string }): void {
  const retired: Readonly<Record<string, string>> = RETIRED_OPTIONS[builder];
  const key = Object.keys(retired).find((option) => Object.hasOwn(config, option));
  if (key === undefined) return;
  const label = config.name ? `${builder} "${config.name}"` : builder;
  throw new Error(`${label} sets ${key}, which BoardSmith no longer reads. ${retired[key]}`);
}
