export interface MutationBudget {
  trials: number;
  workers: number;
}

const EXAMPLE = '{ "trials": 2, "workers": 8 }';

const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 1;

export function mutationBlockProblems(block: unknown): string[] {
  if (block === undefined) return [];
  if (typeof block !== 'object' || block === null || Array.isArray(block)) {
    return [`"mutation" must be an object, e.g. ${EXAMPLE}. Got ${JSON.stringify(block)}.`];
  }
  const settings = block as Record<string, unknown>;
  const problems = Object.keys(settings)
    .filter((key) => key !== 'trials' && key !== 'workers')
    .map((key) => `Unknown key "${key}" in "mutation". It takes only "trials" and "workers".`);
  for (const key of ['trials', 'workers']) {
    if (!isCount(settings[key])) problems.push(`"mutation.${key}" must be a whole number of at least 1, e.g. ${EXAMPLE}. Got ${JSON.stringify(settings[key])}.`);
  }
  if (problems.length === 0 && (settings.workers as number) < (settings.trials as number)) {
    problems.push(
      `"mutation.workers" (${settings.workers}) must be at least "mutation.trials" (${settings.trials}), so every trial running at once has a test worker. Raise workers or lower trials.`,
    );
  }
  return problems;
}

export function mutationBudget(config: Record<string, unknown>): MutationBudget | undefined {
  const problems = mutationBlockProblems(config.mutation);
  if (problems.length > 0) throw new Error(`boardsmith.json has a problem in "mutation": ${problems.join(' ')}`);
  return config.mutation as MutationBudget | undefined;
}
