import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { themeCSS } from './theme.js';
import { paintedOver, parseSolidColor, resolve as resolveToken, styleOf, PALETTES } from './theme-contrast.test-helper.js';
import { contrastRatio as rgbContrastRatio } from './utils/color-contrast.js';

// Links the files this check reads, so `vitest run --changed` runs it when only one changes; nothing loads (#1504).
const VUE_FILES = Object.keys(import.meta.glob('/src/**/*.vue'));

const __dir = dirname(fileURLToPath(import.meta.url));

function extractBlock(css: string, selector: string): string {
  const idx = css.indexOf(selector);
  if (idx === -1) return '';
  const openBrace = css.indexOf('{', idx);
  if (openBrace === -1) return '';

  let depth = 1;
  let i = openBrace + 1;
  while (i < css.length && depth > 0) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}') depth--;
    i++;
  }
  return css.slice(openBrace + 1, i - 1);
}

function extractTokens(block: string): Record<string, string> {
  return Object.fromEntries([...block.matchAll(/--bsg-([\w-]+):\s*(#[0-9a-fA-F]{6})\b/g)].map((m) => [m[1], m[2]]));
}

function toLinear(channel: number): number {
  const srgb = channel / 255;
  return srgb <= 0.03928
    ? srgb / 12.92
    : Math.pow((srgb + 0.055) / 1.055, 2.4);
}

function relativeLuminance(hex: string): number {
  const full = hex.length === 4
    ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`
    : hex;
  const r = parseInt(full.slice(1, 3), 16);
  const g = parseInt(full.slice(3, 5), 16);
  const b = parseInt(full.slice(5, 7), 16);
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

const DARK_BLOCK = extractBlock(themeCSS, ':root {');
const LIGHT_BLOCK = extractBlock(themeCSS, 'html[data-theme="light"] {');

const GROUNDS = ['bg', 'bg-2', 'surface', 'surface-2', 'surface-3'] as const;

const DARK = extractTokens(DARK_BLOCK);
const LIGHT = extractTokens(LIGHT_BLOCK);

describe('Both-theme WCAG contrast — key surfaces', () => {
  const CHECKED = [...GROUNDS, 'ink', 'ink-2', 'ink-3', 'accent', 'accent-2', 'accent-ink', 'ok', 'warn', 'danger', 'away'];
  for (const [name, tokens] of [['dark', DARK], ['light', LIGHT]] as const) {
    it(`parser reads a six-digit hex for every checked token — ${name}`, () => {
      const unread = CHECKED.filter((token) => !/^#[0-9a-fA-F]{6}$/.test(tokens[token] ?? ''));
      expect(unread, `${name}: write these tokens in theme.ts as six-digit hex so their contrast can be checked: ${unread.map((t) => `--bsg-${t}`).join(', ')}`).toEqual([]);
    });
  }

  const SCHEMES: Array<{ name: 'dark' | 'light'; tokens: typeof DARK }> = [
    { name: 'dark', tokens: DARK },
    { name: 'light', tokens: LIGHT },
  ];

  for (const { name, tokens } of SCHEMES) {
    describe(`scheme: ${name}`, () => {
      it('app background (--bsg-bg / --bsg-ink) ≥ 4.5:1 contrast', () => {
        const ratio = contrastRatio(tokens.bg, tokens.ink);
        expect(
          ratio,
          `${name}: --bsg-bg ${tokens.bg} vs --bsg-ink ${tokens.ink} = ${ratio.toFixed(2)}:1 (need ≥ 4.5:1)`,
        ).toBeGreaterThanOrEqual(4.5);
      });

      it('board/sidebar surface (--bsg-surface / --bsg-ink) ≥ 4.5:1 contrast', () => {
        const ratio = contrastRatio(tokens.surface, tokens.ink);
        expect(
          ratio,
          `${name}: --bsg-surface ${tokens.surface} vs --bsg-ink ${tokens.ink} = ${ratio.toFixed(2)}:1 (need ≥ 4.5:1)`,
        ).toBeGreaterThanOrEqual(4.5);
      });

      it('Primary button and info toast label (--bsg-accent / --bsg-accent-ink) ≥ 4.5:1 contrast', () => {
        const ratio = contrastRatio(tokens.accent, tokens['accent-ink']);
        expect(
          ratio,
          `${name}: --bsg-accent ${tokens.accent} vs --bsg-accent-ink ${tokens['accent-ink']} = ${ratio.toFixed(2)}:1 (need ≥ 4.5:1: primary buttons and info toasts draw small labels on it)`,
        ).toBeGreaterThanOrEqual(4.5);
      });

      for (const status of ['ok', 'warn', 'danger'] as const) {
        it(`status fill (--bsg-${status} / --bsg-accent-ink) ≥ 3:1 contrast`, () => {
          const ratio = contrastRatio(tokens[status], tokens['accent-ink']);
          expect(
            ratio,
            `${name}: --bsg-${status} ${tokens[status]} vs --bsg-accent-ink ${tokens['accent-ink']} = ${ratio.toFixed(2)}:1 (need ≥ 3:1)`,
          ).toBeGreaterThanOrEqual(3);
        });
      }
    });
  }

  for (const { name, tokens } of SCHEMES) {
    it(`Toast warning bg (--bsg-warn / --bsg-accent-ink) ≥ 4.5:1 — ${name}`, () => {
      const ratio = contrastRatio(tokens.warn, tokens['accent-ink']);
      expect(
        ratio,
        `${name}: --bsg-warn ${tokens.warn} vs --bsg-accent-ink ${tokens['accent-ink']} = ${ratio.toFixed(2)}:1 (need ≥ 4.5:1 for small text)`,
      ).toBeGreaterThanOrEqual(4.5);
    });

    for (const ink of ['ink-2', 'ink-3', 'accent', 'accent-2', 'ok', 'warn', 'danger', 'away']) {
      for (const ground of GROUNDS) {
        it(`Small text (--bsg-${ink} / --bsg-${ground}) ≥ 4.5:1 — ${name}`, () => {
          const ratio = contrastRatio(tokens[ink], tokens[ground]);
          expect(
            ratio,
            `${name}: --bsg-${ink} ${tokens[ink]} vs --bsg-${ground} ${tokens[ground]} = ${ratio.toFixed(2)}:1 (need ≥ 4.5:1: the shell draws small labels in it on every ground, such as the log times, error messages and debug panel status labels)`,
          ).toBeGreaterThanOrEqual(4.5);
        });
      }
    }
  }

  it('discrimination check: identical-color pair returns contrast < 1.5', () => {
    expect(contrastRatio(DARK.ink, DARK.ink)).toBeLessThan(1.5);
  });
});

describe('Labels drawn on a tinted background clear 4.5:1 on every ground', () => {
  const STATUS_TEXT = /^var\(--bsg-(?:ok|warn|danger|away)\)$/;
  // A label is checked on a tint its own rule paints; a status-coloured one also on a tint painted by a rule its selector extends (`.panel .label`, `.panel__label`).
  // Other inks are left out of that inference, since a solid panel between label and tint (UnsupportedTopologyPanel's dev aside) cannot be seen from selectors.
  const rules = VUE_FILES.flatMap((file) => {
    const css = styleOf(resolve(__dir, '../..', `.${file}`));
    // A component-local property such as DecksTab's --deck-notice is checked with every value the file gives it.
    const local = [...css.matchAll(/(--(?!bsg-)[\w-]+)\s*:\s*([^;]+);/g)];
    const parsed = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({
      selectors: selector.split(',').map((one) => one.trim().replace(/\s+/g, ' ')),
      tint: /background(?:-color)?\s*:\s*(color-mix\([^;]*,\s*transparent\s*\))/.exec(body)?.[1],
      color: /(?:^|[;\s])color\s*:\s*([^;]+?)\s*(?:!important\s*)?;/.exec(body)?.[1],
    }));
    return parsed.flatMap(({ selectors: grounds, tint }) =>
      !tint ? [] : grounds.flatMap((ground) =>
        parsed.flatMap(({ selectors: labels, color }) =>
          !color ? [] : labels
            .filter((label) => label === ground || (STATUS_TEXT.test(color) && (label.startsWith(`${ground} `) || label.startsWith(`${ground}__`))))
            .flatMap((label) => {
              const where = `${file.slice(1)} ${label === ground ? label : `${label} on ${ground}`}`;
              const variants = local.filter(([, name]) => tint.includes(`var(${name})`));
              return variants.length === 0
                ? [{ where, background: tint, color }]
                : variants.map(([, name, value]) => ({ where: `${where} (${name}: ${value.trim()})`, background: tint.replace(`var(${name})`, value.trim()), color }));
            }),
        ),
      ),
    );
  });

  it('finds the tinted labels it checks', () => {
    expect(rules.length).toBeGreaterThan(0);
  });

  for (const { where, background, color } of rules) {
    for (const { name, palette } of PALETTES) {
      it(`${where} — ${name}`, () => {
        const ink = parseSolidColor(resolveToken(color, palette));
        for (const ground of GROUNDS) {
          const ratio = rgbContrastRatio(ink, paintedOver(background, parseSolidColor(resolveToken(`var(--bsg-${ground})`, palette)), palette));
          expect(
            ratio,
            `${where} (${name}): its ${color} label draws ${ratio.toFixed(2)}:1 on ${background} over --bsg-${ground} (need >= 4.5:1 for small text). Draw it in --bsg-ink and let the tint and border show the status.`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      });
    }
  }
});

describe('Atomic-pairing source guard — key-surface components', () => {
  const KEY_SURFACES = [
    {
      label: 'ActionPanel.vue (Action Panel)',
      file: resolve(__dir, 'components/auto-ui/ActionPanel.vue'),
    },
    {
      label: 'GameHistory.vue (sidebar log)',
      file: resolve(__dir, 'components/GameHistory.vue'),
    },
    {
      label: 'GridBoardRenderer.vue (board)',
      file: resolve(__dir, 'components/auto-ui/renderers/GridBoardRenderer.vue'),
    },
    {
      label: 'DevHost.vue (dev chrome)',
      file: resolve(__dir, '../cli/dev-host/DevHost.vue'),
    },
  ] as const;

  for (const { label, file } of KEY_SURFACES) {
    describe(label, () => {
      const content = readFileSync(file, 'utf-8');

      // Only the <style> block, so string literals and ids in <script> give no false positives.
      const styleMatch = content.match(/<style[^>]*>([\s\S]*?)<\/style>/);
      const styleContent = styleMatch ? styleMatch[1] : '';

      it('has no raw hex color literals in <style>', () => {
        const hexLiterals = styleContent.match(/#[0-9a-fA-F]{3,8}/g) ?? [];
        expect(
          hexLiterals,
          `Found raw hex in <style>: ${hexLiterals.join(', ')}`,
        ).toHaveLength(0);
      });

      it('references at least one ink token (var(--bsg-ink) or var(--bsg-accent-ink))', () => {
        expect(content).toMatch(/var\(--bsg-(ink|accent-ink)/);
      });

      it('references at least one surface/bg/accent background token', () => {
        expect(content).toMatch(/var\(--bsg-(bg|surface|accent)\b/);
      });
    });
  }
});

describe('Selected-state label legibility — solid-accent-fill renderers', () => {
  const SELECTED_FILL_RENDERERS = [
    { label: 'DeckRenderer.vue', file: resolve(__dir, 'components/auto-ui/renderers/DeckRenderer.vue') },
    { label: 'DieRenderer.vue', file: resolve(__dir, 'components/auto-ui/renderers/DieRenderer.vue') },
    { label: 'SpaceRenderer.vue', file: resolve(__dir, 'components/auto-ui/renderers/SpaceRenderer.vue') },
  ] as const;

  for (const { label, file } of SELECTED_FILL_RENDERERS) {
    it(`${label} pins its selected-state label ink to --bsg-accent-ink`, () => {
      const content = readFileSync(file, 'utf-8');
      const styleMatch = content.match(/<style[^>]*>([\s\S]*?)<\/style>/);
      const styleContent = styleMatch ? styleMatch[1] : '';
      const re = /is-(?:board-)?selected\s+\.[\w-]*(?:label|count)[\s\S]*?color:\s*var\(--bsg-accent-ink\)/;
      expect(
        re.test(styleContent),
        `${label}: expected a "...is-[board-]selected .*-label { color: var(--bsg-accent-ink) }" rule so the label stays legible on the solid accent fill`,
      ).toBe(true);
    });
  }
});
