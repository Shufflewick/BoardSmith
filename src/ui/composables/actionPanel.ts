import { computed } from 'vue';
import { definePlayerPreferences } from '../player-preferences.js';

const KEY = 'actionPanel';

// One choice for every game, so a player who wants the panel open asks once.
const declarations = {
  [KEY]: { label: 'Action panel', options: [{ value: 'open', label: 'Open' }, { value: 'closed', label: 'Closed' }], default: 'closed' },
} as const;

/** Whether the host would have the Action Panel start open or closed for a player who has never chosen. */
export type ActionPanelSeed = 'open' | 'closed';

export function useActionPanel() {
  const preferences = definePlayerPreferences('boardsmith', declarations);
  const choice = preferences.use(KEY);
  const shown = computed(() => choice.value === 'open');
  return {
    shown,
    toggle: () => { choice.value = shown.value ? 'closed' : 'open'; },
    close: () => { choice.value = 'closed'; },
    // The host's account setting, used while the player has never chosen.
    seed: (value: ActionPanelSeed) => preferences.seed(KEY, value),
  };
}
