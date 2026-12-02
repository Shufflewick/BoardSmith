import type { ChoiceWithRefs, EnrichedValidElement } from '../../composables/useActionControllerTypes.js';
import { choiceBoardTarget } from '../../composables/actionControllerHelpers.js';
import { boardRefKey, type ElementRef } from '../../composables/useBoardInteraction.js';
import { MAX_FLAT_CHOICE_CANDIDATES } from '../../../engine/element/action-metadata.js';

// Partition, never filter: a notation-anchored choice dropped from the panel is a dead end for keyboard users.
export function splitAnchoredChoices(
  choices: ChoiceWithRefs[],
  pickType: string | undefined
): { primary: ChoiceWithRefs[]; anchored: ChoiceWithRefs[] } {
  if (pickType !== 'choice') return { primary: choices, anchored: [] };

  const isNotationAnchored = (c: ChoiceWithRefs): boolean =>
    (c.refs ?? []).some(r => r.ref.notation !== undefined);

  const primary: ChoiceWithRefs[] = [];
  const anchored: ChoiceWithRefs[] = [];
  for (const c of choices) {
    if (isNotationAnchored(c)) {
      anchored.push(c);
    } else {
      primary.push(c);
    }
  }
  return { primary, anchored };
}

// Only when the board offers every candidate: one it does not offer would be reachable from neither surface (#1644).
export function shouldDeferElementPickToBoard(
  pickType: string | undefined,
  validElements: EnrichedValidElement[],
  offered: (ref: ElementRef) => boolean,
  threshold: number = MAX_FLAT_CHOICE_CANDIDATES,
): boolean {
  if (pickType !== 'element' && pickType !== 'elements') return false;
  if (validElements.length <= threshold) return false;
  return validElements.every((e) => (e.refs ?? []).some(({ ref }) => offered(ref)));
}

// No two candidates may share a target: the board finds the first candidate on an element, so the second is unreachable.
export function shouldDeferChoicePickToBoard(
  choices: ChoiceWithRefs[],
  offered: (ref: ElementRef) => boolean,
  threshold: number = MAX_FLAT_CHOICE_CANDIDATES,
): boolean {
  if (choices.length <= threshold) return false;
  const targets = new Set<string>();
  for (const choice of choices) {
    const target = choiceBoardTarget(choice);
    const key = target && boardRefKey(target);
    if (key === undefined || key.kind === 'name' || targets.has(key.key) || !offered(target!)) return false;
    targets.add(key.key);
  }
  return true;
}

export function textLengthHint(rules: {
  minLength?: number;
  maxLength?: number;
}): string | undefined {
  const { minLength, maxLength } = rules;
  if (minLength !== undefined && maxLength !== undefined) {
    return `${minLength} to ${maxLength} characters`;
  }
  if (maxLength !== undefined) return `up to ${maxLength} characters`;
  if (minLength !== undefined) return `at least ${minLength} characters`;
  return undefined;
}

export function numberRangeHint(rules: {
  min?: number;
  max?: number;
  integer?: boolean;
}): string | undefined {
  const { min, max, integer } = rules;
  const range =
    min !== undefined && max !== undefined ? `${min} to ${max}`
    : max !== undefined ? `up to ${max}`
    : min !== undefined ? `at least ${min}`
    : undefined;
  if (range === undefined) return integer ? 'whole numbers' : undefined;
  return integer ? `${range}, whole numbers` : range;
}
