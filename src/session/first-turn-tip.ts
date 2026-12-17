// Single source of truth for validating and reconciling optional Turn 1 onboarding copy (#2024).

/** Why a `firstTurnTip` value is unusable, or `undefined` when it is absent or a non-empty single-line string. */
export function firstTurnTipProblem(value: unknown, source = 'boardsmith.json'): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim().length === 0) {
    return `${source} "firstTurnTip" must be a non-empty single-sentence string, got ${JSON.stringify(value)}.`;
  }
  if (/[\r\n]/.test(value)) {
    return `${source} "firstTurnTip" must be a single sentence on one line (no line breaks).`;
  }
  return undefined;
}

function trimmedString(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() : undefined;
}

function mismatchMessage(fromConfig: string, fromDefinition: string): string {
  return (
    'firstTurnTip is declared in both boardsmith.json and gameDefinition with different text.\n' +
    `  boardsmith.json: ${JSON.stringify(fromConfig)}\n` +
    `  gameDefinition: ${JSON.stringify(fromDefinition)}\n` +
    'Declare firstTurnTip in one place, or make both copies identical.'
  );
}

/**
 * Reconcile an optional `firstTurnTip` declared in `boardsmith.json` and/or `gameDefinition`.
 * Accepts either place or identical copies in both; refuses invalid shapes or conflicting values.
 */
export function resolveFirstTurnTip(
  configTip: unknown,
  definitionTip: unknown,
): { tip?: string; problem?: string } {
  const problem = firstTurnTipProblem(configTip, 'boardsmith.json')
    ?? firstTurnTipProblem(definitionTip, 'gameDefinition');
  if (problem !== undefined) return { problem };

  const fromConfig = trimmedString(configTip);
  const fromDefinition = trimmedString(definitionTip);
  if (fromConfig !== undefined && fromDefinition !== undefined && fromConfig !== fromDefinition) {
    return { problem: mismatchMessage(fromConfig, fromDefinition) };
  }
  const tip = fromConfig ?? fromDefinition;
  return tip === undefined ? {} : { tip };
}
