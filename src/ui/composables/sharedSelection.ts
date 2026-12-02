import { computed, shallowRef, watch, type ComputedRef, type Ref } from 'vue';
import { subjectIndex, type SubjectEntry, type SubjectIndex } from '../../engine/action/subject-index.js';
import { valuesEqual } from '../../engine/action/choice-matching.js';
import { formatActionName } from './actionControllerHelpers.js';
import { isDevMode } from '../../utils/dev.js';
import type { ActionMetadata, SubjectRef } from '../../types/protocol.js';
import type { SubjectChoice, SubjectSelectionBinding } from './useActionControllerTypes.js';

export const sameThing = (a: SubjectRef | null | undefined, b: SubjectRef | null | undefined): boolean =>
  !!a && !!b && a.type === b.type && a.key === b.key;

export const thingMark = (thing: SubjectRef): string => `${thing.type} / ${thing.key}`;

/**
 * The attribute a board puts on the thing it shows selected, or none for no thing, so the smoke walk
 * can fail a board whose selection is not the panel's (#1642). The single source of `data-bs-selected`.
 */
export function selectedAttrs(thing: SubjectRef | null | undefined): Record<string, string> {
  return thing ? { 'data-bs-selected': thingMark(thing) } : {};
}

type ThingStart =
  | { kind: 'fill'; pick: string; value: unknown }
  | { kind: 'within'; pick: string }
  | { kind: 'carry'; pick: string }
  | { kind: 'about' };

export interface ThingRun {
  start: Extract<ThingStart, { kind: 'within' | 'carry' }>;
  thing: SubjectRef;
}

type SubjectArgs = { args: Record<string, unknown>; run?: ThingRun; error?: undefined } | { error: string };

interface SharedSelectionOptions {
  offered: ComputedRef<readonly ActionMetadata[]>;
  disabledActions?: Ref<Record<string, string> | undefined>;
}

function thingStart(meta: ActionMetadata, thing: SubjectEntry, subjects: SubjectIndex): ThingStart | undefined {
  const first = meta.selections[0];
  const verbs = thing.verbs.filter((verb) => verb.action === meta.name);
  const rows = verbs.filter((verb) => verb.pick);
  if (rows.length === 1) return { kind: 'fill', pick: rows[0]!.pick!, value: rows[0]!.value };
  const holds = rows.length > 1 || subjects.things.some((part) => sameThing(part.within, thing)
    && part.verbs.some((verb) => verb.action === meta.name && verb.pick === first?.name));
  if (holds && first) return { kind: 'within', pick: first.name };
  const later = subjects.laterVerbs.find((verb) => verb.action === meta.name && verb.type === thing.type);
  if (later) return { kind: 'carry', pick: later.pick };
  return verbs.length > 0 ? { kind: 'about' } : undefined;
}

export function pickTheThingAnswers(meta: ActionMetadata, thing: SubjectEntry, subjects: SubjectIndex): string | undefined {
  const reached = thingStart(meta, thing, subjects);
  return reached?.kind === 'fill' || reached?.kind === 'carry' ? reached.pick : undefined;
}

export function useSharedSelection({ offered, disabledActions }: SharedSelectionOptions) {
  const subjects = computed<SubjectIndex>(() => {
    const index = subjectIndex(offered.value);
    const reasons = disabledActions?.value ?? {};
    const things = index.things.map((entry) => ({
      ...entry,
      verbs: entry.verbs.map((verb) => (reasons[verb.action] ? { ...verb, disabled: reasons[verb.action] } : verb)),
    }));
    return { ...index, things };
  });

  const own = shallowRef<SubjectChoice | null>(null);
  const binding = shallowRef<SubjectSelectionBinding | null>(null);
  const written = shallowRef<SubjectChoice | null>(null);

  const entryOf = (chosen: SubjectChoice): SubjectEntry => {
    const entry = subjects.value.things.find((candidate) => sameThing(candidate, chosen));
    if (!entry) return { type: chosen.type, key: chosen.key, label: chosen.label ?? chosen.key, onBoard: true, verbs: [], ...(chosen.related ? { related: chosen.related } : {}) };
    return entry.related || !chosen.related ? entry : { ...entry, related: chosen.related };
  };

  const selection = computed<SubjectEntry | null>(() => {
    const chosen = binding.value ? binding.value.read() : own.value;
    return chosen ? entryOf(chosen) : null;
  });
  watch(() => selection.value && `${selection.value.type}\u0000${selection.value.key}`, () => { written.value = null; });

  function select(thing: SubjectChoice | null): void {
    if (!binding.value) {
      own.value = thing;
      return;
    }
    written.value = thing;
    binding.value.write(thing);
  }

  function bindSubjectSelection(next: SubjectSelectionBinding | null): void {
    binding.value = next;
    written.value = null;
  }

  function namedThing(meta: ActionMetadata, args: Record<string, unknown>, subject?: SubjectRef): SubjectEntry | undefined {
    if (subject) return entryOf(subject);
    const pick = meta.selections[0]?.name;
    if (!pick || args[pick] === undefined) return undefined;
    return subjects.value.things.find((entry) => entry.verbs.some((verb) => verb.action === meta.name && verb.pick === pick && valuesEqual(verb.value, args[pick])));
  }

  function mismatch(meta: ActionMetadata, named: SubjectEntry | undefined): string | undefined {
    const chosen = written.value ? entryOf(written.value) : selection.value;
    if (!named || !chosen || binding.value?.selects.includes(meta.name)) return undefined;
    if (sameThing(named, chosen) || sameThing(named.within, chosen) || chosen.related?.some((ref) => sameThing(ref, named))) return undefined;
    return `The board started "${meta.prompt || formatActionName(meta.name)}" on ${named.type} "${named.label}" while the shared selection is ${chosen.type} "${chosen.label}". `
      + 'Select the thing first with actionController.select(), or start the verb with { subject } set to the selection.';
  }

  function argsOn(meta: ActionMetadata, args: Record<string, unknown>, subject: SubjectRef | undefined): SubjectArgs {
    if (!subject) return { args };
    const reached = thingStart(meta, entryOf(subject), subjects.value);
    if (!reached) {
      const thing = entryOf(subject);
      return { error: `${meta.prompt || formatActionName(meta.name)} does not take ${thing.type} "${thing.label}".` };
    }
    if (reached.kind === 'fill') return { args: args[reached.pick] === undefined ? { ...args, [reached.pick]: reached.value } : args };
    return { args, ...(reached.kind === 'about' ? {} : { run: { start: reached, thing: subject } }) };
  }

  function admit(meta: ActionMetadata, args: Record<string, unknown>, subject: SubjectRef | undefined): void {
    const disagreement = mismatch(meta, namedThing(meta, args, subject));
    if (disagreement && isDevMode()) throw new Error(disagreement);
  }

  return { subjects, selection, select, bindSubjectSelection, argsOn, admit };
}

export function usableVerbs(entry: SubjectEntry): string[] {
  return [...new Set(entry.verbs.filter((verb) => !verb.disabled).map((verb) => verb.action))];
}
