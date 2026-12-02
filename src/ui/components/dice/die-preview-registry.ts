// Must import nothing (never Die3D.vue or three): that is the only thing that keeps three.js out of games without dice.
import type { Component } from 'vue';

let diePreviewComponent: Component | null = null;

// One string so DieRenderer's and the zoom preview's warnings cannot drift apart (#599); it completes a sentence.
export const ADD_DICE_SUPPORT_ADVICE =
  "add `import 'boardsmith/ui/dice';` to src/ui/uis.ts: "
  + 'that import registers the 3D die (and opts this game into shipping three.js).';

export function setDiePreviewComponent(component: Component): void {
  diePreviewComponent = component;
}

/**
 * The registered die renderer, or null when this bundle contains no dice support.
 * Callers must handle null: it is the normal state for a game without dice.
 */
export function getDiePreviewComponent(): Component | null {
  return diePreviewComponent;
}
