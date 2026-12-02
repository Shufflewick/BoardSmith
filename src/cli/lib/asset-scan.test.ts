import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { scanAssetReachability } from './asset-scan.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(__dirname, '__fixtures__', 'asset-scan');
// These tests scan the fixtures by their paths; this links them to the fixtures, loading nothing (#1416).
import.meta.glob('./__fixtures__/asset-scan/**');

function scanWith(files: Record<string, string>): ReturnType<typeof scanAssetReachability> {
  const root = tempTree('asset-scan-');
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf-8');
  }
  return scanAssetReachability(root);
}

describe('scanAssetReachability', () => {
  // Vite's SPA fallback returns 200 for missing assets, so the scan must be static, never an HTTP probe.
  it('flags a bare <img> tag outside AssetImage.vue as a violation', () => {
    const violations = scanAssetReachability(join(FIXTURES, 'bare-img'));
    expect(violations.length).toBeGreaterThan(0);
    const violation = violations.find((v) =>
      v.file.endsWith('src/ui/components/GameTable.vue'),
    );
    expect(violation).toBeDefined();
    expect(violation?.line).toBe(4);
    expect(violation?.message).toMatch(/AssetImage/);
  });

  it('passes when the same UI routes art through AssetImage.vue', () => {
    const violations = scanAssetReachability(join(FIXTURES, 'wrapped'));
    expect(violations).toEqual([]);
  });

  it('returns an empty array when src/ui is absent', () => {
    const violations = scanAssetReachability(join(FIXTURES, 'does-not-exist'));
    expect(violations).toEqual([]);
  });

  it.each(['mts', 'cts', 'mjs', 'cjs'])('flags a bare <img> in a .%s file', (ext) => {
    const violations = scanWith({ [`src/ui/card.${ext}`]: 'export const html = `<img src="/a.svg">`;\n' });
    expect(violations.map((v) => v.file)).toEqual([`src/ui/card.${ext}`]);
  });

  it('flags an uppercase <IMG> tag (HTML tag names are case-insensitive)', () => {
    const violations = scanWith({
      'src/ui/components/GameTable.vue': '<template>\n  <IMG src="/cards/AH.svg" />\n</template>',
    });
    expect(violations.length).toBe(1);
  });

  it('does NOT flag kebab-case custom elements like <img-carousel> (false-positive guard)', () => {
    const violations = scanWith({
      'src/ui/components/GameTable.vue': '<template>\n  <img-carousel :items="cards" />\n</template>',
    });
    expect(violations).toEqual([]);
  });

  it('flags a hand-rolled src/ui/components/AssetImage.vue — no path is exempt', () => {
    const violations = scanWith({
      'src/ui/components/AssetImage.vue': '<template>\n  <img :src="src" @load="onLoad" @error="onError" />\n</template>',
    });
    expect(violations.length).toBe(1);
    expect(violations[0].file).toContain('AssetImage.vue');
  });

  it('flags an AssetImage.vue placed elsewhere too (basename never bypassed the gate)', () => {
    const violations = scanWith({
      'src/ui/components/legacy/AssetImage.vue': '<template>\n  <img src="/cards/AH.svg" />\n</template>',
    });
    expect(violations.length).toBe(1);
    expect(violations[0].file).toContain('legacy/AssetImage.vue');
  });

  it("points an offender at the library import rather than a file it no longer has", () => {
    const violations = scanWith({
      'src/ui/components/GameTable.vue': '<template>\n  <img src="/cards/AH.svg" />\n</template>',
    });
    expect(violations[0].message).toContain("boardsmith/ui");
  });

  it('does NOT flag <img> tags that only appear inside comments (JS line, JS block, Vue HTML, multi-line block)', () => {
    const violations = scanAssetReachability(join(FIXTURES, 'commented-img'));
    const commentedLines = [2, 9, 12, 16];
    for (const line of commentedLines) {
      expect(violations.find((v) => v.line === line)).toBeUndefined();
    }
  });

  it('still flags a genuinely-live <img> in a file that also contains commented-out <img> tags', () => {
    const violations = scanAssetReachability(join(FIXTURES, 'commented-img'));
    expect(violations.length).toBe(1);
    expect(violations[0].line).toBe(4);
    expect(violations[0].file.endsWith('src/ui/CommentedImg.vue')).toBe(true);
  });

  it('still flags a live <img> that appears on the same line as a comment, before the comment opens', () => {
    const violations = scanWith({
      'src/ui/components/GameTable.vue':
        '<template>\n  <img :src="cardImage" /> <!-- legacy: was <img src="/cards/old.svg" /> -->\n</template>',
    });
    expect(violations.length).toBe(1);
    expect(violations[0].line).toBe(2);
  });

  it('does NOT flag a live <img> that is genuinely inside a block comment opened earlier on the same line', () => {
    const violations = scanWith({
      'src/ui/components/GameTable.vue':
        '<script setup lang="ts">\n/* deprecated: <img src="/cards/old.svg" /> */\nconst x = 1;\n</script>',
    });
    expect(violations).toEqual([]);
  });

  it('still flags <img> text inside a non-comment string literal (strip must not touch live literals)', () => {
    const violations = scanWith({
      'src/ui/components/GameTable.vue':
        '<script setup lang="ts">\nconst s = "<img src=\'/cards/x.svg\'>";\n</script>',
    });
    expect(violations.length).toBe(1);
    expect(violations[0].line).toBe(2);
  });

  it('surfaces a loud violation for an unterminated block comment instead of silently passing (WR-01)', () => {
    const violations = scanWith({
      'src/ui/components/GameTable.vue':
        '<script setup lang="ts">\n/* unterminated\n<img src="/cards/never-closes.svg" />\nstill inside, another <img tag here\n</script>',
    });
    expect(violations.length).toBe(1);
    expect(violations[0].line).toBe(2);
    expect(violations[0].message).toMatch(/unterminated/i);
  });

  it('still flags a live <img> on the same line as a protocol-relative URL attribute value (CR-02: quote-aware // detection)', () => {
    const violations = scanWith({
      'src/ui/components/GameTable.vue':
        '<template>\n  <a href="//example.com"><img src="x.png"></a>\n</template>',
    });
    expect(violations.length).toBe(1);
    expect(violations[0].line).toBe(2);
  });

  it('does not treat a `//` inside a JS string literal as a comment opener (a live <img> between the string and the real trailing comment is still flagged)', () => {
    const violations = scanWith({
      'src/ui/components/GameTable.vue':
        '<script setup lang="ts">\nconst x = "a // b"; <img src="x.png"> // real comment\n</script>',
    });
    expect(violations.length).toBe(1);
    expect(violations[0].line).toBe(2);
  });

  it('F-11: a `//` in template text is NOT a comment and does not swallow a following live <img>', () => {
    const violations = scanWith({
      'src/ui/components/GameTable.vue':
        '<template>\n  <div>score // bonus</div><img src="/x.png" />\n</template>',
    });
    expect(violations.length).toBe(1);
    expect(violations[0].line).toBe(2);
  });

  it.each(['src/ui/helpers.ts', 'src/ui/helpers.mts'])('does NOT flag <img> mentioned only in comments of %s', (file) => {
    const violations = scanWith({
      [file]: '// Never render a bare <img> here\n/* nor <img src="x"> */\n/*\n * <IMG/>\n */\nexport const x = 1;\n',
    });
    expect(violations).toEqual([]);
  });

  it('still flags a live <img> in a .ts template string and in .tsx JSX', () => {
    const violations = scanWith({
      'src/ui/render.ts': '// <img> in a comment\nexport const html = `<img src="/x.png">`;\n',
      'src/ui/Card.tsx': 'export const Card = () => <img src="/x.png" />; // <img>\n',
    });
    expect(violations.map((v) => `${v.file}:${v.line}`).sort()).toEqual(['src/ui/Card.tsx:1', 'src/ui/render.ts:2']);
  });

  it.each([
    ['src/ui/a.ts', 'export const t = `\n  <p>a // b</p> <img src="y">\n`;\n', 2],
    ['src/ui/b.ts', 'export const t = `\n  /* x\n  <img src="y">\n  */\n`;\n', 3],
    ['src/ui/c.ts', "s.replace(/\\//g, '-'); el.innerHTML = '<img src=\"y\">';\n", 1],
    ['src/ui/d.tsx', 'export const D = () => <p>a // b <img src="y" /></p>;\n', 1],
    ['src/ui/k.tsx', 'export const K = () => <p>// b <img src="y" /></p>;\n', 1],
    ['src/ui/l.tsx', 'export const L = () => <p>{x}/* b */ <img src="y" /></p>;\n', 1],
    ['src/ui/o.ts', '/** @see x // y */ export const h = \'<img src="y">\';\n', 1],
  ])('flags a live <img> after comment-looking text that is not a comment in %s', (file, content, line) => {
    expect(scanWith({ [file]: content }).map((v) => v.line)).toEqual([line]);
  });

  it.each([
    ['template literal //', '<script setup lang="ts">\nconst t = `\n  <p>a // b</p> <img src="y">\n`;\n</script>\n', 3],
    ['template literal /* */', '<script setup lang="ts">\nconst t = `\n  /* x\n  <img src="y">\n  */\n`;\n</script>\n', 4],
    ['regex \\/', "<script>\ns.replace(/\\//g, '-'); el.innerHTML = '<img src=\"y\">';\n</script>\n", 2],
    ['JSX text //', '<script setup lang="tsx">\nconst D = () => <p>a // b <img src="y" /></p>;\n</script>\n', 2],
  ])('flags a live <img> after a %s in a .vue script block', (_name, content, line) => {
    expect(scanWith({ 'src/ui/V.vue': content }).map((v) => v.line)).toEqual([line]);
  });

  it('does NOT flag <img> in .vue script comments, and reports an unterminated one at its file line', () => {
    expect(scanWith({ 'src/ui/V.vue': '<template>\n  <div />\n</template>\n<script setup lang="ts">\n// <img>\n/* <img> */\n</script>\n' })).toEqual([]);
    const violations = scanWith({ 'src/ui/W.vue': '<template>\n  <div />\n</template>\n<script setup lang="ts">\nconst a = 1;\n/* never closed\n<img src="y">\n</script>\n' });
    expect(violations.map((v) => [v.line, /unterminated/.test(v.message)])).toEqual([[6, true]]);
    const html = scanWith({ 'src/ui/X.vue': '<template>\n  <div />\n  <!-- never closed\n  <img src="y">\n</template>\n<script setup lang="ts">\nconst a = 1;\n</script>\n' });
    expect(html.map((v) => [v.line, /unterminated <!-- HTML/.test(v.message)])).toEqual([[3, true]]);
  });

  it('reports a .vue file Vue cannot parse, at the line of the problem, alongside the <img> it still finds', () => {
    const violations = scanWith({ 'src/ui/V.vue': '<template>\n  <div />\n</template>\n<script setup lang="ts">\nconst a = \'<img src="x">\';\n' });
    expect(violations.map((v) => [v.file, v.line])).toEqual([['src/ui/V.vue', 5], ['src/ui/V.vue', 4]]);
    expect(violations[1].message).toMatch(/^src\/ui\/V\.vue:4 could not be read as a Vue file: Element is missing end tag\..*close/);
  });

  it('reports a Vue parser error that has no location without a line', () => {
    const violations = scanWith({ 'src/ui/V.vue': '<template>\n  <div />\n</template>\n<style vars="{ a }">\n.a { color: red; }\n</style>\n' });
    expect(violations.map((v) => [v.file, v.line])).toEqual([['src/ui/V.vue', undefined]]);
    expect(violations[0].message).toMatch(/^src\/ui\/V\.vue could not be read as a Vue file: <style vars>/);
  });

  it('names a .vue file by its project path in Vue\'s own error text, never the machine path', () => {
    const root = tempTree('asset-scan-');
    mkdirSync(join(root, 'src', 'ui'), { recursive: true });
    writeFileSync(join(root, 'src', 'ui', 'S.vue'), '<style>\n.a { color: red; }\n</style>\n', 'utf-8');
    const [violation] = scanAssetReachability(root);
    expect(violation.message).toMatch(/At least one <template> or <script> is required in a single file component\. src\/ui\/S\.vue/);
    expect(violation.message).not.toContain(root);
  });

  it('reports an unclosed /* in a script and an unclosed <!-- in the template once each, with no Vue errors', () => {
    const violations = scanWith({ 'src/ui/V.vue': '<script setup lang="ts">\n/* open\n</script>\n<template>\n  <!-- open\n</template>\n' });
    expect(violations.map((v) => [v.line, /unterminated (\/\* block|<!-- HTML)/.exec(v.message)?.[1]])).toEqual([[2, '/* block'], [5, '<!-- HTML']]);
  });

  it('flags a live <img> in either of a .vue file\'s two script blocks', () => {
    const content = '<script lang="ts">\nexport const a = \'<img src="x">\';\n</script>\n<script setup lang="ts">\nconst b = \'<img src="y">\';\n</script>\n';
    expect(scanWith({ 'src/ui/V.vue': content }).map((v) => v.line)).toEqual([2, 5]);
  });

  it.each([
    ['src/ui/f.ts', 'export const a = 1; // <img>\n'],
    ['src/ui/g.ts', 'export const a = 1; /* <img src="y"> */ export const b = 2;\n'],
    ['src/ui/h.tsx', 'export const H = () => <p>{/* <img /> */}</p>;\n'],
    ['src/ui/i.ts', '#!/usr/bin/env node\n// <img>\nexport const a = 1;\n'],
    ['src/ui/j.ts', 'export const a = 1;\n// <img>'],
    ['src/ui/m.ts', 'export const a = 1;\n/** <img> */\n'],
    ['src/ui/n.ts', 'export const a = 1;\n/** doc */\n// <img>\n'],
  ])('does NOT flag <img> in a comment that follows code in %s', (file, content) => {
    expect(scanWith({ [file]: content })).toEqual([]);
  });

  it.each([
    ['src/ui/e.ts', 'export const x = 1;\n/* never closed\n<img src="y">\n'],
    ['src/ui/p.ts', 'export const x = 1;\n/** never closed <img>\n<img src="y">\n'],
  ])('surfaces an unterminated block comment in %s (WR-01)', (file, content) => {
    const violations = scanWith({ [file]: content });
    expect(violations.map((v) => [v.line, /unterminated/.test(v.message)])).toEqual([[2, true]]);
  });

  it('F-11: an apostrophe in template text does not phantom-quote a following HTML comment (no false FAIL)', () => {
    const violations = scanWith({
      'src/ui/components/GameTable.vue':
        "<template>\n  <div>Player's hand <!-- <img src=\"/old.svg\" /> --></div>\n</template>",
    });
    expect(violations).toEqual([]);
  });
});
