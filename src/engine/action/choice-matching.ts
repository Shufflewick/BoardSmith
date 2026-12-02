// The engine and the browser's action controller share this matcher; two copies came to disagree (#219).

interface MatchableChoice {
  value: unknown;
  label?: string;
  disabled?: string | false;
}

export function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (typeof a === 'object' && a !== null && b !== null) {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return false;
}

export function choiceValueKey(value: unknown): string {
  if (typeof value === 'object' && value !== null) return `object:${JSON.stringify(value)}`;
  return `${typeof value}:${String(value)}`;
}

// Returns the choice so callers enforce `disabled`: a shorthand must never bypass a disabled or gated choice.
export function trySmartResolveChoice<C extends MatchableChoice>(
  value: unknown,
  choices: readonly C[],
): C | undefined {
  return byNumericKey(value, choices)
    ?? byStringId(value, choices)
    ?? byDisplayText(value, choices)
    ?? byIdentifyingSubset(value, choices);
}

function byNumericKey<C extends MatchableChoice>(
  value: unknown,
  choices: readonly C[],
): C | undefined {
  if (typeof value !== 'number') return undefined;
  return choices.find((choice) => {
    const actual = choice.value;
    if (!actual || typeof actual !== 'object') return false;
    return ('id' in actual && (actual as { id: unknown }).id === value)
      || ('value' in actual && (actual as { value: unknown }).value === value);
  });
}

function byStringId<C extends MatchableChoice>(
  value: unknown,
  choices: readonly C[],
): C | undefined {
  if (typeof value !== 'string') return undefined;
  return choices.find((choice) => {
    const actual = choice.value;
    return !!actual && typeof actual === 'object' && 'id' in actual
      && (actual as { id: unknown }).id === value;
  });
}

// Exact match on any choice first, so 'go' names the choice labelled 'go', not an earlier 'Go'.
function byDisplayText<C extends MatchableChoice>(
  value: unknown,
  choices: readonly C[],
): C | undefined {
  if (typeof value !== 'string') return undefined;
  const lowerValue = value.toLowerCase();
  return choices.find((choice) => displayTexts(choice).some((text) => text === value))
    ?? choices.find((choice) => displayTexts(choice).some((text) => text.toLowerCase() === lowerValue));
}

function displayTexts(choice: MatchableChoice): string[] {
  const texts: string[] = choice.label !== undefined ? [choice.label] : [];
  const actual = choice.value;
  if (typeof actual === 'string') return [...texts, actual];
  if (!actual || typeof actual !== 'object') return texts;
  const obj = actual as Record<string, unknown>;
  for (const prop of DISPLAY_PROPS) {
    if (typeof obj[prop] === 'string') texts.push(obj[prop]);
  }
  return texts;
}

const DISPLAY_PROPS = ['value', 'display', 'name', 'label'] as const;

// Must match exactly one choice, so ambiguous input is refused rather than silently picking the wrong one.
function byIdentifyingSubset<C extends MatchableChoice>(
  value: unknown,
  choices: readonly C[],
): C | undefined {
  if (!isPlainObject(value)) return undefined;
  const matches = choices.filter((c) => isObjectSubset(value, c.value));
  return matches.length === 1 ? matches[0] : undefined;
}

export function findMatchingChoice<C extends MatchableChoice>(
  value: unknown,
  choices: readonly C[],
): C | undefined {
  const match = choices.find(choice => valuesEqual(choice.value, value)) ?? trySmartResolveChoice(value, choices);
  if (!match?.disabled) return match;
  return choices.find(choice => !choice.disabled && valuesEqual(choice.value, match.value)) ?? match;
}

export function oneElementListRefusal(name: string, value: unknown): string | undefined {
  if (!Array.isArray(value)) return undefined;
  return `Selection "${name}" expects a single element, got an array of ${value.length}. `
    + 'Submit one element or element ID; use chooseElements for multi-element selections.';
}

export function oneChoiceListRefusal(
  name: string,
  value: unknown,
  choices: readonly MatchableChoice[],
): string | undefined {
  if (!Array.isArray(value) || findMatchingChoice(value, choices) !== undefined) return undefined;
  if (choices.some((c) => Array.isArray(c.value))
    && !value.every((item) => findMatchingChoice(item, choices) !== undefined)) return undefined;
  return `Selection "${name}" takes one choice, got a list of ${value.length}. Submit one of its choices.`;
}

export function labelOfValue(value: unknown): string {
  if (value === null || value === undefined) return String(value);
  if (typeof value !== 'object') return String(value);
  const obj = value as Record<string, unknown>;
  if (typeof obj.name === 'string') return obj.name;
  if (typeof obj.label === 'string') return obj.label;
  try { return JSON.stringify(value); } catch { return '[Complex Object]'; }
}

export function isSerializedElement(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const obj = value as Record<string, unknown>;
  return typeof obj.id === 'number' && typeof obj.className === 'string';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object'
    && value !== null
    && !Array.isArray(value)
    && !isSerializedElement(value)
  );
}

function isObjectSubset(subset: unknown, full: unknown): boolean {
  if (!isPlainObject(subset) || !isPlainObject(full)) return false;
  const keys = Object.keys(subset);
  return keys.length > 0 && keys.every((key) => Object.hasOwn(full, key) && valuesEqual(subset[key], full[key]));
}
