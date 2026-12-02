import type { SubjectEntry, SubjectIndex } from '../../../engine/action/subject-index.js';
import type { SubjectRef } from '../../../types/protocol.js';
import type { EnrichedActionMetadata } from '../../composables/useActionControllerTypes.js';
import { pickTheThingAnswers, sameThing, usableVerbs } from '../../composables/sharedSelection.js';

export type PanelMenuItem = EnrichedActionMetadata & {
  thing?: SubjectEntry;
  verbOf?: SubjectRef;
  answers?: string;
};

export type FoldedVerb = EnrichedActionMetadata & { reason: string };

function thingItem(thing: SubjectEntry, order: number | undefined): PanelMenuItem {
  return { name: `thing:${thing.type}:${thing.key}`, prompt: thing.label, selections: [], group: [thing.type, ...(thing.category ?? [])], order, thing };
}

export function ordinaryMenuItems(actions: readonly EnrichedActionMetadata[], subjects: SubjectIndex, usable: boolean): PanelMenuItem[] {
  const things = subjects.things.filter((thing) => thing.onBoard && (!usable || usableVerbs(thing).length > 0));
  const reached = (name: string) => subjects.listedUnderThings.has(name) && things.some((thing) => usableVerbs(thing).includes(name));
  const placed = new Set<SubjectEntry>();
  return actions.flatMap((action) => {
    const own = things.filter((thing) => !placed.has(thing) && thing.verbs.some((verb) => verb.action === action.name));
    for (const thing of own) placed.add(thing);
    return [...(reached(action.name) ? [] : [action]), ...own.map((thing) => thingItem(thing, action.order))];
  });
}

interface SelectionMenu {
  items: PanelMenuItem[];
  folded: FoldedVerb[];
}

interface Building extends SelectionMenu {
  seen: Set<string>;
  metadataOf: (action: string) => EnrichedActionMetadata | undefined;
  subjects: SubjectIndex;
  type: string;
}

function offer(menu: Building, action: string, of: SubjectEntry, reason: string | undefined, label?: string): void {
  const meta = menu.metadataOf(action);
  if (!meta || menu.seen.has(action)) return;
  menu.seen.add(action);
  // A group named as the type the heading names would only add a press (#1653).
  const group = meta.group?.[0] === menu.type ? { group: meta.group.slice(1) } : {};
  const answers = pickTheThingAnswers(meta, of, menu.subjects);
  const item = { ...meta, ...group, ...(label ? { prompt: label } : {}), verbOf: of, ...(answers ? { answers } : {}) };
  if (reason) menu.folded.push({ ...item, reason });
  else menu.items.push(item);
}

function offerVerbsOf(menu: Building, entry: SubjectEntry, label?: (prompt: string) => string): void {
  const usable = usableVerbs(entry);
  for (const action of new Set(entry.verbs.map((verb) => verb.action))) {
    const reason = usable.includes(action) ? undefined : entry.verbs.find((verb) => verb.action === action)!.disabled;
    offer(menu, action, entry, reason, label?.(menu.metadataOf(action)?.prompt ?? action));
  }
}

export function selectionMenuItems(
  selection: SubjectEntry,
  subjects: SubjectIndex,
  metadataOf: (action: string) => EnrichedActionMetadata | undefined,
  disabledReason: (action: string) => string | undefined,
): SelectionMenu {
  const menu: Building = { items: [], folded: [], seen: new Set(), metadataOf, subjects, type: selection.type };
  offerVerbsOf(menu, selection);
  for (const later of subjects.laterVerbs.filter((verb) => verb.type === selection.type)) offer(menu, later.action, selection, disabledReason(later.action));
  const parts = subjects.things.filter((thing) => sameThing(thing.within, selection));
  for (const action of parts.flatMap(usableVerbs).filter((name) => !subjects.listedUnderThings.has(name))) offer(menu, action, selection, undefined);
  const related = (selection.related ?? []).flatMap((ref) => subjects.things.filter((thing) => sameThing(thing, ref)));
  for (const thing of related) offerVerbsOf(menu, thing, (prompt) => `${prompt}: ${thing.label}`);
  menu.items.push(...parts.filter((part) => part.onBoard && usableVerbs(part).length > 0).map((part) => thingItem(part, Infinity)));
  return { items: menu.items, folded: menu.folded };
}
