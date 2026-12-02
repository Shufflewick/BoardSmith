import type { Component } from 'vue';
import type { GameElement } from './auto-ui-helpers.js';

export interface RendererEntry {
  /** Return -1 if this renderer does not apply; return a positive integer priority otherwise. */
  test: (element: GameElement) => number;
  /** The Vue component to render for matching elements. */
  component: Component;
}

const registry: RendererEntry[] = [];

/**
 * Register a renderer entry in the global auto-UI registry.
 *
 * Built-in renderers register at priority 1–10.
 * Consumer overrides register at 100+ to upgrade auto-UI in place.
 */
export function registerRenderer(entry: RendererEntry): void {
  registry.push(entry);
}

/**
 * Resolve the highest-priority registered component for the given element.
 *
 * Returns null when:
 * - The registry is empty, or
 * - All entries return -1 (or throw) for this element.
 *
 * A test() that throws is treated as -1 and logged via console.warn.
 * It never breaks dispatch for other elements.
 */
export function resolveRenderer(element: GameElement): Component | null {
  let bestPriority = -1;
  let bestComponent: Component | null = null;

  for (const entry of registry) {
    let priority: number;
    try {
      priority = entry.test(element);
    } catch (err) {
      console.warn(
        '[renderer-registry] A registered renderer test() threw an error and was skipped.',
        err,
      );
      priority = -1;
    }

    if (priority > bestPriority) {
      bestPriority = priority;
      bestComponent = entry.component;
    }
  }

  return bestComponent;
}
