import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function sha256Hex(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

// Hashes the committed form: with core.autocrlf=true git checks the same blob out with CRLF (#2104).
export function codeHash(content: Buffer): string {
  return sha256Hex(Buffer.from(content.toString('latin1').replaceAll('\r\n', '\n'), 'latin1'));
}

export function filesContentHash(root: string, paths: readonly string[]): string {
  const hash = createHash('sha256');
  for (const path of [...paths].sort()) {
    const content = readFileSync(join(root, path));
    hash.update(`${path}\0${content.length}\0`);
    hash.update(content);
  }
  return hash.digest('hex');
}
