import { choiceValueKey } from '../action/choice-matching.js';
import type { OrderedListBounds } from '../../types/protocol.js';
import type { SeededRandom } from '../../utils/random.js';

interface OrderedChoice {
  value: unknown;
  maxOccurrences?: number;
}

function availableChoices(choices: readonly OrderedChoice[]) {
  const seenCaps = new Set<string>();
  return choices.filter(choice => {
    if (choice.maxOccurrences === undefined) return true;
    const key = choiceValueKey(choice.value);
    if (seenCaps.has(key)) return false;
    seenCaps.add(key);
    return choice.maxOccurrences > 0;
  })
    .map(choice => ({ value: choice.value, remaining: choice.maxOccurrences ?? Infinity }));
}

function totalCapacity(choices: ReadonlyArray<{ remaining: number }>): number {
  return choices.reduce((sum, choice) => sum + choice.remaining, 0);
}

type OfferedChoice = OrderedChoice & { disabled?: string };

export function cappedListCannotBeFilled(
  bounds: OrderedListBounds | undefined,
  choices: readonly OfferedChoice[] | undefined,
): boolean {
  if (!bounds || !choices?.some(choice => choice.maxOccurrences !== undefined)) return false;
  const capacity = totalCapacity(availableChoices(choices.filter(choice => choice.disabled === undefined)));
  return Math.min(bounds.max ?? Infinity, capacity) < bounds.min;
}

export function drawOrderedList(
  bounds: OrderedListBounds,
  choices: readonly OrderedChoice[],
  random?: SeededRandom,
): unknown[] | undefined {
  const available = availableChoices(choices);
  const capacity = totalCapacity(available);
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
