// jsdom applies no SFC styles, so each component's real `<style scoped>` block is the behaviour checked.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Links the files this check reads, so `vitest run --changed` runs it when only one changes; nothing loads (#1504).
import.meta.glob('/src/ui/**/*.vue');

const UI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TELEPORT = '<Teleport to="body">';

const EXEMPT: Record<string, string> = {};

function vueFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return vueFiles(full);
    return entry.name.endsWith('.vue') ? [full] : [];
  });
}

const SURFACES = vueFiles(UI)
  .map((file) => ({ file, source: fs.readFileSync(file, 'utf-8') }))
  .filter(({ source }) => source.includes(TELEPORT))
  .map(({ file, source }) => {
    const after = source.slice(source.indexOf(TELEPORT));
    const root = after.match(/\sclass="([\w-]+)/)?.[1] ?? null;
    return { name: path.relative(UI, file), source, root };
  });

describe('teleported shell surfaces use the shell font (#451)', () => {
  it('finds the teleported surfaces', () => {
    // If this ever reads low, the search broke and every check below went quiet.
    expect(SURFACES.length).toBeGreaterThanOrEqual(8);
  });

  it('names only exemptions that still exist', () => {
    const names = SURFACES.map((s) => s.name);
    for (const exempt of Object.keys(EXEMPT)) expect(names).toContain(exempt);
  });

  for (const { name, source, root } of SURFACES) {
    if (EXEMPT[name]) continue;
    it(`${name} sets font-family on its teleported root`, () => {
      expect(root, `no static class found inside ${TELEPORT} in ${name}`).not.toBeNull();
      const style = source.slice(source.indexOf('<style'));
      const at = style.indexOf(`\n.${root} {`);
      expect(at, `.${root} { ... } not found in ${name}'s stylesheet`).toBeGreaterThan(-1);
      const block = style.slice(at, style.indexOf('\n}', at));
      expect(block).toMatch(/font-family\s*:\s*var\(--bsg-font\)\s*;/);
    });
  }
});
