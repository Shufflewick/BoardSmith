import { blankComments, bodyField } from '../lib/ledger-entries.js';
import { extractSection } from './build-manifest.js';

export interface SketchChunk {
  slug: string;
  whatItBuilds?: string;
  citations: string | undefined;
  dependsOn: string[] | undefined;
  milestone: string | undefined;
  status: string | undefined;
}

const ORDERED_CHUNK_LIST = '## Ordered Chunk List';

function readDependsOn(entry: string): string[] | undefined {
  const value = bodyField(entry, 'Depends on');
  if (value === undefined) return undefined;
  if (value === '' || value.toLowerCase() === 'none') return [];
  return value
    .split(',')
    .map((s) => s.replace(/`/g, '').trim())
    .filter(Boolean);
}

export function parseSketchChunks(sketch: string): SketchChunk[] {
  const list = blankComments(extractSection(sketch, ORDERED_CHUNK_LIST) ?? '');
  const headings = [...list.matchAll(/^### (\S+)[ \t]*$/gm)];
  return headings.map((match, i) => {
    const entry = list.slice(match.index, i + 1 < headings.length ? headings[i + 1].index : list.length);
    return {
      slug: match[1],
      whatItBuilds: bodyField(entry, 'What it builds'),
      citations: bodyField(entry, 'Citations'),
      dependsOn: readDependsOn(entry),
      milestone: bodyField(entry, 'Milestone'),
      // The derived form's qualifier varies by chunk, so Status is not one fixed label for bodyField.
      status: /^[ \t]*-[ \t]*Status(?: \(derived from [^)]*\))?:[ \t]*(.*?)[ \t]*$/m.exec(entry)?.[1],
    };
  });
}

export function dependencyClosure(chunks: readonly SketchChunk[], slug: string): Set<string> {
  const bySlug = new Map(chunks.map((c, i) => [c.slug, { chunk: c, index: i }]));
  const direct = (s: string): string[] => {
    const found = bySlug.get(s);
    if (!found) return [];
    return found.chunk.dependsOn ?? chunks.slice(0, found.index).map((c) => c.slug);
  };
  const seen = new Set<string>();
  const pending = direct(slug);
  while (pending.length > 0) {
    const next = pending.pop() as string;
    if (seen.has(next) || next === slug) continue;
    seen.add(next);
    pending.push(...direct(next));
  }
  return seen;
}
