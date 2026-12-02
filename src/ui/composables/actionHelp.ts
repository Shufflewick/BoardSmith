import { definePlayerPreferences } from '../player-preferences.js';

const declarations = {
  actionHelp: { label: 'Show action help', default: true },
} as const;
let helpPreference: ReturnType<typeof definePlayerPreferences<typeof declarations>> | undefined;

export function actionHelpPreference() {
  helpPreference ??= definePlayerPreferences('boardsmith', declarations);
  return helpPreference;
}

export function hasActionHelp(
  availableActions: readonly string[],
  actionMetadata: Record<string, { help?: string }> | undefined,
  inProgressHelp: string | undefined,
): boolean {
  return !!inProgressHelp || availableActions.some((name) => !!actionMetadata?.[name]?.help);
}
