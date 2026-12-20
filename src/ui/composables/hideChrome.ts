import { computed, inject, onScopeDispose, shallowReactive, type ComputedRef, type InjectionKey } from 'vue';

interface HideChrome {
  register(hidden: () => boolean): () => void;
  hidden: ComputedRef<boolean>;
}

export const HIDE_CHROME_KEY: InjectionKey<HideChrome> = Symbol('boardsmith:hide-chrome');

export function createHideChrome(): HideChrome {
  const active = shallowReactive(new Set<() => boolean>());
  return {
    register(hidden) {
      // Wrapped, so one function registered twice is two entries, each released on its own.
      const entry = () => hidden();
      active.add(entry);
      return () => active.delete(entry);
    },
    hidden: computed(() => [...active].some((hidden) => hidden())),
  };
}

/**
 * Hide the shell's players panel and action bar while `hidden` returns true.
 * A phone keeps its menu button, so the menu, players and log stay one tap away.
 * Call it in a board's `setup`.
 */
export function useHideChrome(hidden: () => boolean): void {
  const chrome = inject(HIDE_CHROME_KEY, null);
  if (!chrome) {
    throw new Error(
      'useHideChrome() was called outside a board. Call it in the setup of the board ' +
        'GameShell, WorldShell or RealtimeShell renders (or one renderAsSeat mounts): the chrome it hides is theirs.',
    );
  }
  onScopeDispose(chrome.register(hidden));
}
