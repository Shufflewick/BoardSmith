// A callback cannot cross the wire, so labels are evaluated per value at offer time and ranges must be enumerable (#258).

import { numberRuleErrors } from './number-rules.js';

// Labels ride every offer to every seat; above the panel's 24 because only the value in the field is ever shown.
export const MAX_LABELLED_NUMBER_VALUES = 200;

interface NumberRange {
  min?: number;
  max?: number;
  integer?: boolean;
}

export function numberRangeValues(range: NumberRange, limit: number): number[] | { tooMany: number } | null {
  const { min, max, integer } = range;
  if (min === undefined || max === undefined || integer !== true) return null;
  const first = Math.ceil(min);
  const count = Math.max(0, Math.floor(max) - first + 1);
  if (count > limit) return { tooMany: count };
  return Array.from({ length: count }, (_, i) => first + i);
}

export function assertLabellableRange(name: string, range: NumberRange): void {
  const values = numberRangeValues(range, MAX_LABELLED_NUMBER_VALUES);
  if (values === null) {
    const missing: string[] = [];
    if (range.min === undefined) missing.push('min');
    if (range.max === undefined) missing.push('max');
    if (range.integer !== true) missing.push('integer: true');
    throw new Error(
      `enterNumber('${name}') declares display(), but its range is not enumerable: ` +
        `it is missing ${missing.join(', ')}. A number's label is computed once for every ` +
        `value the field can hold and sent with the pick, because a callback cannot reach ` +
        `the player's browser. Give the pick ${missing.join(', ')}, or drop display() and ` +
        `say the meaning in the prompt.`,
    );
  }
  if ('tooMany' in values) {
    throw new Error(
      `enterNumber('${name}') declares display() over ${values.tooMany} values ` +
        `(${range.min} to ${range.max}), and at most ${MAX_LABELLED_NUMBER_VALUES} may be ` +
        `labelled: every label is sent with the pick, to every seat. Narrow the range, or ` +
        `drop display() and ask for the band with chooseFrom() instead.`,
    );
  }
}

export function assertUsableInitial(name: string, initial: number, range: NumberRange): void {
  const errors = numberRuleErrors(name, initial, range);
  if (errors.length === 0) return;
  throw new Error(
    `enterNumber('${name}') opens on ${initial}, which its own rules refuse: ` +
      `${errors.join('; ')}. A field cannot start on a value it will not accept.`,
  );
}

export function numberValueLabels(
  name: string,
  range: NumberRange,
  display: (value: number) => string,
): Record<string, string> {
  const values = numberRangeValues(range, MAX_LABELLED_NUMBER_VALUES);
  if (!Array.isArray(values)) {
    throw new Error(
      `enterNumber('${name}') has a display() over a range it cannot label. This is a BoardSmith ` +
        `bug: the range is checked when the action is declared.`,
    );
  }
  const labels: Record<string, string> = {};
  for (const value of values) {
    try {
      labels[String(value)] = display(value);
    } catch (error) {
      throw new Error(
        `The display() of number selection '${name}' threw on the value ${value}. Fix the ` +
          `display callback -- a value it cannot label would otherwise reach the player as a ` +
          `blank field.\nOriginal error: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return labels;
}
