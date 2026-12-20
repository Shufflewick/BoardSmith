import { computed } from 'vue';
import { definePlayerPreferences } from '../player-preferences.js';

const KEY = 'actionPanel';

// One choice for every game, so a player who wants the panel open asks once.
const declarations = {
  [KEY]: { label: 'Action panel', options: [{ value: 'open', label: 'Open' }, { value: 'closed', label: 'Closed' }], default: 'closed' },
} as const;

export function useActionPanel() {
  const choice = definePlayerPreferences('boardsmith', declarations).use(KEY);
  const shown = computed(() => choice.value === 'open');
  return {
    shown,
    toggle: () => { choice.value = shown.value ? 'closed' : 'open'; },
    close: () => { choice.value = 'closed'; },
  };
}
