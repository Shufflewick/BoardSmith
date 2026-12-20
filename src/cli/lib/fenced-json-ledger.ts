import { promises as fs } from 'node:fs';
import { dirname } from 'node:path';
import { posixRelative } from './posix-path.js';
import { atomicWriteFile } from './atomic-write-file.js';
import { readIfExists } from './read-if-exists.js';
import { isRecord } from '../../utils/is-record.js';

export interface FencedJsonLedgerFile {
  projectDir: string;
  path: string;
  begin: string;
  end: string;
  name: string;
  remedy: string;
  heading: string;
}

export async function writeFencedJsonLedger(
  file: FencedJsonLedgerFile,
  records: readonly unknown[],
): Promise<{ ledgerPath: string }> {
  const body = records.map((r) => `${JSON.stringify(r)}\n`).join('');
  await fs.mkdir(dirname(file.path), { recursive: true });
  await atomicWriteFile(file.path, `${file.heading}\n\n${file.begin}\n${body}${file.end}\n`);
  return { ledgerPath: posixRelative(file.projectDir, file.path) };
}

// A field holding a ledger's own fence would end the fenced body early and orphan every record after it.
export function fieldWithFenceMarker(
  fields: readonly (readonly [field: string, value: string])[],
  markers: readonly string[],
): { field: string; marker: string } | undefined {
  for (const [field, value] of fields) {
    const marker = markers.find((m) => value.includes(m));
    if (marker !== undefined) return { field, marker };
  }
  return undefined;
}

export async function readFencedJsonLedger<T>(
  file: FencedJsonLedgerFile,
  read: (record: Record<string, unknown>) => T,
): Promise<T[]> {
  const text = await readIfExists(file.path, (path) => fs.readFile(path, 'utf-8'));
  if (text === undefined) return [];
  const where = `Malformed ${file.name} ledger at ${posixRelative(file.projectDir, file.path)}`;
  const beginIdx = text.indexOf(file.begin);
  const endIdx = text.indexOf(file.end);
  if (beginIdx === -1 || endIdx === -1) {
    throw new Error(`${where}: missing begin/end fence.`);
  }
  if (beginIdx > endIdx) {
    throw new Error(`${where}: the end fence appears before the begin fence.`);
  }
  return text
    .slice(beginIdx + file.begin.length, endIdx)
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .map((line, i) => {
      let raw: unknown;
      try {
        raw = JSON.parse(line);
      } catch {
        throw new Error(`${where} (record ${i + 1}): not valid JSON.\n${file.remedy}`);
      }
      try {
        return read(isRecord(raw) ? raw : {});
      } catch (err) {
        throw new Error(`${where} (record ${i + 1}): ${(err as Error).message}\n${file.remedy}`);
      }
    });
}

