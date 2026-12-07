import { sha256 } from '../../utils/sha256.js';
import type { JsonValue } from './types.js';

/** Why an external result was refused: it names work no longer pending, or the game says it is wrong. */
export type ExternalRefusal = { ok: false; refusal: 'stale' | 'invalid'; reason: string };

/** A report the step accepts: the result `apply` receives, and the digest of its canonical JSON. */
export interface ExternalAccepted {
  ok: true;
  digest: string;
  result: JsonValue;
}

export const STALE_EXTERNAL_RESULT: ExternalRefusal = {
  ok: false,
  refusal: 'stale',
  reason:
    'That result is for work the game is no longer waiting on: it was applied already, or the game has moved on ' +
    'since. Read the pending work from the game status and report for that.',
};

/** The one JSON text of `value`, keys sorted; throws, naming `what`, on anything JSON would not carry unchanged. */
export function canonicalJson(value: unknown, what: string): string {
  return JSON.stringify(canonical(value, what, '$'));
}

function canonical(value: unknown, what: string, path: string): JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map((entry, i) => canonical(entry, what, `${path}[${i}]`));
  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return canonicalObject(value as Record<string, unknown>, what, path);
  }
  throw new Error(
    `${what} holds ${describe(value)} at ${path}, which JSON does not carry unchanged. ` +
      'Use only plain objects, arrays, strings, finite numbers, booleans and null.',
  );
}

function canonicalObject(value: Record<string, unknown>, what: string, path: string): JsonValue {
  const sorted: Record<string, JsonValue> = {};
  for (const key of Object.keys(value).sort()) {
    if (value[key] !== undefined) sorted[key] = canonical(value[key], what, `${path}.${key}`);
  }
  return sorted;
}

function describe(value: unknown): string {
  if (typeof value === 'number') return `the number ${value}`;
  if (typeof value === 'object') return `a ${value?.constructor?.name ?? 'prototype-less object'}`;
  return `a ${typeof value}`;
}

export function digestOf(json: string): string {
  return Array.from(sha256(new TextEncoder().encode(json)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
