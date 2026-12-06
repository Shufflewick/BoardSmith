import { computed, ref } from 'vue';
import { handedness, type Handedness } from '../../client/handedness.js';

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
  const hand = ref<Handedness>(handedness.get());
  handedness.onChange((value) => (hand.value = value));
  const value = computed<Handedness>({ get: () => hand.value, set: handedness.set });
  return { declarations, use: () => value };
}
let preference: ReturnType<typeof listed> | undefined;

/** The controls menu's view of `handedness`, BoardSmith's one setting every game shares. */
export function handednessPreference() {
  preference ??= listed();
  return preference;
}
