// One rule set for engine and Action Panel, so the panel never gives a different reason than the engine (#229).

/**
 * A `pattern` and the sentence a player is shown when their text does not
 * match it (#394). One value, so a pattern cannot be declared without saying
 * what it wants: "does not match required pattern" told a player nothing they
 * could act on.
 */
export interface TextPattern {
  regex: RegExp;
  message: string;
}

// Keep the flags: without them \p{L} is no letter class and i is not caseless, so a client refuses valid text.
function wirePattern(pattern: { source: string; flags: string; message: string }): TextPattern {
  return { regex: new RegExp(pattern.source, pattern.flags), message: pattern.message };
}

interface TextRules {
  minLength?: number;
  maxLength?: number;
  maxBytes?: number;
  multiline?: boolean;
  pattern?: TextPattern;
}

// Lone surrogates break UTF-8 re-encoding, and controls cost six bytes each in a partition's JSON.
const UNSTORABLE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const LINE_BREAK_OR_TAB = /[\n\t]/;

export function textStoredBytes(value: string): number {
  return new TextEncoder().encode(JSON.stringify(value)).length - 2;
}

export function textRuleErrors(name: string, value: unknown, rules: TextRules): string[] {
  if (typeof value !== 'string') return [`${name} must be a string`];
  if (hasUnstorableCharacters(value, rules.multiline === true)) {
    return [
      `${name} contains characters that can't be stored, such as invisible control characters. ` +
        'Remove them and try again.',
    ];
  }
  return [
    lengthError(name, value, rules),
    bytesError(name, value, rules.maxBytes),
    rules.pattern && !rules.pattern.regex.test(value) ? rules.pattern.message : undefined,
  ].filter((error): error is string => error !== undefined);
}

export function textPickRefusal(
  pick: Omit<TextRules, 'pattern'> & { name: string; pattern?: { source: string; flags: string; message: string } },
  value: unknown,
): string | null {
  return textRuleErrors(pick.name, value, {
    minLength: pick.minLength,
    maxLength: pick.maxLength,
    maxBytes: pick.maxBytes,
    multiline: pick.multiline,
    pattern: pick.pattern && wirePattern(pick.pattern),
  })[0] ?? null;
}

function hasUnstorableCharacters(value: string, multiline: boolean): boolean {
  return UNSTORABLE.test(value) || (!multiline && LINE_BREAK_OR_TAB.test(value));
}

function lengthError(name: string, value: string, rules: TextRules): string | undefined {
  if (rules.minLength !== undefined && value.length < rules.minLength) {
    return `${name} must be at least ${rules.minLength} characters`;
  }
  if (rules.maxLength !== undefined && value.length > rules.maxLength) {
    return `${name} must be at most ${rules.maxLength} characters`;
  }
  return undefined;
}

function bytesError(name: string, value: string, maxBytes: number | undefined): string | undefined {
  if (maxBytes === undefined) return undefined;
  const bytes = textStoredBytes(value);
  if (bytes <= maxBytes) return undefined;
  return (
    `${name} is too long to store: it takes ${bytes} bytes and the limit is ${maxBytes}. ` +
    'Some characters, such as emoji and accented letters, take more room than others. ' +
    'Shorten it and try again.'
  );
}
