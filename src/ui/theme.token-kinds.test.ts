import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { themeCSS } from './theme.js';

// Links the files this check reads, so `vitest run --changed` runs it when only one changes; nothing loads (#1504).
import.meta.glob(['/{src,docs}/**/*.{vue,ts,md,css}', '!**/*.test.ts']);

type Kind = 'colour' | 'length' | 'shadow' | 'other';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const COLOUR_VALUE =
  /^(#[0-9a-f]{3,8}|rgba?\(.*\)|hsla?\(.*\)|color-mix\(.*\)|transparent|currentcolor|white|black)$/i;
const LENGTH_VALUE = /^(-?\d*\.?\d+(px|rem|em|vh|vw|%)|0|calc\(.*\)|min\(.*\)|max\(.*\)|clamp\(.*\))$/i;
const SHADOW_VALUE = /^(inset\s+)?(-?\d*\.?\d+(px|rem|em)?\s+){2,4}(#|var\(|rgba?\(|hsla?\(|color-mix\()/i;

const COLOUR_PROPS = new Set([
  'color', 'background', 'background-color', 'fill', 'stroke', 'border-color',
  'outline-color', 'caret-color', 'accent-color', 'text-decoration-color',
  'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
  'stop-color', 'column-rule-color',
]);

const LENGTH_PROPS = new Set([
  'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height',
  'inline-size', 'block-size', 'flex-basis', 'gap', 'row-gap', 'column-gap',
  'top', 'right', 'bottom', 'left', 'inset', 'font-size', 'border-radius',
  'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'padding-inline', 'padding-block', 'margin', 'margin-top', 'margin-right',
  'margin-bottom', 'margin-left', 'margin-inline', 'margin-block',
  'grid-auto-rows', 'grid-auto-columns', 'border-width', 'outline-width',
  'outline-offset', 'stroke-width', 'letter-spacing', 'text-indent',
]);

const SHADOW_PROPS = new Set(['box-shadow', 'text-shadow']);

function kebab(prop: string): string {
  return prop.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

function themeDefinitions(): Map<string, string[]> {
  const defs = new Map<string, string[]>();
  for (const m of themeCSS.matchAll(/(--bsg-[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    const values = defs.get(m[1]!) ?? [];
    values.push(m[2]!.replace(/\/\*.*?\*\//g, '').trim());
    defs.set(m[1]!, values);
  }
  return defs;
}

function kindOfValue(value: string, defs: Map<string, string[]>, seen = new Set<string>()): Kind {
  if (COLOUR_VALUE.test(value)) return 'colour';
  if (LENGTH_VALUE.test(value)) return 'length';
  if (SHADOW_VALUE.test(value)) return 'shadow';
  const alias = /^var\((--bsg-[a-z0-9-]+)\)$/.exec(value);
  if (alias && !seen.has(alias[1]!)) {
    seen.add(alias[1]!);
    const target = defs.get(alias[1]!);
    if (target) return kindOfValue(target[0]!, defs, seen);
  }
  return 'other';
}

function sourceFiles(): string[] {
  const out: string[] = [];
  for (const root of ['src', 'docs']) {
    for (const entry of readdirSync(join(REPO, root), { recursive: true, encoding: 'utf8' })) {
      if (entry.split(/[\\/]/).includes('node_modules')) continue;
      if (/\.test\.ts$/.test(entry)) continue;
      if (/\.(vue|ts|md|css)$/.test(entry)) out.push(join(REPO, root, entry));
    }
  }
  return out;
}

interface Use { token: string; kind: Kind; where: string }

const GRADIENT = /gradient\(([^)]*(?:\([^)]*\)[^)]*)*)\)/g;
const DROP_SHADOW = /drop-shadow\(([^)]*(?:\([^)]*\)[^)]*)*)\)/g;
const VAR_REF = /var\((--[a-z0-9-]+)\)/g;

interface Decl { prop: string; value: string }

function declarationsIn(text: string): Decl[] {
  return [...text.matchAll(/([a-zA-Z-]+)\s*:\s*['"`]?([^;{}\n'"`]*var\(--[^;{}\n'"`]*)/g)]
    .map((m) => ({ prop: kebab(m[1]!), value: m[2]! }));
}

function aliasesIn(decls: Decl[]): Map<string, string[]> {
  const aliases = new Map<string, string[]>();
  for (const { prop, value } of decls) {
    if (prop.startsWith('--') && !prop.startsWith('--bsg-')) aliases.set(prop, tokensIn(value, aliases));
  }
  return aliases;
}

function tokensIn(fragment: string, aliases: Map<string, string[]>): string[] {
  return [...fragment.matchAll(VAR_REF)]
    .flatMap((v) => aliases.get(v[1]!) ?? [v[1]!])
    .filter((t) => t.startsWith('--bsg-'));
}

function propKind(prop: string): Kind {
  if (COLOUR_PROPS.has(prop)) return 'colour';
  if (LENGTH_PROPS.has(prop)) return 'length';
  return SHADOW_PROPS.has(prop) ? 'shadow' : 'other';
}

function usesIn(file: string): Use[] {
  const where = relative(REPO, file);
  const decls = declarationsIn(readFileSync(file, 'utf8'));
  const aliases = aliasesIn(decls);
  const uses: Use[] = [];
  for (const { prop, value } of decls) {
    const at = `${where} (${prop})`;
    for (const g of value.matchAll(GRADIENT)) {
      for (const token of tokensIn(g[1]!, aliases)) uses.push({ token, kind: 'colour', where: at });
    }
    for (const d of value.matchAll(DROP_SHADOW)) {
      for (const token of tokensIn(d[1]!, aliases)) uses.push({ token, kind: 'shadow', where: at });
    }
    if (prop.startsWith('--')) continue;
    const kind = propKind(prop);
    for (const token of tokensIn(value.replace(GRADIENT, '').replace(DROP_SHADOW, ''), aliases)) uses.push({ token, kind, where: at });
  }
  return uses;
}

function problemWith(token: string, uses: Use[], defs: Map<string, string[]>): string | null {
  const kinds = new Set(uses.map((u) => u.kind));
  if (kinds.has('colour') && kinds.has('length')) {
    const sample = (k: Use['kind']) => uses.find((u) => u.kind === k)!.where;
    return `${token} is used as a colour in ${sample('colour')} and as a length in ${sample('length')}`;
  }
  const defined = defs.get(token);
  if (!defined) return null;
  const definedKind = kindOfValue(defined[0]!, defs);
  if (definedKind === 'other') return null;
  // A colour or length may sit inside a shorthand; a whole shadow cannot, and an invalid one is dropped silently (#1950).
  const misused = uses.find((u) => u.kind !== definedKind && (definedKind === 'shadow' || u.kind === 'colour' || u.kind === 'length'));
  return misused ? `${token} is defined as a ${definedKind} but used in ${misused.where}` : null;
}

describe('--bsg-* tokens each have one kind (#349, #1950)', () => {
  const defs = themeDefinitions();

  it('every declaration of a token in themeCSS is the same kind', () => {
    const mixed: string[] = [];
    for (const [token, values] of defs) {
      const kinds = new Set(values.map((v) => kindOfValue(v, defs)));
      if (kinds.size > 1) mixed.push(`${token}: ${values.join(' | ')}`);
    }
    expect(mixed, 'tokens declared with values of different kinds').toEqual([]);
  });

  it('no token is used as both a colour and a length, and each is used as the kind it is defined as', () => {
    const byToken = new Map<string, Use[]>();
    for (const file of sourceFiles()) {
      for (const use of usesIn(file)) {
        const list = byToken.get(use.token) ?? [];
        list.push(use);
        byToken.set(use.token, list);
      }
    }
    const problems = [...byToken].map(([token, uses]) => problemWith(token, uses, defs)).filter(Boolean);
    expect(problems).toEqual([]);

    expect(byToken.get('--bsg-surface')?.some((u) => u.kind === 'colour')).toBe(true);
    expect(byToken.get('--bsg-s2')?.some((u) => u.kind === 'length')).toBe(true);
    expect(byToken.get('--bsg-shadow-sm')?.some((u) => u.kind === 'shadow')).toBe(true);
  });
});
