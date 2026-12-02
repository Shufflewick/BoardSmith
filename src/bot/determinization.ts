// A sampler may write only attributes the sandbox was never told; anything the seat knows must survive the sample, checked on every sample (#73).

import type { Game } from '../engine/index.js';
import type { GameElement } from '../engine/index.js';
import type { DeterminizeSampler } from './types.js';
import { changing } from '../engine/element/state-version.js';
import { outermostConcealer } from '../engine/element/concealed-refs.js';
import { hasZoneVisibility, hidesContents, isZoneVisibilityRestorer, readDynamicAttribute } from '../engine/element/game-element.js';
import { knownName } from '../engine/element/element-collection.js';
import { canPlayerSee } from '../engine/element/visibility.js';
import { HIDDEN_PLACEHOLDER_ATTRIBUTE, isPlaceholderId } from '../engine/element/hidden-placeholder.js';

/**
 * A game's determinization sampler broke the one contract it has (#73).
 *
 * Deliberately NOT a `NotSimulableError`: that family means "this information
 * state cannot answer the question", and the engine's answer to it is to drop
 * the move quietly. A sampler that invents a contradictory world is a bug in
 * the game, and a quietly dropped move would hide it for the whole session.
 */
export class DeterminizationError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'DeterminizationError';
  }
}

interface KnownElement {
  element: GameElement;
  className: string;
  attributes: Map<string, string>;
  parent: GameElement | undefined;
  index: number;
}

type KnownWorld = Map<number, KnownElement>;

function nameOf(element: GameElement | undefined): string {
  if (!element) return 'no container';
  const known = knownName(element);
  const name = known ? ` "${known}"` : '';
  return `${element.constructor.name}#${element._t.id}${name}`;
}

const MAX_FINGERPRINT_DEPTH = 12;

// Elements collapse to their id, so two samples that point an attribute at the same element agree whatever that element's own attributes did.
function fingerprintValue(value: unknown, depth = 0): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  const type = typeof value;
  if (type === 'string') return JSON.stringify(value);
  if (type === 'bigint') return `${String(value)}n`;
  if (type === 'number' || type === 'boolean') return String(value);
  if (type === 'function') return 'function';
  if (depth >= MAX_FINGERPRINT_DEPTH) return 'depth-limit';

  const asElement = value as { constructor?: { name: string }; _t?: { id?: unknown } };
  if (asElement._t && typeof asElement._t.id === 'number') return `${asElement.constructor?.name ?? ''}#${asElement._t.id}`;

  if (Array.isArray(value)) {
    return `[${value.map((v) => fingerprintValue(v, depth + 1)).join(', ')}]`;
  }
  const entries = Object.keys(value as object)
    .sort()
    .map((k) => `${keyOf(k)}: ${fingerprintValue((value as Record<string, unknown>)[k], depth + 1)}`);
  return `{${entries.join(', ')}}`;
}

function keyOf(key: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(key) ? key : JSON.stringify(key);
}

// A redacted attribute is a non-enumerable accessor, so Object.keys skips it; reading it would throw and would be the cheating this guards against.
function recordKnownWorld(game: Game): KnownWorld {
  const world: KnownWorld = new Map();

  const visit = (element: GameElement, index: number): void => {
    const Class = element.constructor as { unserializableAttributes?: string[] };
    const unserializable = new Set(Class.unserializableAttributes ?? []);
    const attributes = new Map<string, string>();
    for (const key of Object.keys(element)) {
      if (key.startsWith('_') || unserializable.has(key)) continue;
      attributes.set(key, fingerprintValue((element as unknown as Record<string, unknown>)[key]));
    }
    world.set(element._t.id, {
      element,
      className: element.constructor.name,
      attributes,
      parent: element._t.parent as GameElement | undefined,
      index,
    });
    element._t.children.forEach((child, i) => visit(child as GameElement, i));
  };

  visit(game as unknown as GameElement, 0);
  return world;
}

interface PlaceholderGroup {
  parent: GameElement | undefined;
  look: string;
  count: number;
}

function placeholderLooks(world: KnownWorld): Map<number, string> {
  const looks = new Map<number, string>();
  for (const [id, entry] of world) {
    if (!isPlaceholderId(id)) continue;
    const known = [...entry.attributes]
      .filter(([, value]) => value !== 'undefined')
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => `${key}: ${value}`);
    looks.set(id, known.length ? `${entry.className} with ${known.join(', ')}` : entry.className);
  }
  return looks;
}

function placeholderCounts(world: KnownWorld, looks: Map<number, string>): Map<string, PlaceholderGroup> {
  const counts = new Map<string, PlaceholderGroup>();
  for (const [id, look] of looks) {
    const parent = world.get(id)?.parent;
    const key = `${parent?._t.id}:${look}`;
    const prior = counts.get(key);
    if (prior) prior.count++;
    else counts.set(key, { parent, look, count: 1 });
  }
  return counts;
}

function placeholderCountChange(before: KnownWorld, after: KnownWorld): string | null {
  const looks = placeholderLooks(before);
  const afterCounts = placeholderCounts(after, looks);
  for (const [key, prior] of placeholderCounts(before, looks)) {
    const now = afterCounts.get(key)?.count ?? 0;
    if (now !== prior.count) {
      return (
        `${nameOf(prior.parent)} held ${prior.count} face-down ${prior.look} ` +
        `placeholder${prior.count === 1 ? '' : 's'} and now ` +
        `holds ${now}. The seat can count them and see their class and back. A sampler may swap ` +
        `face-down placeholders that look alike between containers, or reorder them, but it may not ` +
        `change how many of each look a container holds.`
      );
    }
  }
  return null;
}

function attributeChange(id: number, prior: KnownElement, now: KnownElement): string | null {
  for (const [key, value] of prior.attributes) {
    if (!now.attributes.has(key)) {
      return (
        `it deleted ${prior.className}#${id}.${key}, which this seat was told. ` +
        `A sampler may add what was withheld; it may not take away what was given.`
      );
    }
    const nowValue = now.attributes.get(key)!;
    if (nowValue !== value) {
      return (
        `it changed ${prior.className}#${id}.${key} from ${value} to ${nowValue}. ` +
        `That attribute is not redacted in this sandbox, so the seat already knows it — ` +
        `overwriting it invents a world the seat can see is wrong.`
      );
    }
  }
  return null;
}

function visibleNewElement(before: KnownWorld, after: KnownWorld, seat: number): string | null {
  for (const [id, now] of after) {
    if (before.has(id)) continue;
    const concealed = outermostConcealer(now.element, seat);
    if (concealed && !now.element.isVisibleTo(seat)) continue;
    const seen = concealed ? 'that element itself' : 'what that container holds';
    return (
      `it added ${nameOf(now.element)} to ${nameOf(now.parent)}. The seat can see ${seen}, ` +
      `so it knows that element was not there. ` +
      `A sampler may create elements only where the seat cannot see them, such as a hidden deck.`
    );
  }
  return null;
}

function isSentFaceDown(element: GameElement): boolean {
  return readDynamicAttribute(element, HIDDEN_PLACEHOLDER_ATTRIBUTE) === true;
}

// A settingless grant and an owner rule lifted below a hidden zone read differently in a live game, so both become what the seat saw (#1291).
export function adoptSeatView(game: Game, seat: number): void {
  const visit = (element: GameElement): void => {
    adoptGrant(element, seat);
    adoptLiftedOwnerRule(element, seat);
    for (const child of element._t.children) visit(child as GameElement);
  };
  visit(game as unknown as GameElement);
}

function adoptGrant(element: GameElement, seat: number): void {
  const own = element._visibility;
  if (own && !own.explicit && own.mode === 'all' && !own.addPlayers?.length) {
    element._visibility = { mode: 'hidden', explicit: false, addPlayers: [seat] };
  }
}

function adoptLiftedOwnerRule(zone: GameElement, seat: number): void {
  if (zone._viewChildCount === undefined || isSentFaceDown(zone) || !hasZoneVisibility(zone) || !isZoneVisibilityRestorer(zone)) return;
  const rule = zone.getZoneVisibility();
  if (rule?.mode === 'owner' && canPlayerSee(rule, seat, zone.getEffectiveOwner()?.seat)) {
    zone._restoreZoneVisibility({ mode: 'count-only', explicit: true });
  }
}

function sentWhole(container: GameElement, seat: number, sent: SentView): boolean {
  if (hasZoneVisibility(container) && container.getZoneVisibility()) return true;
  const known = sent.world.get(container._t.id);
  if (!known?.parent) return true;
  if (sent.holdsFaceDown.has(container)) return true;
  const parent = known.parent;
  if (!hidesContents(parent, seat, parent.getEffectiveOwner()?.seat)) return sentWhole(parent, seat, sent);
  return parent._viewChildCount !== undefined && known.index < parent._viewChildCount;
}

interface SentView {
  world: KnownWorld;
  holdsFaceDown: ReadonlySet<GameElement | undefined>;
}

function sentView(world: KnownWorld): SentView {
  const holdsFaceDown = new Set<GameElement | undefined>();
  for (const { element, parent } of world.values()) if (isSentFaceDown(element)) holdsFaceDown.add(parent);
  return { world, holdsFaceDown };
}

function countVisibleTo(container: GameElement, seat: number, sent: SentView): boolean {
  if (!container.isVisibleTo(seat)) return container._viewChildCount !== undefined;
  if (!sentWhole(container, seat, sent)) return false;
  const zone = hasZoneVisibility(container) ? container.getZoneVisibility() : undefined;
  return zone?.mode !== 'hidden' || canPlayerSee(zone, seat, container.getEffectiveOwner()?.seat);
}

function childCounts(world: KnownWorld): Map<GameElement | undefined, number> {
  const counts = new Map<GameElement | undefined, number>();
  for (const { parent } of world.values()) counts.set(parent, (counts.get(parent) ?? 0) + 1);
  return counts;
}

function knownCount(element: GameElement, sent: number): number {
  return sent === 0 ? element._viewChildCount ?? 0 : sent;
}

function childCountChange(before: KnownWorld, after: KnownWorld, seat: number): string | null {
  const sent = sentView(before);
  const priorCounts = childCounts(before);
  const nowCounts = childCounts(after);
  for (const { element } of before.values()) {
    const prior = priorCounts.get(element) ?? 0;
    const now = nowCounts.get(element) ?? 0;
    const known = knownCount(element, prior);
    if (now === prior || now === known || !countVisibleTo(element, seat, sent)) continue;
    return (
      `${nameOf(element)} held ${known} element${known === 1 ? '' : 's'} and now holds ${now}. ` +
      `The seat can count what that container holds even where it cannot see them, ` +
      `so a sampler may not change how many it holds.`
    );
  }
  return null;
}

function findContradiction(before: KnownWorld, after: KnownWorld, seat: number): string | null {
  const countChange = placeholderCountChange(before, after);
  if (countChange) return countChange;

  for (const [id, prior] of before) {
    const now = after.get(id);
    if (!now) {
      return (
        `it removed ${prior.className}#${id} from the tree. The seat can see that element, ` +
        `so a world without it is not a world the seat could be in.`
      );
    }
    if (!isPlaceholderId(id) && now.parent?._t.id !== prior.parent?._t.id) {
      return (
        `it moved ${nameOf(now.element)} from ${nameOf(prior.parent)} to ${nameOf(now.parent)}. ` +
        `The seat can see where that element is. A sampler may reorder the children of a container ` +
        `and may fill in what a face-down element is, but it may not move an element the seat can see ` +
        `into a different container.`
      );
    }
    const change = attributeChange(id, prior, now);
    if (change) return change;
  }
  return visibleNewElement(before, after, seat) ?? childCountChange(before, after, seat);
}

// sandbox must be the seat's redacted clone, never the authoritative game, so a sampler cannot read the truth it is supposed to guess.
export function applyDeterminization(
  sandbox: Game,
  seat: number,
  sampler: DeterminizeSampler,
  rng: () => number,
): void {
  const before = recordKnownWorld(sandbox);

  try {
    changing(sandbox._ctx, () => sampler(sandbox, seat, rng));
  } catch (error) {
    const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    throw new DeterminizationError(
      `The determinize sampler for seat ${seat} threw while sampling a world.\n\n` +
      `  ${detail}\n\n` +
      `  A sampler runs inside the seat's REDACTED sandbox, so every attribute the seat was ` +
      `not told throws on read. Ask element.isAttributeRedacted(key) before reading, and ` +
      `derive the sample from what the seat can actually see.`,
      { cause: error },
    );
  }

  const contradiction = findContradiction(before, recordKnownWorld(sandbox), seat);
  if (contradiction) {
    throw new DeterminizationError(
      `The determinize sampler for seat ${seat} produced a world that contradicts what the ` +
      `seat can see: ${contradiction}\n\n` +
      `  A sampler may write only attributes this sandbox was never told (the ones ` +
      `element.isAttributeRedacted(key) reports true for) and create elements only where the ` +
      `seat cannot see them. Everything else is information the ` +
      `seat already holds, and a search over a world that disagrees with it scores moves that ` +
      `do not exist.`,
    );
  }
}
