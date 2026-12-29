import { createHash } from 'node:crypto';
import { crc32, deflateRawSync } from 'node:zlib';
import { readFileSync, existsSync } from 'node:fs';
import { listFiles } from './source-files.js';
import { posixRelative } from './posix-path.js';

type PackagedBackend = 'table' | 'world' | 'realtime';

// A world ships world.html and no playerCount, and a real-time game ships no rules.js, so what is checked depends on the backend (#188).
function packagedBackend(manifest: Record<string, unknown>, files: ReadonlyMap<string, Uint8Array>): PackagedBackend {
  const backend = manifest.backend;
  if (backend !== 'table' && backend !== 'world' && backend !== 'realtime') {
    throw new Error(
      'boardsmith.json must declare a backend of "table", "world" or "realtime". ' +
        `Got: ${JSON.stringify(backend)}. Rebuild with \`boardsmith build\`.`,
    );
  }
  const entry = backend === 'world' ? 'world.html' : 'index.html';
  if (!files.has(entry)) {
    throw new Error(`${entry} not found in dist directory. Run \`boardsmith build\` first.`);
  }
  assertSeatCount(backend, manifest);
  return backend;
}

function assertSeatCount(backend: PackagedBackend, manifest: Record<string, unknown>): void {
  if (backend !== 'world') {
    const seats = manifest.playerCount as { min?: number; max?: number } | undefined;
    if (seats?.min && seats?.max) return;
    throw new Error(
      `boardsmith.json must contain playerCount with min and max fields. Got: ${JSON.stringify(seats)}`,
    );
  }

  const world = manifest.world as { maxPlayers?: number } | undefined;
  if (world?.maxPlayers) return;
  throw new Error(
    `boardsmith.json must contain world.maxPlayers for a world backend. Got: ${JSON.stringify(world)}`,
  );
}

// The build output is the upload, file for file; checked here so publish and verify never send or hash an incomplete one.
export function readDistDir(distDir: string): Map<string, Uint8Array> {
  if (!existsSync(distDir)) {
    throw new Error(`dist directory not found: ${distDir}\nRun \`boardsmith build\` first.`);
  }
  const files = new Map(listFiles(distDir, { sourceTree: false }).map((path) => [posixRelative(distDir, path), readFileSync(path)] as const));
  const manifest = files.get('boardsmith.json');
  if (manifest === undefined) throw new Error('boardsmith.json not found in dist directory. Run `boardsmith build` first.');
  if (packagedBackend(JSON.parse(manifest.toString('utf-8')), files) !== 'realtime') {
    const rules = files.get('rules.js');
    if (rules === undefined) throw new Error('rules.js not found in dist directory. Run `boardsmith build` first.');
    if (rules.length === 0) throw new Error('rules.js is empty. Build may have failed.');
  }
  return files;
}

export function bundleDigest(files: Map<string, Uint8Array>): string {
  const hash = createHash('sha256');
  for (const path of [...files.keys()].sort()) hash.update(`${path}\0${files.get(path)!.length}\0`).update(files.get(path)!);
  return hash.digest('hex');
}

const UTF8_NAME = 0x0800;

export function createZip(files: Map<string, Uint8Array>): Uint8Array {
  const encoder = new TextEncoder();
  const entries: {
    name: Uint8Array;
    compressed: Uint8Array;
    uncompressedSize: number;
    crc: number;
    offset: number;
  }[] = [];

  let offset = 0;
  const parts: Uint8Array[] = [];

  for (const [filename, content] of files) {
    const nameBytes = encoder.encode(filename);
    const compressed = deflateRawSync(content);
    const crc = crc32(content);

    const header = new ArrayBuffer(30);
    const hv = new DataView(header);
    hv.setUint32(0, 0x04034b50, true);
    hv.setUint16(4, 20, true);
    hv.setUint16(6, UTF8_NAME, true);
    hv.setUint16(8, 8, true);
    hv.setUint16(10, 0, true);
    hv.setUint16(12, 0, true);
    hv.setUint32(14, crc, true);
    hv.setUint32(18, compressed.length, true);
    hv.setUint32(22, content.length, true);
    hv.setUint16(26, nameBytes.length, true);
    hv.setUint16(28, 0, true);

    entries.push({ name: nameBytes, compressed, uncompressedSize: content.length, crc, offset });

    const headerBytes = new Uint8Array(header);
    parts.push(headerBytes, nameBytes, compressed);
    offset += headerBytes.length + nameBytes.length + compressed.length;
  }

  const centralStart = offset;
  for (const entry of entries) {
    const cdh = new ArrayBuffer(46);
    const cv = new DataView(cdh);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, UTF8_NAME, true);
    cv.setUint16(10, 8, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, entry.crc, true);
    cv.setUint32(20, entry.compressed.length, true);
    cv.setUint32(24, entry.uncompressedSize, true);
    cv.setUint16(28, entry.name.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, entry.offset, true);

    parts.push(new Uint8Array(cdh), entry.name);
    offset += 46 + entry.name.length;
  }

  const centralSize = offset - centralStart;

  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, centralStart, true);
  ev.setUint16(20, 0, true);
  parts.push(new Uint8Array(eocd));

  const totalLength = parts.reduce((sum, p) => sum + p.length, 0);
  const result = new Uint8Array(totalLength);
  let pos = 0;
  for (const part of parts) {
    result.set(part, pos);
    pos += part.length;
  }
  return result;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
