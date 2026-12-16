import { describe, it, expect, beforeEach } from 'vitest';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sandboxLintConfig, scanSandboxViolations, scanSourceForSandboxViolations } from './sandbox-scan.js';
import plugin from '../../eslint-plugin/index.js';
import { enabledRules } from '../../eslint-plugin/enabled-rules.test-helper.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';

describe('scanSandboxViolations', () => {
  let dir: string;

  beforeEach(() => {
    dir = tempTree('bs-sandbox-');
    mkdirSync(join(dir, 'src', 'rules'), { recursive: true });
    mkdirSync(join(dir, 'src', 'ui', 'components'), { recursive: true });
  });

  function write(rel: string, content: string) {
    const full = join(dir, rel);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, content, 'utf-8');
  }

  it('flags forbidden APIs in src/rules', () => {
    write('src/rules/game.ts', 'export const x: number = Math.random();\n');
    const violations = scanSandboxViolations(dir, false);
    expect(violations).toHaveLength(1);
    expect(violations[0].ruleId).toBe('boardsmith/no-nondeterministic');
    expect(violations[0].file).toBe('src/rules/game.ts');
    expect(violations[0].line).toBe(1);
  });

  it.each(['mts', 'cts', 'mjs', 'cjs'])('flags forbidden APIs in a .%s file', (ext) => {
    write(`src/rules/rng.${ext}`, 'export const x = Math.random() + Date.now();\nexport const y = fetch("/x");\n');
    expect(scanSandboxViolations(dir, false).filter((v) => v.file === `src/rules/rng.${ext}`)).toHaveLength(3);
  });

  it.each(['d.ts', 'd.mts', 'd.cts'])('skips a .%s declaration file', (ext) => {
    write(`src/rules/x.${ext}`, 'export const x = Math.random();\n');
    expect(scanSandboxViolations(dir, false)).toEqual([]);
  });

  it('skips node_modules and dot folders under src', () => {
    write('src/node_modules/pkg/x.ts', 'export const x = Math.random();\n');
    write('src/.cache/y.ts', 'export const y = Math.random();\n');
    expect(scanSandboxViolations(dir, false)).toEqual([]);
  });

  it('stops on a linked folder under src, naming it', () => {
    write('outside/sneaky.ts', 'export const t = setTimeout(() => fetch("/x"), 1);\n');
    symlinkSync(join(dir, 'outside'), join(dir, 'src', 'rules', 'linked'));
    expect(() => scanSandboxViolations(dir, false)).toThrow(
      `${join(dir, 'src', 'rules', 'linked')} is a link to a folder, and links are followed only to files. ` +
        'Replace the link with a copy of what it should point to.',
    );
  });

  it('reports a file it cannot parse as a violation, and still scans the other files (#2019)', () => {
    write('src/rules/broken.ts', 'export const x = Math.random(;\n');
    write('src/rules/game.ts', 'export const y = Math.random();\n');
    expect(scanSandboxViolations(dir, false)).toEqual([
      {
        file: 'src/rules/broken.ts',
        line: 1,
        column: 29,
        ruleId: 'parse-error',
        message: "Could not be checked for forbidden APIs: Parsing error: ')' expected. Fix the file so it parses.",
      },
      expect.objectContaining({ file: 'src/rules/game.ts', ruleId: 'boardsmith/no-nondeterministic' }),
    ]);
  });

  it('reports a string concatenation too long for the parser instead of passing it unread (#2019)', () => {
    write('src/rules/names.ts', `export const S = ${Array.from({ length: 2000 }, () => '"a"').join(' + ')};\nexport const r = Math.random();\n`);
    expect(scanSandboxViolations(dir, false)).toEqual([
      expect.objectContaining({
        file: 'src/rules/names.ts',
        ruleId: 'parse-error',
        message: 'Could not be checked for forbidden APIs: Parsing error: Maximum call stack size exceeded. Fix the file so it parses.',
      }),
    ]);
  });

  it('reports a file it cannot parse whichever rules the caller asked for (#2019)', () => {
    expect(scanSourceForSandboxViolations('export const x = (;\n', 'tests/x.test.ts', false, ['boardsmith/no-network']).map((v) => v.ruleId)).toEqual(['parse-error']);
  });

  it('scans a linked file under src as the file it points to, under the link\'s path', () => {
    write('outside/sneaky.ts', 'export const t = fetch("/x");\n');
    symlinkSync(join(dir, 'outside', 'sneaky.ts'), join(dir, 'src', 'rules', 'linked.ts'));
    expect(scanSandboxViolations(dir, false).map((v) => [v.file, v.ruleId])).toEqual([['src/rules/linked.ts', 'boardsmith/no-network']]);
  });

  it('flags security violations in UI helpers outside src/rules', () => {
    write('src/ui/helper.ts', 'export function load(): Promise<Response> {\n  return fetch("/data");\n}\n');
    const violations = scanSandboxViolations(dir, false);
    expect(violations.map((v) => v.ruleId)).toContain('boardsmith/no-network');
    expect(violations.find((v) => v.ruleId === 'boardsmith/no-network')?.file).toBe('src/ui/helper.ts');
  });

  it('flags violations inside .vue <script> blocks with correct line numbers', () => {
    write(
      'src/ui/components/Board.vue',
      '<template>\n  <div />\n</template>\n\n<script setup lang="ts">\nconst data = fetch("/data");\n</script>\n',
    );
    const violations = scanSandboxViolations(dir, false);
    const net = violations.find((v) => v.ruleId === 'boardsmith/no-network');
    expect(net).toBeDefined();
    expect(net?.file).toBe('src/ui/components/Board.vue');
    expect(net?.line).toBe(6);
  });

  it('does not flag determinism APIs in src/ui but does in src/rules', () => {
    write(
      'src/ui/anim.ts',
      'export function go() {\n  requestAnimationFrame(() => {});\n  setTimeout(() => {}, 16);\n  return Math.random();\n}\n',
    );
    write('src/rules/logic.ts', 'export const r = Math.random();\n');
    const violations = scanSandboxViolations(dir, false);
    expect(violations.some((v) => v.file === 'src/ui/anim.ts')).toBe(false);
    expect(
      violations.some(
        (v) => v.file === 'src/rules/logic.ts' && v.ruleId === 'boardsmith/no-nondeterministic',
      ),
    ).toBe(true);
  });

  it('still flags security APIs in src/ui', () => {
    write('src/ui/net.ts', 'export function go() { return fetch("/x"); }\n');
    const violations = scanSandboxViolations(dir, false);
    expect(
      violations.some((v) => v.file === 'src/ui/net.ts' && v.ruleId === 'boardsmith/no-network'),
    ).toBe(true);
  });

  it('does not flag forbidden APIs that appear only in comments or strings', () => {
    write(
      'src/rules/clean.ts',
      [
        '// Math.random() is forbidden, but this comment must not trip the scan.',
        'export const note = "do not call fetch() here";',
        'export const safe = 1;',
      ].join('\n') + '\n',
    );
    expect(scanSandboxViolations(dir, false)).toHaveLength(0);
  });

  it('returns nothing for clean source', () => {
    write('src/rules/game.ts', 'export const score = 42;\n');
    write('src/ui/App.ts', 'export const name = "ok";\n');
    expect(scanSandboxViolations(dir, false)).toHaveLength(0);
  });

  it('catches every forbidden category across the whole src tree', () => {
    write('src/rules/a.ts', 'export const r = Math.random();\n');
    write('src/rules/b.ts', "import fs from 'node:fs';\nexport const _ = fs;\n");
    write('src/ui/c.ts', 'export function go() { return fetch("/x"); }\n');
    write('src/rules/d.ts', 'export function go() { setTimeout(() => {}, 1); }\n');
    write('src/ui/e.ts', 'export const v = eval("1");\n');
    const rules = new Set(scanSandboxViolations(dir, false).map((v) => v.ruleId));
    expect(rules).toContain('boardsmith/no-nondeterministic');
    expect(rules).toContain('boardsmith/no-filesystem');
    expect(rules).toContain('boardsmith/no-network');
    expect(rules).toContain('boardsmith/no-timers');
    expect(rules).toContain('boardsmith/no-eval');
  });

  it('flags networking module imports and member-expression fetch', () => {
    write('src/rules/a.ts', "import https from 'node:https';\nexport const _ = https;\n");
    write('src/ui/b.ts', "const net = require('net');\nexport const __ = net;\n");
    write('src/ui/c.ts', 'export function go() { return window.fetch("/x"); }\n');
    write('src/rules/d.ts', "export const p = import('dgram');\n");
    const network = scanSandboxViolations(dir, false).filter(
      (v) => v.ruleId === 'boardsmith/no-network',
    );
    const files = new Set(network.map((v) => v.file));
    expect(files).toContain('src/rules/a.ts');
    expect(files).toContain('src/ui/b.ts');
    expect(files).toContain('src/ui/c.ts');
    expect(files).toContain('src/rules/d.ts');
  });

  it('flags a dispatch chain that falls through without recording an outcome', () => {
    write(
      'src/rules/game.ts',
      'export function resolve(cards, outcomes) {\n' +
        '  for (const card of cards) {\n' +
        '    if (card.type === "draw") { outcomes.push("draw"); continue; }\n' +
        '    if (card.type === "play") { outcomes.push("play"); continue; }\n' +
        '  }\n' +
        '}\n'
    );
    const violations = scanSandboxViolations(dir, false);
    expect(violations.map((v) => v.ruleId)).toContain(
      'boardsmith/no-silent-dispatch-fallthrough'
    );
  });

  it('flags a Game subclass that shadows an engine-owned field', () => {
    write(
      'src/rules/game.ts',
      'export class MyGame extends Game {\n' +
        '  pile!: Pile;\n' +
        '}\n'
    );
    const violations = scanSandboxViolations(dir, false);
    expect(violations.map((v) => v.ruleId)).toEqual(['boardsmith/no-engine-field-shadow']);
    expect(violations[0].line).toBe(2);
  });

  it('scanSourceForSandboxViolations agrees with scanSandboxViolations on one fixture file', () => {
    const rel = 'src/rules/mixed.ts';
    const code =
      'import fs from \'node:fs\';\n' +
      'export function go() {\n' +
      '  fs.readFileSync("x");\n' +
      '  return fetch("/x") && Math.random() && eval("1") && setTimeout(() => {}, 1);\n' +
      '}\n';
    write(rel, code);

    const viaWholeDir = scanSandboxViolations(dir, false);
    const viaSingleFile = scanSourceForSandboxViolations(code, rel, false);

    expect(viaSingleFile.length).toBeGreaterThan(0);
    expect(viaSingleFile).toEqual(viaWholeDir);
  });
});

describe('the rules boardsmith validate and lint enforce (#534, #1911)', () => {
  it('are the plugin\'s recommended config for a table game, and its realtime config for a real-time game, file for file', async () => {
    for (const file of ['src/rules/game.ts', 'src/shared/deck.ts', 'src/ui/App.vue', 'src/ui/animate.ts']) {
      expect(await enabledRules(sandboxLintConfig(false), file), file).toEqual(await enabledRules(plugin.configs.recommended, file));
      expect(await enabledRules(sandboxLintConfig(true), file), file).toEqual(await enabledRules(plugin.configs.realtime, file));
    }
  });
});
