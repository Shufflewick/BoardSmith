import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BREAKPOINTS } from '../theme.js';

// Links the files this test reads by path, so `--changed` runs it when one alone changes; nothing loads (#1418).
import.meta.glob('./DebugPanel.vue');

const SOURCE = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'DebugPanel.vue'),
  'utf-8',
);
const STYLE = SOURCE.slice(SOURCE.indexOf('<style scoped>'));

describe('#639: the Debug panel at phone width', () => {
  it('stretches the panel across the viewport so the sheet inside it is full width', () => {
    const query = `@media (width < ${BREAKPOINTS.compact}px) {`;
    const at = STYLE.indexOf(query);
    expect(at, `DebugPanel.vue has no ${query} block`).toBeGreaterThan(-1);
    const block = STYLE.slice(at, STYLE.indexOf('\n}\n', at));
    const panelAt = block.indexOf('.debug-panel {');
    expect(panelAt, 'the phone block has no .debug-panel rule').toBeGreaterThan(-1);
    expect(block.slice(panelAt, block.indexOf('}', panelAt))).toMatch(/\bleft: 0;/);
  });
});
