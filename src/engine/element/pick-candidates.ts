// The session's PickHandler and world offers both format here, so board and panel cannot disagree on a label.
import { devWarn, isDevThrowEnabled } from '../../utils/dev.js';
import { isElement, type GameElement } from './game-element.js';
import { seatIdOf } from './seat-placeholders.js';
import { choiceValueKey, labelOfValue } from '../action/choice-matching.js';
import type { resolveOrderedList } from '../utils/resolve-multiselect.js';
import { hidesFrom, seatText } from '../action/seat-text.js';
import type { ElementRef } from '../../types/protocol.js';
import type {
  ChoiceSelection,
  ElementSelection,
  ElementsSelection,
} from '../action/types.js';
import type { Game } from './game.js';
import type { Player } from '../player/player.js';
import type { ChoiceWithRefs, PickSubject, ValidElement, WarningEntry } from '../../types/protocol.js';
import type { SubjectBinding } from '../action/subject-type.js';

export interface AnnotatedCandidate {
  value: unknown;
  label?: string;
  disabled: string | false;
}

interface CandidateContext {
  game: Game;
  player: Player;
  args: Record<string, unknown>;
}

// Only a dev or test environment gets the raw error text; a player must never see implementation detail.
function sanitizeCallbackError(error: unknown, source: string): string {
  console.error(`[BoardSmith] ${source} threw and its result was dropped:`, error);
  if (isDevThrowEnabled()) {
    return `${source} threw: ${error instanceof Error ? error.message : String(error)}`;
  }
  return `${source} could not be evaluated for this choice.`;
}

export function formatChoiceCandidates(
  candidates: readonly AnnotatedCandidate[],
  selection: ChoiceSelection,
  ctx: CandidateContext,
  warnings: WarningEntry[],
  orderedList?: ReturnType<typeof resolveOrderedList>,
): ChoiceWithRefs[] {
  const sight = seatSight(candidates.map((c) => c.value), ctx);
  return candidates.map(({ value, label, disabled }) => {
    const sent = asElementRefs(value, (element) => seatIdOf(element, ctx.player.seat));
    const engineLabel = sight.neutralLabel(value) ?? labelOfValue(isElement(value) ? value : sent);
    const authored = label ?? selection.display?.(value);
    const display = authored === undefined
      ? engineLabel
      : seatText(authored, engineLabel, hidesFrom(ctx.player.seat, value), `display or label for selection '${selection.name}'`);
    const choice: ChoiceWithRefs = {
      value: sent,
      display,
      ...choiceLimit(value, orderedList),
    };

    if (selection.boardRefs) {
      try {
        choice.refs = selection.boardRefs(value, ctx).refs.map((r) => (r.ref ? { ...r, ref: sight.safeRef(r.ref) } : r));
      } catch (e) {
        warnings.push({
          code: 'BOARD_REFS_ERROR',
          message: sanitizeCallbackError(e, 'boardRefs(...)'),
          source: 'boardRefs(...)',
        });
      }
    }

    if (disabled !== false) choice.disabled = disabled;
    setGroup(choice, selection.group, value, hidesFrom(ctx.player.seat, value), selection.name);
    setSubject(choice, selection.subject, value, ctx);
    return choice;
  });
}

function choiceLimit(value: unknown, orderedList: ReturnType<typeof resolveOrderedList>): Pick<ChoiceWithRefs, 'maxOccurrences'> {
  const limit = orderedList?.limits?.get(choiceValueKey(value));
  return limit === undefined ? {} : { maxOccurrences: limit };
}

export function formatElementCandidates(
  candidates: readonly AnnotatedCandidate[],
  selection: ElementSelection | ElementsSelection,
  ctx: CandidateContext,
  warnings: WarningEntry[],
): ValidElement[] {
  const elements = candidates.map(({ value }) => value) as ElementLike[];
  const sight = seatSight(elements, ctx);
  const labels = labelElements(elements, selection, ctx, warnings, sight);
  const elementGroup = selection.type === 'element' ? selection.group : undefined;
  const groupOfElement = elementGroup && ((element: ElementLike) => elementGroup(element as never, ctx as never));

  return candidates.map(({ value: elementRaw, disabled }, index) => {
    const element = elementRaw as ElementLike;
    const validElem: ValidElement = { id: sight.idOf(element), display: labels[index]! };
    validElem.refs = [{ ref: refFor(element, selection, ctx, warnings, sight), role: 'highlight' }];
    if (disabled !== false) validElem.disabled = disabled;
    // `group` is handed the earlier picks too, as `display` is, so a hidden card there hides every category.
    setGroup(validElem, groupOfElement, element, hidesFrom(ctx.player.seat, [ctx.args, element]), selection.name);
    if (selection.type === 'element') setSubject(validElem, selection.subject, element, ctx);
    return validElem;
  });
}

function setGroup<V>(
  candidate: { group?: readonly string[] },
  groupOf: ((value: V) => readonly string[]) | undefined,
  value: V,
  hidden: boolean,
  selectionName: string,
): void {
  const path = groupOf?.(value);
  if (!path || path.length === 0) return;
  if (path.some((label) => label.trim() === '')) {
    throw new Error(
      `group for selection '${selectionName}' returned a blank category label in [${path.map((l) => `"${l}"`).join(', ')}]. `
      + 'Name every category, or return [] to leave the choice at the top level.',
    );
  }
  if (!hidden) {
    candidate.group = path;
    return;
  }
  devWarn(`group-hidden:${selectionName}`, `group for selection '${selectionName}' was handed a card the player cannot see, so that choice is shown at the top level (#1293).`);
}

function setSubject(
  candidate: { subject?: PickSubject },
  subject: SubjectBinding<never, never> | undefined,
  value: unknown,
  ctx: CandidateContext,
): void {
  if (subject === undefined || hidesFrom(ctx.player.seat, value)) return;
  const described = subject.describe(value as never, ctx as never);
  if (described) candidate.subject = described;
}

export function asElementRefs(value: unknown, idOf: (element: GameElement) => number): unknown {
  if (isElement(value)) return { id: idOf(value), className: value.constructor.name };
  if (Array.isArray(value)) {
    const items = value.map((one) => asElementRefs(one, idOf));
    return items.every((one, i) => one === value[i]) ? value : items;
  }
  if (!isPlainRecord(value)) return value;
  const entries = Object.entries(value).map(([key, one]) => [key, asElementRefs(one, idOf)] as const);
  return entries.every(([key, one]) => one === value[key]) ? value : Object.fromEntries(entries);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
}

function elementsIn(value: unknown): GameElement[] {
  if (isElement(value)) return [value];
  if (Array.isArray(value)) return value.flatMap(elementsIn);
  return isPlainRecord(value) ? Object.values(value).flatMap(elementsIn) : [];
}

type ElementLike = { id: number; name?: string; notation?: string };

interface SeatSight {
  idOf(element: ElementLike): number;
  neutralLabel(value: unknown): string | undefined;
  safeRef(ref: ElementRef): ElementRef;
}

// A hidden candidate goes by its seat-view id and a neutral label, so its real id and name stay on the server (#715).
function seatSight(values: readonly unknown[], ctx: CandidateContext): SeatSight {
  const hidden = values.flatMap(elementsIn).filter((element) => !element.isVisibleTo(ctx.player.seat));
  const hiddenByName = new Map(hidden.filter((element) => element.name).map((element) => [element.name, element]));
  const safeRef = (ref: ElementRef): ElementRef => {
    const element = ref.id !== undefined ? ctx.game.getElementById(ref.id) : ref.name !== undefined ? hiddenByName.get(ref.name) : undefined;
    return element && !element.isVisibleTo(ctx.player.seat) ? { id: seatIdOf(element, ctx.player.seat) } : ref;
  };
  if (hidden.length === 0) return { idOf: (element) => element.id, neutralLabel: () => undefined, safeRef };
  const seat = ctx.player.seat;

  const labels = new Map<unknown, string>();
  const perClass = new Map<string, number>();
  for (const value of values) {
    if (!hidesFrom(seat, value)) continue;
    const className = isElement(value) ? value.constructor.name : 'Choice';
    const index = (perClass.get(className) ?? 0) + 1;
    perClass.set(className, index);
    labels.set(value, `${className} #${index}`);
  }
  return {
    idOf: (element) => (isElement(element) ? seatIdOf(element, seat) : element.id),
    neutralLabel: (value) => labels.get(value),
    safeRef,
  };
}

function labelElements(
  elements: readonly ElementLike[],
  selection: ElementSelection | ElementsSelection,
  ctx: CandidateContext,
  warnings: WarningEntry[],
  sight: SeatSight,
): string[] {
  const display = selection.display as
    | ((element: never, context: CandidateContext, all: never[]) => string)
    | undefined;
  if (!display) return engineLabels(elements, sight);

  const authored = elements.map((element) => {
    try {
      return display(element as never, ctx, elements as never[]);
    } catch (e) {
      warnings.push({
        code: 'DISPLAY_ERROR',
        message: sanitizeCallbackError(e, 'display(...)'),
        source: 'display(...)',
      });
      return sight.neutralLabel(element) ?? (element.name || String(element.id));
    }
  });
  // Every call was handed the whole list and the earlier picks, so one hidden element is in all of them.
  if (!hidesFrom(ctx.player.seat, [ctx.args, elements])) return authored;
  const engine = engineLabels(elements, sight);
  return authored.map((label, index) => seatText(label, engine[index]!, true, `display for selection '${selection.name}'`));
}

function engineLabels(elements: readonly ElementLike[], sight: SeatSight): string[] {
  const baseNameOf = (element: ElementLike) => element.notation || element.name || 'Element';
  const counts = new Map<string, number>();
  for (const element of elements) {
    if (sight.neutralLabel(element) !== undefined) continue;
    const name = baseNameOf(element);
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  const seen = new Map<string, number>();
  return elements.map((element) => {
    const neutral = sight.neutralLabel(element);
    if (neutral !== undefined) return neutral;
    const baseName = baseNameOf(element);
    if ((counts.get(baseName) || 1) === 1) {
      return element.notation || element.name || String(element.id);
    }
    const index = (seen.get(baseName) || 0) + 1;
    seen.set(baseName, index);
    return `${baseName} #${index}`;
  });
}

function refFor(
  element: ElementLike,
  selection: ElementSelection | ElementsSelection,
  ctx: CandidateContext,
  warnings: WarningEntry[],
  sight: SeatSight,
): ElementRef {
  const boardRef = selection.boardRef as
    | ((element: never, context: CandidateContext) => ElementRef)
    | undefined;
  if (!boardRef) {
    const hidden = sight.neutralLabel(element) !== undefined;
    return { id: sight.idOf(element), ...(element.notation && !hidden ? { notation: element.notation } : {}) };
  }
  try {
    return sight.safeRef(boardRef(element as never, ctx));
  } catch (e) {
    warnings.push({
      code: 'CHOICES_ERROR',
      message: sanitizeCallbackError(e, 'boardRef(...)'),
      source: 'boardRef(...)',
    });
    return { id: sight.idOf(element) };
  }
}

export function deadEndPickMessage(options: {
  action: string;
  pick: string;
  args: Readonly<Record<string, unknown>>;
  seat?: number;
}): string {
  const narrowedBy = describeBoundArgs(options.args, options.seat);
  const because = narrowedBy === undefined
    ? 'nothing in the game qualifies for it right now. Cancel this action and take another'
    : `nothing qualifies once ${narrowedBy}. Cancel this action and answer it differently, ` +
      'or take another action';
  return `There is nothing to choose for "${options.pick}" in "${options.action}": ${because}.`;
}

function describeBoundArgs(args: Readonly<Record<string, unknown>>, seat: number | undefined): string | undefined {
  const parts: string[] = [];
  for (const [name, value] of Object.entries(args)) {
    const described = describeBoundValue(value, seat);
    if (described !== undefined) parts.push(`${name} = ${described}`);
  }
  if (parts.length === 0) return Object.keys(args).length > 0 ? 'your earlier answers' : undefined;
  return parts.join(' and ');
}

function describeBoundElement(element: GameElement, seat: number | undefined): string {
  if (seat === undefined || !element.isVisibleTo(seat)) return `a hidden ${element.constructor.name}`;
  return `"${element.name ?? `${element.constructor.name} #${element.id}`}"`;
}

function describeBoundValue(value: unknown, seat: number | undefined): string | undefined {
  if (isElement(value)) return describeBoundElement(value, seat);
  if (typeof value === 'string') return `"${value}"`;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    const described = value.map((one) => describeBoundValue(one, seat)).filter((one): one is string => one !== undefined);
    return described.length > 0 ? described.join(', ') : undefined;
  }
  return undefined;
}
