import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslintParser from '@typescript-eslint/parser';
import { moduleStateRule, moduleStateViolations } from './module-state.js';

const ruleTester = new RuleTester({
  languageOptions: { parser: tseslintParser, parserOptions: { ecmaVersion: 'latest', sourceType: 'module' } },
});

ruleTester.run('module-state', moduleStateRule, {
  valid: [
    { code: 'const LIMIT = 3; export function f() { return LIMIT; }' },
    { code: 'const ROWS = [1, 2, 3]; export function f() { return ROWS.map((r) => r * 2).sort(); }' },
    { code: 'const TABLE = new Map(); TABLE.set("a", 1); for (const k of ["b"]) TABLE.set(k, 2); export const get = (k) => TABLE.get(k);' },
    { code: 'const TABLE = (() => { const t = new Map(); t.set("a", 1); return t; })();' },
    { code: 'const SPOTS = []; (() => { for (let i = 0; i < 3; i++) SPOTS.push(i); })();' },
    { code: 'let ready; ready = true; export const isReady = () => ready;' },
    { code: 'class Score { static start = 0; constructor() { this.value = Score.start; } }' },
    { code: 'export function f(cache) { cache.set("a", 1); const local = []; local.push(1); return local; }' },
    { code: 'class Holder { static { Holder.registry = new Map(); } }' },
    { code: 'const byGame = new WeakMap(); export function f(game) { byGame.set(game, 1); }' },
    { code: 'const seen = new WeakSet(); export function f(element) { seen.add(element); }' },
    { code: 'const shown = new Set(); export function warn(k) { shown.add(k); }', options: [{ allowed: ['shown'] }] },
    { code: 'const BY_NAME = new Map(); ["a", "b"].forEach((c) => BY_NAME.set(c, 1)); [1].map(function (n) { BY_NAME.set(String(n), n); });' },
    { code: 'class Vec { static add(a, b) { return a + b; } } export const f = (p, d) => Vec.add(p, d);' },
    { code: 'function sort(xs) { return xs; } sort.push = () => 0; export const f = () => sort.push();' },
    { code: 'import * as R from "ramda"; export const f = (xs) => R.sort((a, b) => a - b, xs);' },
    { code: 'import _ from "lodash"; export const f = (o) => _.set(o, "a", 1);' },
    { code: 'const metrics = defineMetrics(); export const f = (game) => metrics.added.add(game, "1");' },
    { code: 'const REG = new Map(); class Board { static INDEX = REG.set("a", 1); }' },
  ],
  invalid: [
    { code: 'let count = 0; export function next() { count += 1; return count; }', errors: [{ messageId: 'reassigned' }] },
    { code: 'let last; export function remember(x) { last = x; }', errors: [{ messageId: 'reassigned' }] },
    { code: 'var hits = 0; export const hit = () => hits++;', errors: [{ messageId: 'reassigned' }] },
    { code: 'const cache = new Map(); export function f(k) { cache.set(k, 1); }', errors: [{ messageId: 'mutated' }] },
    { code: 'const seen = new Set(); export const f = (k) => { seen.add(k); };', errors: [{ messageId: 'mutated' }] },
    { code: 'const log = []; export function f(x) { log.push(x); }', errors: [{ messageId: 'mutated' }] },
    { code: 'const state = { turn: 0 }; export function f() { state.turn = 1; }', errors: [{ messageId: 'mutated' }] },
    { code: 'const state = { a: { b: 0 } }; export function f() { state.a.b++; }', errors: [{ messageId: 'mutated' }] },
    { code: 'const byId = {}; export function f(id, v) { byId[id] = v; }', errors: [{ messageId: 'mutated' }] },
    { code: 'const byId = {}; export function f(id) { delete byId[id]; }', errors: [{ messageId: 'mutated' }] },
    { code: 'const grid = { rows: [] }; export function f(r) { grid.rows.push(r); }', errors: [{ messageId: 'mutated' }] },
    { code: 'const opts = {}; export function f(o) { Object.assign(opts, o); }', errors: [{ messageId: 'mutated' }] },
    { code: 'const cache = new Map(); export function f(k: string) { cache!.set(k, 1); }', errors: [{ messageId: 'mutated' }] },
    { code: 'import { registry } from "./registry"; export function f(k) { registry.last = k; }', errors: [{ messageId: 'mutated' }] },
    { code: 'class Counter { static made = 0; constructor() { Counter.made++; } }', errors: [{ messageId: 'mutated' }] },
    { code: 'const memo = new Map(); class Board { field = memo.set("a", 1); }', errors: [{ messageId: 'mutated' }] },
    { code: 'const BY_NAME = new Map(); export const later = (xs) => xs.forEach((c) => BY_NAME.set(c, 1));', errors: [{ messageId: 'mutated' }] },
    { code: 'const BY_NAME = new Map(); export const later = [(c) => BY_NAME.set(c, 1)].map((f) => f);', errors: [{ messageId: 'mutated' }] },
    { code: 'class Holder { static registry = new Map(); static add(k) { Holder.registry.set(k, 1); } }', errors: [{ messageId: 'mutated' }] },
    { code: 'import _ from "lodash"; export const f = () => { _.cache = 1; };', errors: [{ messageId: 'mutated' }] },
    { code: 'let byGame = new WeakMap(); export function f(game) { byGame = new WeakMap(); }', errors: [{ messageId: 'reassigned' }] },
    { code: 'const shown = new Set(); export function warn(k) { shown.add(k); }', options: [{ allowed: ['other'] }], errors: [{ messageId: 'mutated' }] },
  ],
});

describe('moduleStateViolations', () => {
  let dir: string;
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('names each file and line that keeps mutable module state, skips non-script inputs, and ignores a disable comment', () => {
    dir = mkdtempSync(join(tmpdir(), 'module-state-'));
    writeFileSync(join(dir, 'clean.ts'), 'export const LIMIT = 3;\n');
    writeFileSync(join(dir, 'cache.ts'), '\n// eslint-disable-next-line\nconst cache = new Map<string, number>();\nexport const f = (k: string) => cache.set(k, 1);\n');
    writeFileSync(join(dir, 'data.json'), '{"a": 1}');

    const found = moduleStateViolations(['clean.ts', 'cache.ts', 'data.json', '<define:import.meta.env>'].map((f) => join(dir, f)), dir, join(dir, 'engine'));

    expect(found.map(({ file, line }) => `${file}:${line}`)).toEqual(['cache.ts:4']);
    expect(found[0]!.message).toContain('cache');
  });

  it('checks a file installed under node_modules, as an engine or a package a game installs is', () => {
    dir = mkdtempSync(join(tmpdir(), 'module-state-'));
    mkdirSync(join(dir, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(dir, 'node_modules', 'pkg', 'index.js'), 'const memo = new Map();\nexport const f = (k) => memo.set(k, 1);\n');

    const found = moduleStateViolations([join(dir, 'node_modules', 'pkg', 'index.js')], dir, join(dir, 'engine'));

    expect(found.map(({ file, line }) => `${file}:${line}`)).toEqual([join('node_modules', 'pkg', 'index.js') + ':2']);
  });

  it("lets only the engine's own record of warnings shown stay at module level, since it changes only what dev mode logs", () => {
    dir = mkdtempSync(join(tmpdir(), 'module-state-'));
    const engine = join(dir, 'engine [v2]');
    const warnings = 'const shownWarnings = new Set<string>();\nexport const warn = (k: string) => shownWarnings.add(k);\n';
    mkdirSync(join(engine, 'utils'), { recursive: true });
    writeFileSync(join(engine, 'utils', 'dev.ts'), warnings);
    writeFileSync(join(dir, 'dev.ts'), warnings);

    const found = moduleStateViolations([join(engine, 'utils', 'dev.ts'), join(dir, 'dev.ts')], dir, engine);

    expect(found.map(({ file, line }) => `${file}:${line}`)).toEqual(['dev.ts:2']);
  });
});
