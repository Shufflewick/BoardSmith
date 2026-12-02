import { describe, it, expect, beforeEach } from 'vitest';
import { mkdirSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { WORLD_IFRAME_PATH, WORLD_WS_PATH } from './dev-world.js';
import { ensureWorldEntry, WORLD_ENTRY_HTML } from '../lib/world-entry.js';
import { GAME_IFRAME_PATH } from './dev.js';
import { DEV_HOST_WS_PATH } from '../dev-host/socket-path.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

let dir: string;
beforeEach(() => {
  dir = tempTree('bs-dev-world-');
});

describe('which surface a world run serves', () => {
  it('serves the bundle\'s own world.html, and nothing else (#170)', async () => {
    const { created } = await ensureWorldEntry(dir, 'Gloamhall');
    expect(created).toContain(WORLD_ENTRY_HTML);
    expect(existsSync(join(dir, WORLD_ENTRY_HTML))).toBe(true);
  });

  it('mounts WorldShell over the registry, so there is no second protocol', async () => {
    await ensureWorldEntry(dir, 'Gloamhall');
    const main = readFileSync(join(dir, 'src', 'world-main.ts'), 'utf-8');
    expect(main).toContain('WorldShell');
    expect(main).toContain("./ui/uis.js");
  });
});

describe('the two dev hosts share no path and no socket', () => {
  it('serves its surface and its socket at names the table host does not use', () => {
    // Distinct on purpose: a table shell acts on any shufflewick frame, so a wrong pairing must be inert.
    expect(WORLD_IFRAME_PATH).not.toBe(GAME_IFRAME_PATH);
    expect(WORLD_WS_PATH).not.toBe(DEV_HOST_WS_PATH);
  });

  it('serves its surface from a TOP-LEVEL path, so relative assets resolve', () => {
    // A relative asset reference resolves against the document's directory, so the path must be one segment.
    expect(WORLD_IFRAME_PATH.slice(1)).not.toContain('/');
  });
});

describe('#167: `boardsmith dev` no longer needs a table half to open a world', () => {
  it('a world project scaffolded with no src/main.ts has a surface to serve', async () => {
    mkdirSync(join(dir, 'src'), { recursive: true });
    expect(readdirSync(join(dir, 'src'))).not.toContain('main.ts');
    await ensureWorldEntry(dir, 'Gloamhall');
    expect(existsSync(join(dir, WORLD_ENTRY_HTML))).toBe(true);
    expect(readdirSync(join(dir, 'src'))).not.toContain('main.ts');
  });

  it('devCommand takes the world road before anything reads the table entry', () => {
    const source = readFileSync(join(REPO_ROOT, 'src', 'cli', 'commands', 'dev.ts'), 'utf-8');
    const branch = source.indexOf('if (worldMode) {');
    expect(branch).toBeGreaterThan(0);
    expect(source.slice(branch)).toContain('startWorldDevServer');
    expect(source.indexOf('new MultiplayerHost(')).toBeGreaterThan(branch);
  });
});

describe('#201: reloading a world\'s rules', () => {
  const source = readFileSync(join(REPO_ROOT, 'src', 'cli', 'commands', 'dev-world.ts'), 'utf-8');
  // Positions are read inside reloadWorld: the host's own teardown also closes the world, in another order.
  const reloadStart = source.indexOf('async function reloadWorld(');
  const at = (needle: string): number => {
    expect(reloadStart, 'dev-world.ts no longer has a reloadWorld').toBeGreaterThan(-1);
    const index = source.indexOf(needle, reloadStart);
    expect(index, `reloadWorld no longer contains ${JSON.stringify(needle)}`).toBeGreaterThan(-1);
    return index;
  };

  it("stops the old rules' worker only once the world is open on the new ones (#885)", () => {
    expect(at('await openIn(rules)')).toBeLessThan(at('await replaced.worker.close()'));
  });
});
