import { choiceValueKey } from '../action/choice-matching.js';
import type { OrderedListBounds } from '../../types/protocol.js';
import type { SeededRandom } from '../../utils/random.js';

interface OrderedChoice {
  value: unknown;
  maxOccurrences?: number;
}

export function drawOrderedList(
  bounds: OrderedListBounds,
  choices: readonly OrderedChoice[],
  random?: SeededRandom,
): unknown[] | undefined {
  const seenCaps = new Set<string>();
  const available = choices.filter(choice => {
    if (choice.maxOccurrences === undefined) return true;
    const key = choiceValueKey(choice.value);
    if (seenCaps.has(key)) return false;
    seenCaps.add(key);
    return choice.maxOccurrences > 0;
  })
    .map(choice => ({ value: choice.value, remaining: choice.maxOccurrences ?? Infinity }));
  const capacity = available.reduce((sum, choice) => sum + choice.remaining, 0);
  const requestedMax = bounds.max === undefined || bounds.max === Infinity
    ? Math.max(bounds.min, choices.length)
    : bounds.max;
  const max = Math.min(requestedMax, capacity);
  if (max < bounds.min) return undefined;
  if (available.length === 0) return [];

  const count = random ? bounds.min + random.nextInt(max - bounds.min + 1) : bounds.min;
  const entries: unknown[] = [];
  while (entries.length < count) {
    const index = random ? random.nextInt(available.length) : 0;
    const choice = available[index]!;
    entries.push(choice.value);
    if (--choice.remaining === 0) available.splice(index, 1);
  }
  return entries;
}
