import type { AnnotationTarget } from '../../../engine/tutorial/types.js';
import { escapeCssString } from '../../utils/css-string.js';

// One shared empty list: a fresh [] would change the overlay's computed and rerun its measuring on every push (#748).
export const NOTHING_TO_SHOW: readonly never[] = Object.freeze([]);

// Precedence id > notation > name must match matchesRef in useBoardInteraction; never query an empty result.
export function buildSelector(target: AnnotationTarget): string {
  switch (target.kind) {
    case 'element': {
      const { ref: elRef } = target;
      if (elRef.id !== undefined) {
        return `[data-bs-el-id="${escapeCssString(String(elRef.id))}"]`;
      }
      if (elRef.notation !== undefined) {
        return `[data-bs-el-notation="${escapeCssString(elRef.notation)}"]`;
      }
      if (elRef.name !== undefined) {
        return `[data-bs-el-name="${escapeCssString(elRef.name)}"]`;
      }
      return '';
    }
    case 'action':
      return `[data-bs-action="${escapeCssString(target.actionName)}"]`;
    case 'panel':
      return '[data-bs-panel]';
  }
}

export function findAnchor(target: AnnotationTarget): Element | null {
  const selector = buildSelector(target);
  const found = selector ? document.querySelector(selector) : null;
  // A folded action is hidden while its fold is shut (#1638), so its row is what the player can see.
  const toggle = found?.closest('[data-bs-unavailable-list]')?.parentElement?.querySelector('[data-bs-unavailable-toggle]');
  return toggle?.getAttribute('aria-expanded') === 'false' ? toggle : found;
}
