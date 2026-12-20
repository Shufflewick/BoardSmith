import { computed, provide, ref, type InjectionKey, type Ref } from 'vue';
import { definePlayerPreferences } from '../player-preferences.js';

// A count, because a remount mounts the new automatic UI before the old one unmounts.
export const AUTO_UI_ON_SCREEN: InjectionKey<Ref<number>> = Symbol('boardsmith:auto-ui-on-screen');

const KEY = 'actionPanel';

// One choice for every game, so a player who wants the panel open asks once.
const declarations = {
  [KEY]: { label: 'Action panel', options: [{ value: 'open', label: 'Open' }, { value: 'closed', label: 'Closed' }], default: 'closed' },
} as const;

/**
 * The Action Panel is ON or OFF. The player's choice is saved for every game; the panel also shows,
 * without touching that choice, while `forcedBy` holds or the automatic UI is on screen.
 */
export function useActionPanel(forcedBy: () => boolean) {
  const autoUiOnScreen = ref(0);
  provide(AUTO_UI_ON_SCREEN, autoUiOnScreen);

  const preferences = definePlayerPreferences('boardsmith', declarations);
  const choice = preferences.use(KEY);
  const forced = computed(() => autoUiOnScreen.value > 0 || forcedBy());
  const shown = computed(() => choice.value === 'open' || forced.value);

  return {
    shown,
    forced,
    customBoard: computed(() => autoUiOnScreen.value === 0),
    // Held open, the panel would not change, so a press saves nothing the player could see.
    toggle: () => { if (!forced.value) choice.value = shown.value ? 'closed' : 'open'; },
    close: () => { choice.value = 'closed'; },
    seed: (value: unknown) => preferences.seed(KEY, value),
  };
}
