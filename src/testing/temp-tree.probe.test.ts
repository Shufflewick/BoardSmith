// temp-tree.test-helper.test.ts runs this in a child Vitest and checks the printed tree is gone afterwards.
import { describe, it, expect } from 'vitest';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempTree } from './temp-tree.test-helper.js';

export const PROBE_MARKER = 'temp-tree-probe-made:';

describe('#236 probe: a temp tree in a bare test body', () => {
  it('gets a real directory it can write into, and never removes it itself', () => {
    const dir = tempTree('bs-temp-tree-probe-');
    writeFileSync(join(dir, 'fixture.txt'), 'a fixture tree, as a real one would be');

    expect(existsSync(join(dir, 'fixture.txt'))).toBe(true);
    console.log(`${PROBE_MARKER}${dir}`);
  });
});
