import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseSolidColor, resolve, ruleBody, PALETTES } from './theme-contrast.test-helper.js';
import { contrastRatio } from './utils/color-contrast.js';

// Links the file this check reads, so `vitest run --changed` runs it when only that changes; nothing loads (#1504).
import.meta.glob('/src/stepped/ui/controls.css');

const css = readFileSync(new URL('../stepped/ui/controls.css', import.meta.url), 'utf-8').replace(/\/\*[\s\S]*?\*\//g, '');
const RING = '.bs-stepped-panel button.bs-stepped-panel__destructive';
const PLATE = ".bs-stepped-panel button.bs-stepped-panel__destructive:not([aria-disabled='true'])";
const FOCUS = '.bs-stepped-panel button.bs-stepped-panel__destructive:focus-visible';

describe("the Action Panel's destructive move", () => {
  it('draws a ring, so it stands apart without colour', () => {
    expect(ruleBody(css, RING).outline, `"${RING}" must draw an outline: a player who cannot tell the hues apart still sees the ring.`).toBeDefined();
  });

  it('is painted from its own token pair, never --bsg-danger or --bsg-warn, which a theme may point anywhere', () => {
    const { color, background } = ruleBody(css, PLATE);
    expect([color, background]).toEqual(['var(--bsg-destructive-ink)', 'var(--bsg-destructive-surface)']);
  });

  it('swaps its ink and plate under a pointing mouse, keeping the measured pair', () => {
    const { color, background } = ruleBody(css, `${PLATE}:hover`);
    expect([color, background]).toEqual(['var(--bsg-destructive-surface)', 'var(--bsg-destructive-ink)']);
  });

  it("draws focus in the button's own ink, which its plate is measured against, not the accent, which may match the plate", () => {
    expect(ruleBody(css, FOCUS).outline).toMatch(/ currentColor$/);
  });

  for (const { name, palette } of PALETTES) {
    it(`reads at 4.5:1 or more on its plate, ${name}`, () => {
      const ratio = contrastRatio(parseSolidColor(resolve('var(--bsg-destructive-surface)', palette)), parseSolidColor(resolve('var(--bsg-destructive-ink)', palette)));
      expect(ratio, `${name}: destructive ink on destructive surface is ${ratio.toFixed(2)}:1 (need 4.5:1)`).toBeGreaterThanOrEqual(4.5);
    });
  }
});
