import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { dirname, resolve as resolvePath } from 'node:path';
import {
  parseSolidColor,
  resolve,
  ruleBody,
  styleOf,
  ROOT_TOKENS,
  PALETTES,
} from './theme-contrast.test-helper.js';
import { contrastRatio } from './utils/color-contrast.js';

// Links the files this check reads, so `vitest run --changed` runs it when only one changes; nothing loads (#1504).
import.meta.glob('/src/ui/components/auto-ui/ActionPanel.vue');

const __dir = dirname(fileURLToPath(import.meta.url));

const PANEL = resolvePath(__dir, 'components/auto-ui/ActionPanel.vue');
const DESTRUCTIVE = '.action-btn.destructive';

describe('The destructive action button is measurable (#268)', () => {
  const css = styleOf(PANEL);

  it('theme.ts defines a dedicated destructive ground token and ink token', () => {
    expect(
      ROOT_TOKENS['--bsg-destructive-surface'],
      'theme.ts must define --bsg-destructive-surface so a destructive verb has a named ground of its own',
    ).toBeDefined();
    expect(
      ROOT_TOKENS['--bsg-destructive-ink'],
      'theme.ts must define --bsg-destructive-ink so a destructive label has a named ink of its own',
    ).toBeDefined();
  });

  it('does not resolve its emphasis through --bsg-danger or --bsg-warn', () => {
    // Game themes remap --bsg-danger and --bsg-warn freely, so destructive emphasis riding them would vanish.
    for (const token of ['--bsg-danger', '--bsg-warn']) {
      expect(
        ROOT_TOKENS['--bsg-destructive-surface'],
        `--bsg-destructive-surface must not resolve through ${token}: a game that remaps it would silently lose the warning.`,
      ).not.toContain(token);
      expect(
        ROOT_TOKENS['--bsg-destructive-ink'],
        `--bsg-destructive-ink must not resolve through ${token}: a game that remaps it would silently lose the warning.`,
      ).not.toContain(token);
    }
  });

  it('is not dimmed by an opacity multiplier or a filter', () => {
    const decls = ruleBody(css, DESTRUCTIVE);
    expect(
      decls.opacity,
      `"${DESTRUCTIVE}" sets opacity: ${decls.opacity}. A multiplier composites the label against its own ground at a ratio no token names.`,
    ).toBeUndefined();
    expect(
      decls.filter,
      `"${DESTRUCTIVE}" sets filter: ${decls.filter}. A filter moves the painted colours away from the tokens that were measured.`,
    ).toBeUndefined();
  });

  it('carries the emphasis in more than colour', () => {
    const decls = ruleBody(css, DESTRUCTIVE);
    expect(
      decls.outline,
      `"${DESTRUCTIVE}" must draw a ring so the emphasis survives a player who cannot tell the hues apart.`,
    ).toBeDefined();
  });

  for (const { name, palette } of PALETTES) {
    it(`label clears 4.5:1 against its own ground — ${name}`, () => {
      const decls = ruleBody(css, DESTRUCTIVE);
      const ground = parseSolidColor(resolve(decls.background, palette));
      const ink = parseSolidColor(resolve(decls.color, palette));
      const ratio = contrastRatio(ground, ink);
      expect(
        ratio,
        `${name}: destructive label resolves to ${ratio.toFixed(2)}:1 against its own ground (need >= 4.5:1)`,
      ).toBeGreaterThanOrEqual(4.5);
    });
  }

  for (const { name, palette } of PALETTES) {
    it(`the ring clears 3:1 against the button it encloses — ${name}`, () => {
      const decls = ruleBody(css, DESTRUCTIVE);
      const ground = parseSolidColor(resolve(decls.background, palette));
      const ring = parseSolidColor(resolve(decls['outline-color'] ?? decls.color, palette));
      const ratio = contrastRatio(ground, ring);
      expect(
        ratio,
        `${name}: destructive ring = ${ratio.toFixed(2)}:1 against its button (need >= 3:1)`,
      ).toBeGreaterThanOrEqual(3);
    });

    it(`is painted from a different plate than an ordinary verb, under every palette — ${name}`, () => {
      // Not a luminance ratio: the dark accent and destructive plate are both bright; the ring carries greyscale.
      const destructive = resolve(ruleBody(css, DESTRUCTIVE).background, palette);
      const ordinary = resolve(ruleBody(css, '.action-btn').background, palette);
      expect(
        destructive,
        `${name}: the destructive plate resolves to the same colour as the ordinary accent plate (${destructive}), so the emphasis is invisible.`,
      ).not.toBe(ordinary);
    });
  }
});
