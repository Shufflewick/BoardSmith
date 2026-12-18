import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { themeCSS } from './theme.js';

// Links the files this check reads, so `vitest run --changed` runs it when only one changes; nothing loads (#1504).
import.meta.glob(['/src/ui/components/{GameHistory,auto-ui/ActionPanel,auto-ui/renderers/{GridBoardRenderer,DeckRenderer,DieRenderer,SpaceRenderer}}.vue', '/src/cli/dev-host/DevHost.vue']);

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

function extractHex(block: string, tokenName: string): string {
  const re = new RegExp(`${tokenName}:\\s*(#[0-9a-fA-F]{3,8})`);
  const match = re.exec(block);
  return match ? match[1] : '';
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

const DARK = {
  bg:        extractHex(DARK_BLOCK, '--bsg-bg'),
  bg2:       extractHex(DARK_BLOCK, '--bsg-bg-2'),
  surface:   extractHex(DARK_BLOCK, '--bsg-surface'),
  surface2:  extractHex(DARK_BLOCK, '--bsg-surface-2'),
  surface3:  extractHex(DARK_BLOCK, '--bsg-surface-3'),
  ink:       extractHex(DARK_BLOCK, '--bsg-ink'),
  ink2:      extractHex(DARK_BLOCK, '--bsg-ink-2'),
  ink3:      extractHex(DARK_BLOCK, '--bsg-ink-3'),
  accent:    extractHex(DARK_BLOCK, '--bsg-accent'),
  accent2:   extractHex(DARK_BLOCK, '--bsg-accent-2'),
  accentInk: extractHex(DARK_BLOCK, '--bsg-accent-ink'),
  ok:        extractHex(DARK_BLOCK, '--bsg-ok'),
  warn:      extractHex(DARK_BLOCK, '--bsg-warn'),
  danger:    extractHex(DARK_BLOCK, '--bsg-danger'),
};

const LIGHT = {
  bg:        extractHex(LIGHT_BLOCK, '--bsg-bg'),
  bg2:       extractHex(LIGHT_BLOCK, '--bsg-bg-2'),
  surface:   extractHex(LIGHT_BLOCK, '--bsg-surface'),
  surface2:  extractHex(LIGHT_BLOCK, '--bsg-surface-2'),
  surface3:  extractHex(LIGHT_BLOCK, '--bsg-surface-3'),
  ink:       extractHex(LIGHT_BLOCK, '--bsg-ink'),
  ink2:      extractHex(LIGHT_BLOCK, '--bsg-ink-2'),
  ink3:      extractHex(LIGHT_BLOCK, '--bsg-ink-3'),
  accent:    extractHex(LIGHT_BLOCK, '--bsg-accent'),
  accent2:   extractHex(LIGHT_BLOCK, '--bsg-accent-2'),
  accentInk: extractHex(LIGHT_BLOCK, '--bsg-accent-ink'),
  ok:        extractHex(LIGHT_BLOCK, '--bsg-ok'),
  warn:      extractHex(LIGHT_BLOCK, '--bsg-warn'),
  danger:    extractHex(LIGHT_BLOCK, '--bsg-danger'),
};

describe('Both-theme WCAG contrast — key surfaces', () => {
  it('parser extracts solid hex for all five dark tokens', () => {
    expect(DARK.bg).toMatch(/^#[0-9a-fA-F]{6}$/);
    expect(DARK.surface).toMatch(/^#[0-9a-fA-F]{6}$/);
    expect(DARK.ink).toMatch(/^#[0-9a-fA-F]{6}$/);
    expect(DARK.accent).toMatch(/^#[0-9a-fA-F]{6}$/);
    expect(DARK.accentInk).toMatch(/^#[0-9a-fA-F]{6}$/);
  });

  it('parser extracts solid hex for all five light tokens', () => {
    expect(LIGHT.bg).toMatch(/^#[0-9a-fA-F]{6}$/);
    expect(LIGHT.surface).toMatch(/^#[0-9a-fA-F]{6}$/);
    expect(LIGHT.ink).toMatch(/^#[0-9a-fA-F]{6}$/);
    expect(LIGHT.accent).toMatch(/^#[0-9a-fA-F]{6}$/);
    expect(LIGHT.accentInk).toMatch(/^#[0-9a-fA-F]{6}$/);
  });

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
        const ratio = contrastRatio(tokens.accent, tokens.accentInk);
        expect(
          ratio,
          `${name}: --bsg-accent ${tokens.accent} vs --bsg-accent-ink ${tokens.accentInk} = ${ratio.toFixed(2)}:1 (need ≥ 4.5:1: primary buttons and info toasts draw small labels on it)`,
        ).toBeGreaterThanOrEqual(4.5);
      });

      for (const status of ['ok', 'warn', 'danger'] as const) {
        it(`status fill (--bsg-${status} / --bsg-accent-ink) ≥ 3:1 contrast`, () => {
          const ratio = contrastRatio(tokens[status], tokens.accentInk);
          expect(
            ratio,
            `${name}: --bsg-${status} ${tokens[status]} vs --bsg-accent-ink ${tokens.accentInk} = ${ratio.toFixed(2)}:1 (need ≥ 3:1)`,
          ).toBeGreaterThanOrEqual(3);
        });
      }
    });
  }

  for (const { name, tokens } of SCHEMES) {
    it(`Toast warning bg (--bsg-warn / --bsg-accent-ink) ≥ 4.5:1 — ${name}`, () => {
      const ratio = contrastRatio(tokens.warn, tokens.accentInk);
      expect(
        ratio,
        `${name}: --bsg-warn ${tokens.warn} vs --bsg-accent-ink ${tokens.accentInk} = ${ratio.toFixed(2)}:1 (need ≥ 4.5:1 for small text)`,
      ).toBeGreaterThanOrEqual(4.5);
    });

    const GROUNDS = { bg: '--bsg-bg', bg2: '--bsg-bg-2', surface: '--bsg-surface', surface2: '--bsg-surface-2', surface3: '--bsg-surface-3' } as const;
    for (const [ink, inkToken] of [['ink2', '--bsg-ink-2'], ['ink3', '--bsg-ink-3'], ['accent', '--bsg-accent'], ['accent2', '--bsg-accent-2']] as const) {
      for (const [ground, groundToken] of Object.entries(GROUNDS) as Array<[keyof typeof GROUNDS, string]>) {
        it(`Small text (${inkToken} / ${groundToken}) ≥ 4.5:1 — ${name}`, () => {
          const ratio = contrastRatio(tokens[ink], tokens[ground]);
          expect(
            ratio,
            `${name}: ${inkToken} ${tokens[ink]} vs ${groundToken} ${tokens[ground]} = ${ratio.toFixed(2)}:1 (need ≥ 4.5:1: the shell draws small labels in it on every ground, such as the log times and the first-turn tip's help link)`,
          ).toBeGreaterThanOrEqual(4.5);
        });
      }
    }
  }

  it('discrimination check: identical-color pair returns contrast < 1.5', () => {
    expect(contrastRatio(DARK.ink, DARK.ink)).toBeLessThan(1.5);
  });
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
