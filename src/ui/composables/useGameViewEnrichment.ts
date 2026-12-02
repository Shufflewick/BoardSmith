import type { Ref } from 'vue';
import type { GameViewElement } from '../types.js';
import type { EnrichedValidElement, EnrichedPickMetadata } from './useActionControllerTypes.js';

export function createEnrichment(
  gameView: Ref<GameViewElement | null | undefined> | undefined,
) {
  const warnedMissingElements = new Set<number>();
  let indexedRoot: GameViewElement | null | undefined;
  let elementIndex = new Map<number, GameViewElement>();

  function buildElementIndex(root: GameViewElement | null | undefined): Map<number, GameViewElement> {
    if (!root) return new Map<number, GameViewElement>();
    if (root === indexedRoot) return elementIndex;

    const index = new Map<number, GameViewElement>();
    const stack: GameViewElement[] = [root];
    while (stack.length > 0) {
      const element = stack.pop()!;
      index.set(element.id, element);
      if (element.children?.length) {
        for (const child of element.children) {
          stack.push(child);
        }
      }
    }

    indexedRoot = root;
    elementIndex = index;
    return elementIndex;
  }

  function enrichElementsList(elements: EnrichedValidElement[]): EnrichedValidElement[] {
    const root = gameView?.value;
    if (!root) return elements;
    const index = buildElementIndex(root);

    return elements.map(ve => {
      const element = index.get(ve.id);

      if (!element && !warnedMissingElements.has(ve.id)) {
        warnedMissingElements.add(ve.id);
        console.warn(
          `[actionController] Element ${ve.id} (${ve.display}) not found in gameView. ` +
          `This can happen if the element was removed after selection metadata was built.`
        );
      }

      return { ...ve, element };
    });
  }

  function enrichValidElements(sel: EnrichedPickMetadata): EnrichedPickMetadata {
    if (!gameView?.value) return sel;

    if (!sel.validElements) return sel;

    const enrichedElements = enrichElementsList(sel.validElements);

    return {
      ...sel,
      validElements: enrichedElements,
    };
  }

  return {
    enrichElementsList,
    enrichValidElements,
  };
}
