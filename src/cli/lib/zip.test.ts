import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { createZip, readDistDir } from './zip.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';

let dir: string;

function dist(manifest: Record<string, unknown>, entry: 'index.html' | 'world.html' | null): string {
  dir = tempTree('bs-zip-');
  mkdirSync(join(dir, 'ui'), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest));
  if (manifest.backend !== 'realtime') {
    mkdirSync(join(dir, 'rules'), { recursive: true });
    writeFileSync(join(dir, 'rules', 'rules.js'), 'export const gameDefinition = {};');
  }
  if (entry) writeFileSync(join(dir, 'ui', entry), '<!doctype html>');
  return dir;
}

const TABLE = { backend: 'table', playerCount: { min: 2, max: 4 } };
const WORLD = { backend: 'world', world: { maxPlayers: 40 } };
const REALTIME = { backend: 'realtime', playerCount: { min: 1, max: 4 } };

describe('readDistDir — the entry and seat count each backend actually has', () => {
  it('packages a table, whose entry is ui/index.html', () => {
    const files = readDistDir(dist(TABLE, 'index.html'));
    expect(files.has('index.html')).toBe(true);
    expect(files.has('boardsmith.json')).toBe(true);
    expect(files.has('rules.js')).toBe(true);
  });

  it('packages a world, whose entry is ui/world.html and which has no playerCount', () => {
    const files = readDistDir(dist(WORLD, 'world.html'));
    expect(files.has('world.html')).toBe(true);
    expect(files.has('boardsmith.json')).toBe(true);
  });

  it('refuses a table with no index.html, naming the entry that backend needs', () => {
    expect(() => readDistDir(dist(TABLE, null))).toThrow(/ui\/index\.html/);
  });

  it('refuses a world with no world.html, naming the entry that backend needs', () => {
    expect(() => readDistDir(dist(WORLD, null))).toThrow(/ui\/world\.html/);
  });

  it('refuses a table with no playerCount', () => {
    expect(() => readDistDir(dist({ backend: 'table' }, 'index.html'))).toThrow(/playerCount/);
  });

  it('refuses a world with no world.maxPlayers, which is a world’s one seat count', () => {
    expect(() => readDistDir(dist({ backend: 'world' }, 'world.html'))).toThrow(/world\.maxPlayers/);
  });

  it('packages a real-time game as its manifest and its page alone, with no server rules', () => {
    const root = dist(REALTIME, 'index.html');
    mkdirSync(join(root, 'ui', 'assets'));
    writeFileSync(join(root, 'ui', 'assets', 'page.js'), 'startRealtime({});');
    expect([...readDistDir(root).keys()].sort()).toEqual(['assets/page.js', 'boardsmith.json', 'index.html']);
  });

  it('refuses a real-time game with no page or no seat range', () => {
    expect(() => readDistDir(dist(REALTIME, null))).toThrow(/ui\/index\.html/);
    expect(() => readDistDir(dist({ backend: 'realtime' }, 'index.html'))).toThrow(/playerCount/);
  });

  it('still refuses a table with no rules, which only a real-time game goes without', () => {
    const root = dist(TABLE, 'index.html');
    rmSync(join(root, 'rules'), { recursive: true });
    expect(() => readDistDir(root)).toThrow('rules/rules.js not found in dist directory. Run `boardsmith build` first.');
  });

  it('refuses a manifest that names no backend at all', () => {
    expect(() => readDistDir(dist({ playerCount: { min: 2, max: 2 } }, 'index.html'))).toThrow(
      /backend/,
    );
  });
});

describe('readDistDir packages the whole build, dot folders included (#1048)', () => {
  it('keeps files in nested and dot folders, since a build output has nothing to skip', () => {
    const root = dist(TABLE, 'index.html');
    mkdirSync(join(root, 'ui', '.vite'), { recursive: true });
    writeFileSync(join(root, 'ui', '.vite', 'manifest.json'), '{}');
    mkdirSync(join(root, 'cards', 'node_modules'), { recursive: true });
    writeFileSync(join(root, 'cards', 'node_modules', 'ace.png'), 'png');
    const files = readDistDir(root);
    expect(files.has('.vite/manifest.json')).toBe(true);
    expect(files.has('cards/node_modules/ace.png')).toBe(true);
  });

  it('refuses a dist with a link to a folder, naming it, rather than leaving its files out', () => {
    const root = dist(TABLE, 'index.html');
    mkdirSync(join(root, '..', 'shared-art'), { recursive: true });
    writeFileSync(join(root, '..', 'shared-art', 'ace.png'), 'png');
    symlinkSync(join(root, '..', 'shared-art'), join(root, 'cards'));
    expect(() => readDistDir(root)).toThrow(`${join(root, 'cards')} is a link to a folder`);
  });
});

describe('createZip writes entries any unzip tool reads the same way (#853)', () => {
  const header = (zip: Uint8Array) => new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const entryName = (zip: Uint8Array) =>
    new TextDecoder().decode(zip.subarray(30, 30 + header(zip).getUint16(26, true)));

  it('names a nested dist file with forward slashes, the only separator the zip format allows', () => {
    const root = dist(TABLE, 'index.html');
    mkdirSync(join(root, 'cards'));
    writeFileSync(join(root, 'cards', 'ace.png'), 'png');
    const names = new TextDecoder().decode(createZip(readDistDir(root)));
    expect(names).toContain('cards/ace.png');
    expect(names).not.toContain('cards\\ace.png');
  });

  it('marks names as UTF-8 so a non-ASCII file name is not read as code page 437', () => {
    const zip = createZip(new Map([['carte-épée.png', new Uint8Array([1])]]));
    expect(header(zip).getUint16(6, true) & 0x0800).toBe(0x0800);
    const central = zip.length - 22 - 46 - new TextEncoder().encode('carte-épée.png').length;
    expect(header(zip).getUint32(central, true)).toBe(0x02014b50);
    expect(header(zip).getUint16(central + 8, true) & 0x0800).toBe(0x0800);
  });

  it('records the standard CRC-32 of the content', () => {
    const zip = createZip(new Map([['a.txt', new TextEncoder().encode('123456789')]]));
    expect(header(zip).getUint32(14, true)).toBe(0xcbf43926);
  });
});
