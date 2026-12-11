// Unbounded omits max: Infinity becomes null in JSON, which the action panel reads as a cap of nothing (#508).
import type { ActionContext, Selection } from '../index.js';
import type { OrderedListConfig } from '../action/types.js';

import type { MultiSelectBounds, OrderedListBounds } from '../../types/protocol.js';

import { cappedListCannotBeFilled } from './draw-ordered-list.js';
import { choiceValueKey } from '../action/choice-matching.js';

type ResolvedOrderedList = OrderedListBounds & { limits?: ReadonlyMap<string, number> };

export function orderedListBounds(bounds: OrderedListBounds | undefined): OrderedListBounds | undefined {
  if (!bounds) return undefined;
  const { min, max } = bounds;
  return max === undefined || max === Infinity ? { min } : { min, max };
}

function boundsOf(resolved: unknown, selection: Selection, option: string): OrderedListBounds {
  if (resolved === undefined) {
    throw new Error(
      `Selection "${selection.name}": its ${option} function returned undefined. A declared ${option} ` +
      `makes the value an array in every state, so the function must return a count or { min, max }; ` +
      `return { min: 1, max: 1 } for a single pick.`
    );
  }
  if (typeof resolved === 'number') return { min: 1, max: resolved };
  const config = resolved as { min?: number; max?: number };
  return config.max === undefined
    ? { min: config.min ?? 1 }
    : { min: config.min ?? 1, max: config.max };
}

export function resolveOrderedList(
  selection: Selection,
  ctx: ActionContext,
): ResolvedOrderedList | undefined {
  const orderedList = (selection as { orderedList?: unknown }).orderedList;

  if (orderedList === undefined) return undefined;

  const resolved = typeof orderedList === 'function'
    ? (orderedList as (c: ActionContext) => unknown)(ctx)
    : orderedList;

  const bounds = boundsOf(resolved, selection, 'orderedList');
  const entries = (resolved as OrderedListConfig).limits;
  if (!entries?.length) return bounds;
  const limits = new Map<string, number>();
  for (const { value, max } of entries) {
    const key = choiceValueKey(value);
    if (!Number.isSafeInteger(max) || max < 0 || limits.has(key)) {
      throw new Error(`Selection "${selection.name}" needs one nonnegative integer occurrence limit per capped choice.`);
    }
    limits.set(key, max);
  }
  return { ...bounds, limits };
}

export function eligibleOrderedChoices<T extends { value: unknown }>(
  choices: T[],
  orderedList: ResolvedOrderedList | undefined,
): T[] {
  const limits = orderedList?.limits;
  if (!limits) return choices;
  const offered = choices.map(({ value }) => ({ value, maxOccurrences: limits.get(choiceValueKey(value)) }));
  if (cappedListCannotBeFilled(orderedList, offered)) return [];
  return choices.filter((_, i) => offered[i]!.maxOccurrences !== 0);
}

export function resolveMultiSelect(
  selection: Selection,
  ctx: ActionContext,
): MultiSelectBounds | undefined {
  const multiSelect = (selection as { multiSelect?: unknown }).multiSelect;

  if (multiSelect === undefined) {
    return undefined;
  }

  const resolved = typeof multiSelect === 'function' ? multiSelect(ctx) : multiSelect;

  const bounds = boundsOf(resolved, selection, 'multiSelect');
  if ((resolved as { confirm?: boolean }).confirm !== true) return bounds;
  if (bounds.min !== bounds.max || bounds.max === 0) {
    throw new Error(
      `Selection "${selection.name}": multiSelect confirm: true only applies to a fixed count above 0 ` +
      `({ min: N, max: N }), the one count whose last tick sends the pick; any other count already waits for Done. ` +
      `Remove confirm, or make min and max equal.`
    );
  }
  return { ...bounds, confirm: true };
}

export function resolveOptional(selection: Selection, ctx: ActionContext): boolean | string | undefined {
  return typeof selection.optional === 'function' ? selection.optional(ctx) : selection.optional;
}
