import { computed, provide, ref, watch, type InjectionKey, type Ref } from 'vue';
import { definePlayerPreferences, type PlayerPreferences } from '../player-preferences.js';

// A count, because a remount mounts the new automatic UI before the old one unmounts.
export const AUTO_UI_ON_SCREEN: InjectionKey<Ref<number>> = Symbol('boardsmith:auto-ui-on-screen');

const KEY = 'boardsmith.actionPanel';

const declarations = {
  [KEY]: {
    label: 'Action panel',
    description: 'How it starts in this game',
    options: [{ value: 'open', label: 'Open' }, { value: 'closed', label: 'Closed' }],
    default: 'closed',
  },
} as const;

export function useActionBarStart(startsCollapsed: boolean, gamePreferences: PlayerPreferences | undefined) {
  if (startsCollapsed && !gamePreferences && import.meta.env.DEV) {
    throw new Error(
      'actionBarStartsCollapsed lets each player choose how the action panel starts, saved for this game, '
      + "so the shell needs the game's preferences: pass :preferences=\"definePlayerPreferences('your-game', {})\".",
    );
  }
  const autoUiOnScreen = ref(0);
  provide(AUTO_UI_ON_SCREEN, autoUiOnScreen);

  const choice = startsCollapsed && gamePreferences ? definePlayerPreferences(gamePreferences.game, declarations) : null;
  const pick = choice?.use(KEY);
  const offered = computed(() => (choice && autoUiOnScreen.value === 0 ? choice : null));
  const startsClosed = () => !!offered.value && pick?.value === 'closed';

  const actionBarMinimized = ref(startsClosed());
  watch([offered, () => pick?.value], () => { actionBarMinimized.value = startsClosed(); });

  return {
    actionBarMinimized,
    panelPreference: offered,
    seed: (value: unknown) => choice?.seed(KEY, value),
  };
}
