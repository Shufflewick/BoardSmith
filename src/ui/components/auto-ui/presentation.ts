import type { Component } from 'vue';
import { isHiddenPlaceholder } from '../../../engine/element/hidden-placeholder.js';

interface ElementForPresentation {
  name?: string;
  className: string;
  attributes?: Record<string, unknown>;
}

export interface PresentationEntry {
  /** URL for the element's face image. Ignored for a hidden placeholder. */
  image?: string;
  /** Override display label. Safe to show on hidden elements (generic, not identity-bearing). */
  label?: string;
  /** Stats block to display. Ignored for a hidden placeholder. */
  stats?: Record<string, unknown>;
  /** Custom Vue component for full render override. Author's responsibility for hidden safety. */
  render?: Component;
}

export interface PresentationOverlay {
  /** Keyed by element.className. Middle precedence. */
  byClass?: Record<string, PresentationEntry>;
  /** Keyed by element.name. Highest precedence. */
  byName?: Record<string, PresentationEntry>;
  /** Keyed by attribute key → attribute value → entry. Lowest precedence. */
  byAttribute?: Record<string, Record<string, PresentationEntry>>;
}

/**
 * Resolve the presentation entry for a given element.
 *
 * Precedence: byName > byClass > byAttribute (first match wins, no field merging).
 * Returns null when overlay is undefined or no key matches.
 *
 * When the element is a hidden placeholder (`isHiddenPlaceholder`), strips `image`
 * and `stats` from the resolved entry and keeps only `label` and `render`, so the
 * overlay cannot re-introduce face images or stat values the player's view redacted.
 *
 * Renderers must route through this function and never index overlay maps directly,
 * which would bypass the hidden-placeholder guard.
 */
export function resolvePresentation(
  element: ElementForPresentation,
  overlay: PresentationOverlay | undefined,
): PresentationEntry | null {
  if (!overlay) return null;

  let entry: PresentationEntry | null = null;

  if (element.name && overlay.byName?.[element.name]) {
    entry = overlay.byName[element.name];
  } else if (overlay.byClass?.[element.className]) {
    entry = overlay.byClass[element.className];
  } else if (overlay.byAttribute) {
    for (const [attrKey, valueMap] of Object.entries(overlay.byAttribute)) {
      const attrVal = String(element.attributes?.[attrKey] ?? '');
      if (valueMap[attrVal]) {
        entry = valueMap[attrVal];
        break;
      }
    }
  }

  if (!entry) return null;

  // image and stats could reveal a hidden card's identity; label is generic and render is the author's responsibility.
  if (isHiddenPlaceholder(element)) {
    return { label: entry.label, render: entry.render };
  }

  return entry;
}
