import type { ActionStateSnapshot, EnrichedActionMetadata, ChoiceWithRefs, ElementRef, EnrichedPickMetadata, PickSnapshot, RefWithRole } from './useActionControllerTypes.js';
import { choiceValueKey, findMatchingChoice, labelOfValue, valuesEqual } from '../../engine/action/choice-matching.js';
import { numberRuleErrors } from '../../engine/action/number-rules.js';
import { textPickRefusal } from '../../engine/action/text-rules.js';
import type { MultiSelectBounds, OrderedListBounds } from '../../types/protocol.js';

export function copyOfChoice<C extends { value: unknown; disabled?: unknown }>(choices: readonly C[], value: unknown, copy: number): C | undefined {
  const same = choices.filter(c => valuesEqual(c.value, value));
  return [...same.filter(c => !c.disabled), ...same.filter(c => c.disabled)][copy];
}

export function choiceCopies(choices: readonly { value: unknown; disabled?: string | false }[]): number[] {
  const copies: number[] = [];
  const seen = new Map<string, number>();
  for (const closed of [false, true]) {
    choices.forEach((choice, i) => {
      if (!!choice.disabled !== closed) return;
      const key = choiceValueKey(choice.value);
      copies[i] = seen.get(key) ?? 0;
      seen.set(key, copies[i] + 1);
    });
  }
  return copies;
}

export function sendsOnLastTick(bounds: MultiSelectBounds): boolean {
  return bounds.min === bounds.max && bounds.max !== 0 && bounds.confirm !== true;
}

// The fetched snapshot wins: static metadata was resolved with no args, so a function-valued bound is stale after the first pick.
export function resolveMultiSelectConfig(
  selection: EnrichedPickMetadata,
  pickSnapshot?: PickSnapshot
): MultiSelectBounds | undefined {
  if (pickSnapshot) {
    return pickSnapshot.multiSelect;
  }

  return selection.multiSelect;
}

export function resolveOrderedListConfig(
  selection: EnrichedPickMetadata,
  pickSnapshot?: PickSnapshot
): OrderedListBounds | undefined {
  if (pickSnapshot?.orderedList) return pickSnapshot.orderedList;
  return selection.orderedList;
}

export function resolvePickCounts(
  selection: EnrichedPickMetadata | null | undefined,
  pickSnapshots?: Map<string, PickSnapshot>
): {
  multiSelect?: MultiSelectBounds;
  orderedList?: OrderedListBounds;
} {
  if (!selection) return {};
  const pickSnapshot = pickSnapshots?.get(selection.name);
  return {
    multiSelect: resolveMultiSelectConfig(selection, pickSnapshot),
    orderedList: resolveOrderedListConfig(selection, pickSnapshot),
  };
}

// Skip and Done are the panel's own controls, so a board that offers every candidate still cannot finish such a pick.
export function panelFinishesPick(selection: EnrichedPickMetadata, pickSnapshots?: Map<string, PickSnapshot>): boolean {
  if (selection.optional) return true;
  const { multiSelect, orderedList } = resolvePickCounts(selection, pickSnapshots);
  return orderedList !== undefined || (multiSelect !== undefined && !sendsOnLastTick(multiSelect));
}

export function multiSelectFullReason(max: number | undefined, count: number, held: boolean): string | undefined {
  if (max === undefined || held || count < max) return undefined;
  if (max === 0) return 'This choice allows no picks.';
  return max === 1
    ? 'You can pick only one — deselect the other first.'
    : `You have already picked ${max}. Deselect one to change your mind.`;
}

export function orderedListFullReason(max: number | undefined, count: number): string | undefined {
  if (max === undefined || count < max) return undefined;
  if (max === 0) return 'This list allows no entries.';
  return max === 1
    ? 'The list holds one entry. Remove it to choose differently.'
    : `The list is full at ${max} entries. Remove one to add another.`;
}

export function orderedChoiceFullReason(
  choice: Pick<ChoiceWithRefs, 'value' | 'maxOccurrences'> | undefined,
  entries: readonly unknown[],
): string | undefined {
  const max = choice?.maxOccurrences;
  if (max === undefined || !choice) return undefined;
  const count = entries.filter(entry => valuesEqual(entry, choice.value)).length;
  if (count < max) return undefined;
  return max === 0
    ? 'This choice cannot be added to the list.'
    : `This choice has reached its limit of ${max}. Remove an occurrence to add it again.`;
}

export function choiceBoardTarget(choice: ChoiceWithRefs): ElementRef | undefined {
  const refs = choice.refs ?? [];
  return refs.find(r => r.role === 'target')?.ref ?? refs[0]?.ref;
}

export function refsHighlight(refs: readonly RefWithRole[]): { sourceRefs: ElementRef[]; targetRefs: ElementRef[] } {
  return {
    sourceRefs: refs.filter(r => r.role === 'source').map(r => r.ref),
    targetRefs: refs.filter(r => r.role !== 'source').map(r => r.ref),
  };
}

export function answerMark(value: unknown, offered: readonly ChoiceWithRefs[]): ElementRef | undefined {
  const chosen = findMatchingChoice(value, offered);
  return chosen && choiceBoardTarget(chosen);
}

export function getDisplayFromValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  return labelOfValue(value);
}

// Equality is structural, because a custom UI's copy of an object value is never the offered object itself.
export function labelOfPick(
  value: unknown,
  choices: readonly { value: unknown; display: string }[],
): string {
  const choice = choices.find((c) => valuesEqual(c.value, value));
  return choice ? choice.display : getDisplayFromValue(value);
}

export function formatActionName(name: string): string {
  return name
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .replace(/^./, str => str.toUpperCase());
}

export function availableActionMetadata(
  names: readonly string[],
  metadata: Record<string, EnrichedActionMetadata> | undefined,
): EnrichedActionMetadata[] {
  return names.map((name) => metadata?.[name] ?? { name, prompt: formatActionName(name), selections: [] as EnrichedPickMetadata[] });
}

export function snapshotMetadata(actionName: string, snapshot: ActionStateSnapshot | null | undefined): EnrichedActionMetadata | undefined {
  return snapshot?.actionName === actionName ? snapshot.metadata : undefined;
}

/**
 * Result from checking if an action needs wizard mode.
 */
export interface WizardModeCheck {
  /** Whether wizard mode is needed */
  needed: boolean;
  /** Human-readable explanation of why wizard mode is needed */
  reason?: string;
  /** The selection that requires wizard mode */
  selectionName?: string;
}

/**
 * Check if an action needs wizard mode (start()) vs direct execution (execute()).
 *
 * - execute(): Use when you have all parameter values upfront
 * - start(): Use when the user needs to make selections interactively
 *
 * @param meta - From `actionController.getActionMetadata()`
 *
 * @example
 * ```typescript
 * const check = actionNeedsWizardMode(meta, { target: unitId });
 * if (check.needed) {
 *   console.log(check.reason);  // "Selection 'destination' requires element selection..."
 *   actionController.start('move');  // Use wizard mode instead
 * }
 * ```
 */
export function actionNeedsWizardMode(
  meta: EnrichedActionMetadata | undefined,
  providedArgs: Record<string, unknown>
): WizardModeCheck {
  if (!meta) return { needed: false };

  for (const sel of meta.selections) {
    if (providedArgs[sel.name] !== undefined) continue;

    if (sel.optional) continue;

    if (sel.type === 'element' || sel.type === 'elements') {
      return {
        needed: true,
        reason: `Selection "${sel.name}" requires element selection from the game board`,
        selectionName: sel.name,
      };
    }

    if (sel.dependsOn && providedArgs[sel.dependsOn] === undefined) {
      return {
        needed: true,
        reason: `Selection "${sel.name}" depends on "${sel.dependsOn}" which must be selected first`,
        selectionName: sel.name,
      };
    }
  }

  return { needed: false };
}

export function editorRuleRefusal(pick: EnrichedPickMetadata, value: unknown): string | null {
  if (pick.type === 'text') return textPickRefusal(pick, value);
  if (pick.type === 'number') return numberRuleErrors(pick.name, value, pick)[0] ?? null;
  return null;
}
