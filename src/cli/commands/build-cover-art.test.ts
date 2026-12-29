import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { buildProject } from './build.js';
import { readDistDir } from '../lib/zip.js';
import { jpegBytes, pngBytes } from '../lib/cover-art.test-helper.js';
import { steppedProject } from './stepped-project.test-helper.js';

const ART = {
  'art/backdrop.jpg': jpegBytes(1500, 500),
  'art/logo.png': pngBytes(1500, 1500, 'rgba'),
  'public/box.png': pngBytes(280, 280, 'rgba'),
};

function project(art: Record<string, unknown>): string {
  const dir = steppedProject();
  const config = JSON.parse(readFileSync(join(dir, 'boardsmith.json'), 'utf-8')) as Record<string, unknown>;
  writeFileSync(join(dir, 'boardsmith.json'), JSON.stringify({ ...config, ...art }));
  for (const [path, bytes] of Object.entries(ART)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), bytes);
  }
  return dir;
}

async function build(dir: string): Promise<unknown> {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    await buildProject(dir, {});
    return undefined;
  } catch (thrown) {
    return thrown;
  } finally {
    log.mockRestore();
  }
}

function manifest(dir: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(dir, 'dist', 'boardsmith.json'), 'utf-8'));
}

const withArt = project({ backdrop: './art/backdrop.jpg', logo: 'art/logo.png', box: 'public/box.png' });
const withArtError = await build(withArt);

const withoutArt = project({});
const withoutArtError = await build(withoutArt);

const missingArt = project({ logo: 'art/missing.png' });
const missingArtError = await build(missingArt);

describe('boardsmith build packs declared cover art (#1630)', () => {
  it('writes each declared path into the manifest, normalised', () => {
    expect(withArtError).toBeUndefined();
    expect(manifest(withArt)).toMatchObject({ backdrop: 'art/backdrop.jpg', logo: 'art/logo.png', box: 'public/box.png' });
  });

  it('packs each file in bundle.zip at the path the manifest names, byte for byte', () => {
    const files = readDistDir(join(withArt, 'dist'));
    const packed = JSON.parse(new TextDecoder().decode(files.get('boardsmith.json')));
    for (const key of ['backdrop', 'logo', 'box']) {
      const path = packed[key] as string;
      expect([...files.get(path)!], path).toEqual([...ART[path as keyof typeof ART]]);
    }
  });

  it('leaves a game that declares no art without any art field', () => {
    expect(withoutArtError).toBeUndefined();
    const built = manifest(withoutArt);
    for (const key of ['backdrop', 'logo', 'box']) expect(built).not.toHaveProperty(key);
  });

  it('fails, naming the field and file, when declared art does not exist', () => {
    expect(String(missingArtError)).toMatch(/boardsmith\.json "logo"[\s\S]*art\/missing\.png/);
  });

  it('leaves no output publish would take for a whole build when it fails (#2228)', () => {
    expect(() => readDistDir(join(missingArt, 'dist'))).toThrow('index.html not found in dist directory.');
  });
});
