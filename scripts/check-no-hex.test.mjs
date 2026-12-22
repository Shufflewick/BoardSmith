// Linted as source text, never written: a probe file in the checkout breaks verify's mutant cache (#571).

import { describe, it, expect } from 'vitest';
import stylelint from 'stylelint';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

const PROBE_FILE = path.join(PROJECT_ROOT, 'src', 'ui', '__hexprobe__', 'probe.vue');
const CONFIG_FILE = path.join(PROJECT_ROOT, '.stylelintrc.cjs');
// stylelint loads the config itself, so this links it for `vitest run --changed`.
import.meta.glob('/.stylelintrc.cjs');

async function hexWarningsFor(cssDeclaration) {
  const result = await stylelint.lint({
    code: ['<template><div>probe</div></template>', '<style scoped>', `a { ${cssDeclaration} }`, '</style>', ''].join('\n'),
    codeFilename: PROBE_FILE,
    configFile: CONFIG_FILE,
  });
  // An ignored name yields no result or an ignored one, so the token case would pass vacuously.
  expect(result.results).toHaveLength(1);
  expect(result.results[0].ignored).toBeFalsy();
  return result.results.flatMap((r) => r.warnings).filter((w) => w.rule === 'color-no-hex');
}

describe('color-no-hex stylelint guard (TOKEN-06)', () => {
  it('reports ≥1 color-no-hex violation for a raw hex literal in a non-ignored .vue file', async () => {
    expect((await hexWarningsFor('color: #ff0000;')).length).toBeGreaterThanOrEqual(1);
  });

  it('reports zero color-no-hex warnings when a --bsg-* token is used instead', async () => {
    expect(await hexWarningsFor('color: var(--bsg-accent);')).toHaveLength(0);
  });
});
