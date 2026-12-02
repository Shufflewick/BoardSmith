// shown is read after the completing frame renders; a hold that turns on only after an await has already let the ending through.
import { computed, inject, onScopeDispose, ref, shallowReactive, watch, type ComputedRef, type InjectionKey } from 'vue';

interface GameOverHolds {
  hold(shown: () => boolean): () => void;
}

interface GameOverReveal {
  holds: GameOverHolds;
  revealed: ComputedRef<boolean>;
  held: ComputedRef<boolean>;
  showResult(): void;
}

export const GAME_OVER_HOLDS_KEY: InjectionKey<GameOverHolds> = Symbol('boardsmith:game-over-holds');

export function createGameOverReveal(complete: () => boolean): GameOverReveal {
  const active = shallowReactive(new Set<() => boolean>());
  const holds: GameOverHolds = {
    hold(shown) {
      const entry = () => shown();
      active.add(entry);
      return () => active.delete(entry);
    },
  };
  const shownByPlayer = ref(false);
  const shownOnce = ref(false);
  watch(complete, (done) => {
    if (!done) shownByPlayer.value = shownOnce.value = false;
  });
  const revealed = computed(() => {
    if (!complete()) return false;
    if (shownByPlayer.value) return true;
    for (const shown of active) if (!shown()) return false;
    return true;
  });
  // After render, like the announcement, so a hold that starts on the completing frame is in place first.
  watch(revealed, (now) => {
    if (now) shownOnce.value = true;
  }, { flush: 'post' });
  const held = computed(() => complete() && !revealed.value && !shownOnce.value);
  return {
    holds,
    revealed,
    held,
    showResult: () => {
      if (complete()) shownByPlayer.value = true;
    },
  };
}

/**
 * Hold the table's ending (the shell's game-over card and its "Game over"
 * announcement) until `shown()` returns true. Call it in a board's `setup`;
 * the hold is released when the board unmounts. `shown` is read after the
 * completing frame renders, so a hold that turns on only after an await has
 * already let the ending through.
 */
export function holdGameOverUntil(shown: () => boolean): void {
  const holds = inject(GAME_OVER_HOLDS_KEY, null);
  if (!holds) {
    throw new Error(
      'holdGameOverUntil() was called outside a table board. Call it in the setup of the board ' +
        'GameShell renders (or one renderAsSeat mounts): only a table has a game over to hold back.',
    );
  }
  onScopeDispose(holds.hold(shown));
}
