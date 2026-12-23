import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { parse as parseSfc } from 'vue/compiler-sfc';

const components = import.meta.glob(['/src/**/*.vue', '!/src/**/__fixtures__/**'], { query: '?raw', import: 'default', eager: true });
// Links the stylesheets this check reads, so `vitest run --changed` runs it when one changes; vitest loads a .css as empty, so they are read from disk.
import.meta.glob(['/src/**/*.css', '!/src/**/__fixtures__/**'], { query: '?raw' });
const ROOT = new URL('..', import.meta.url);

const importedFromScripts = () => [...new Set(Object.entries(components).flatMap(([file, source]) => {
  const { script, scriptSetup } = parseSfc(source).descriptor;
  return [script, scriptSetup].flatMap((block) => [...(block?.content ?? '').matchAll(/^import '(\.[^']+\.css)';$/gm)])
    .map(([, path]) => posix.join(posix.dirname(file), path));
}))];

const classesOf = (css) => [...css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{[^{}]*\}/g, '').matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map(([, name]) => name);

describe('shared stylesheets', () => {
  it('are imported from the script, never loaded with <style src>, which a cached component then fails to load with "reading \'scoped\'" (vitejs/vite-plugin-vue#873, #2180)', () => {
    const withStyleSrc = Object.entries(components)
      .filter(([, source]) => parseSfc(source).descriptor.styles.some((style) => style.src))
      .map(([file]) => file);
    expect(Object.keys(components).length).toBeGreaterThan(0);
    expect(withStyleSrc, 'Import each of these stylesheets from the component\'s <script setup> instead').toEqual([]);
  });

  it('name only bs- classes, since an import from a script applies to the whole page, a game\'s own elements included (#2180)', () => {
    const imported = importedFromScripts();
    expect(imported.length).toBeGreaterThan(0);
    const unprefixed = imported.flatMap((file) => {
      return classesOf(readFileSync(new URL(`.${file}`, ROOT), 'utf-8')).filter((name) => !name.startsWith('bs-')).map((name) => `${file}: .${name}`);
    });
    expect(unprefixed, 'Rename each of these classes with a bs- prefix, so a game\'s class of the same name keeps its own rules').toEqual([]);
  });
});
