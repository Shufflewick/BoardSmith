import type { RunOutcome } from '../engine/index.js';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readFinite(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value === 0 ? 0 : value;
}

function readSummary(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readSeatScore(key: string, value: unknown): [number, number] | undefined {
  const seat = Number(key);
  if (!Number.isInteger(seat) || seat < 1 || String(seat) !== key) return undefined;
  const score = readFinite(value);
  return score === undefined ? undefined : [seat, score];
}

function readSeatScores(raw: unknown): Record<number, number> | undefined {
  if (!isPlainObject(raw)) return undefined;
  const scores: Record<number, number> = {};
  for (const [key, value] of Object.entries(raw)) {
    const entry = readSeatScore(key, value);
    if (entry) scores[entry[0]] = entry[1];
  }
  return Object.keys(scores).length > 0 ? scores : undefined;
}

// Any frame can postMessage to the table page, so untrusted outcome fields are checked before rendering.
export function readRunOutcome(raw: unknown): RunOutcome | undefined {
  if (!isPlainObject(raw)) return undefined;
  const score = readFinite(raw.score);
  const summary = readSummary(raw.summary);
  const scores = readSeatScores(raw.scores);
  const outcome: RunOutcome = {};
  if (score !== undefined) outcome.score = score;
  if (summary !== undefined) outcome.summary = summary;
  if (scores !== undefined) outcome.scores = scores;
  return Object.keys(outcome).length > 0 ? outcome : undefined;
}
