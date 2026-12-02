// Boards often read only seat, so a short-form player fixture renders fine while drifting from what production sends (#160, #1181).

import type { ElementJSON } from '../engine/index.js';

const PLAYER_REF_FIELDS = new Set(['seat', 'color', 'name']);

// A WeakSet rather than a property, so no copy of a tree can carry the mark to a hand-built one.
const engineViews = new WeakSet<object>();

export function markEngineView(view: ElementJSON): void {
  engineViews.add(view);
}

function isDriftedPlayerRef(value: object): boolean {
  if (Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if ('__playerRef' in record) return false;
  if (typeof record.seat !== 'number') return false;
  return Object.keys(record).every((key) => PLAYER_REF_FIELDS.has(key));
}

function describeNode(node: ElementJSON): string {
  return node.name ? `${node.className} "${node.name}"` : node.className;
}

function findDrift(value: unknown, path: string, seen: Set<unknown>): string | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  if (seen.has(value)) return undefined;
  seen.add(value);

  if (isDriftedPlayerRef(value)) return path;

  const entries = Array.isArray(value)
    ? value.map((entry, index) => [`${path}[${index}]`, entry] as const)
    : Object.entries(value as Record<string, unknown>).map(
        ([key, entry]) => [`${path}.${key}`, entry] as const
      );

  for (const [childPath, entry] of entries) {
    const found = findDrift(entry, childPath, seen);
    if (found) return found;
  }
  return undefined;
}

export function assertViewFixtureShape(view: ElementJSON, label = 'view fixture'): void {
  if (engineViews.has(view)) return;
  walkNodes(view, label);
}

function walkNodes(node: ElementJSON, label: string): void {
  const seen = new Set<unknown>();
  for (const [key, value] of Object.entries(node.attributes ?? {})) {
    const drift = findDrift(value, key, seen);
    if (drift !== undefined) {
      throw new Error(
        `${label}: ${describeNode(node)} writes the player attribute "${drift}" as { seat } ` +
          `with no __playerRef. The engine serializes a player-valued attribute as ` +
          `{ __playerRef, seat, color, name }, so this fixture asserts against a shape ` +
          `production does not send. Capture the view with testGame.getPlayerView(seat) or ` +
          `renderAsSeat() instead of building it by hand.`
      );
    }
  }
  for (const child of node.children ?? []) {
    walkNodes(child, label);
  }
}
