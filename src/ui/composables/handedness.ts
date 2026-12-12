import { computed, inject, readonly, ref, type InjectionKey, type Ref } from 'vue';
import { handedness, type Handedness } from '../../client/handedness.js';

let shared: Ref<Handedness> | undefined;
function sharedHand(): Ref<Handedness> {
  if (shared) return shared;
  const hand = ref<Handedness>(handedness.get());
  handedness.onChange((value) => (hand.value = value));
  shared = hand;
  return hand;
}

export const HANDED_CONTROLS_KEY: InjectionKey<Ref<boolean>> = Symbol('boardsmith:handed-controls');

/**
 * The player's handedness, `'right'` or `'left'`, for placing touch controls. Under RealtimeShell, calling it in a
 * touch control's `setup` also makes the controls menu offer the player the choice, and it stays offered while the
 * touch controls are away, such as while paused.
 */
export function useHandedness(): Readonly<Ref<Handedness>> {
  const handed = inject(HANDED_CONTROLS_KEY, null);
  if (handed) handed.value = true;
  return readonly(sharedHand());
}

const declarations = {
  handedness: {
    label: 'Handedness',
    description: 'Swaps the sides of the touch controls.',
    options: [
      { value: 'right', label: 'Right-handed' },
      { value: 'left', label: 'Left-handed' },
    ],
    default: 'right',
  },
} as const;

function listed() {
  const value = computed<Handedness>({ get: () => sharedHand().value, set: handedness.set });
  return { declarations, use: () => value };
}
let preference: ReturnType<typeof listed> | undefined;

export function handednessPreference() {
  preference ??= listed();
  return preference;
}
