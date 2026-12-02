import { computed, inject, onScopeDispose, shallowReactive, type ComputedRef, type InjectionKey } from 'vue';

interface ActionHolds {
  register(holds: () => Readonly<Record<string, string>> | null): () => void;
  held: ComputedRef<Record<string, string>>;
}

export const ACTION_HOLDS_KEY: InjectionKey<ActionHolds> = Symbol('boardsmith:action-holds');

export function createActionHolds(): ActionHolds {
  const active = shallowReactive(new Set<() => Readonly<Record<string, string>> | null>());
  return {
    register(holds) {
      // Wrapped, so one function registered twice is two entries, each released on its own.
      const entry = () => holds();
      active.add(entry);
      return () => active.delete(entry);
    },
    // The previous record when nothing changed, so a hold that reads fast-changing state does not wake every reader.
    held: computed((previous) => {
      const next: Record<string, string> = Object.assign({}, ...[...active].map((holds) => holds()));
      const same =
        previous !== undefined &&
        Object.keys(previous).length === Object.keys(next).length &&
        Object.entries(next).every(([name, reason]) => previous[name] === reason);
      return same ? previous : next;
    }),
  };
}

export function withHolds(
  rules: ComputedRef<Record<string, string> | undefined>,
  holds: ActionHolds,
): ComputedRef<Record<string, string> | undefined> {
  return computed(() => (Object.keys(holds.held.value).length ? { ...holds.held.value, ...rules.value } : rules.value));
}

/**
 * Grey out actions on this client, by name, with the reason the player sees.
 * Call it in a board's `setup`; see the file comment.
 */
export function useActionHolds(holds: () => Readonly<Record<string, string>> | null): void {
  const actionHolds = inject(ACTION_HOLDS_KEY, null);
  if (!actionHolds) {
    throw new Error(
      'useActionHolds() was called outside a board. Call it in the setup of the board ' +
        'GameShell or WorldShell renders, one renderAsSeat mounts, or one below a test harness that calls ' +
        'provideTableActionWiring(wiring, boardEl): the Action Panel it greys out is theirs.',
    );
  }
  onScopeDispose(actionHolds.register(holds));
}
