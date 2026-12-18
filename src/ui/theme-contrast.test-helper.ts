import { readFileSync } from 'node:fs';
import { themeCSS } from './theme.js';
import { composite, parseColor, type Rgb } from './utils/color-contrast.js';

export function parseSolidColor(value: string): Rgb {
  const { r, g, b, a } = parseColor(value);
  if (a < 1) {
    throw new Error(
      `Cannot read "${value}" as a solid colour. A control whose contrast is claimed must name a solid token for its ground and its ink so the pair can be measured.`,
    );
  }
  return { r, g, b };
}

type Palette = Record<string, string>;

function parseTokenBlock(css: string, selector: string): Palette {
  const idx = css.indexOf(selector);
  if (idx === -1) return {};
  const open = css.indexOf('{', idx);
  let depth = 1;
  let i = open + 1;
  while (i < css.length && depth > 0) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}') depth--;
    i++;
  }
  const body = css.slice(open + 1, i - 1);
  const tokens: Palette = {};
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    tokens[m[1]] = m[2].trim();
  }
  return tokens;
}

export const ROOT_TOKENS = parseTokenBlock(themeCSS, ':root {');
const LIGHT_TOKENS = parseTokenBlock(themeCSS, 'html[data-theme="light"] {');

const DARK_PALETTE: Palette = ROOT_TOKENS;
const LIGHT_PALETTE: Palette = { ...ROOT_TOKENS, ...LIGHT_TOKENS };

const OVERRIDE_PALETTE: Palette = {
  ...ROOT_TOKENS,
  '--bsg-bg': '#0d0b09',
  '--bsg-accent': '#d99a2b',
  '--bsg-accent-ink': '#0d0b09',
};

export const PALETTES: ReadonlyArray<{ name: string; palette: Palette }> = [
  { name: 'default dark', palette: DARK_PALETTE },
  { name: 'default light', palette: LIGHT_PALETTE },
  { name: 'overridden accent (issue #259)', palette: OVERRIDE_PALETTE },
];

export function resolve(value: string, palette: Palette, seen = new Set<string>()): string {
  const varMatch = /^var\(\s*(--[\w-]+)\s*(?:,\s*([^)]+))?\)$/.exec(value.trim());
  if (!varMatch) return value.trim();
  const [, name, fallback] = varMatch;
  if (seen.has(name)) {
    throw new Error(`Token ${name} resolves to itself. Break the cycle in theme.ts.`);
  }
  seen.add(name);
  const next = palette[name] ?? fallback;
  if (next === undefined) {
    throw new Error(
      `Token ${name} is used by a shipped rule but is not defined in theme.ts. Define it there so every palette carries a value for it.`,
    );
  }
  return resolve(next, palette, seen);
}

export function paintedOver(value: string, backdrop: Rgb, palette: Palette): Rgb {
  const resolved = resolve(value, palette);
  const tint = /^color-mix\(\s*in srgb\s*,\s*(.+?)\s+([\d.]+)%\s*,\s*transparent\s*\)$/.exec(resolved);
  if (!tint) return parseSolidColor(resolved);
  return composite({ ...parseSolidColor(resolve(tint[1], palette)), a: Number(tint[2]) / 100 }, backdrop);
}

export function styleOf(file: string): string {
  const content = readFileSync(file, 'utf-8');
  return [...content.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)]
    .map((m) => m[1])
    .join('\n')
    // Comments carry braces and prose; stripping them keeps selector matching honest.
    .replace(/\/\*[\s\S]*?\*\//g, '');
}

export function ruleBody(css: string, selector: string): Record<string, string> {
  const decls: Record<string, string> = {};
  let found = false;
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = m[1]
      .split(',')
      .map((s) => s.trim().replace(/\s+/g, ' '))
      .filter(Boolean);
    if (!selectors.includes(selector)) continue;
    found = true;
    for (const d of m[2].matchAll(/([\w-]+)\s*:\s*([^;]+);/g)) {
      decls[d[1]] = d[2].replace(/!important/, '').trim();
    }
  }
  if (!found) {
    throw new Error(
      `No rule "${selector}" found. Update the test's control list when a selector is renamed.`,
    );
  }
  return decls;
}
