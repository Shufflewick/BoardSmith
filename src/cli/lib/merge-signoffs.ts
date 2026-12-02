import { promises as fs } from 'node:fs';
import { MERGE_SIGNOFFS_MD, designPath } from './project-paths.js';
import { readIfExists } from './read-if-exists.js';
import { bodyField } from './ledger-entries.js';

export interface MergeSignoff {
  path: string;
  content: string;
  chunks: string[];
  // Names the merge by its two parents, since a merge commit cannot contain its own hash.
  merge: string;
  when: string;
}

const MERGE_CHECKS = 'tests, chunk-check, claim-quote-check';

const HEADER = `# Merge Sign-offs

<!-- MACHINE-OWNED. Written by \`boardsmith chunk-merge\` and by nothing else. Each entry is a
     source file the merge changed after its chunks signed it off (two chunks built at the same
     time both edited it, the merge renumbered its ledger citations, or only its vitest test
     collection changed since a chunk signed it off), as the merge left it.
     The merge re-ran every named chunk's own checks on the combined file and they passed, so the
     sign-off check accepts that edit for each chunk whose sign-off names the file. -->
`;

function parseEntry(path: string, body: string): MergeSignoff {
  const content = bodyField(body, 'Content');
  const chunks = bodyField(body, 'Chunks');
  const merge = bodyField(body, 'Merge');
  const when = bodyField(body, 'When');
  if (!content || !chunks || !merge || !when) {
    throw new Error(
      `design/${MERGE_SIGNOFFS_MD}'s entry for ${path} is missing a Content, Chunks, Merge or When ` +
        `line, so what the merge vouched for cannot be read. Restore the file from git; it is ` +
        `written only by \`boardsmith chunk-merge\`.`,
    );
  }
  return { path, content, chunks: chunks.split(',').map((c) => c.trim()), merge, when };
}

export async function readMergeSignoffs(projectDir: string): Promise<MergeSignoff[]> {
  const text = await readIfExists(designPath(projectDir, MERGE_SIGNOFFS_MD), (path) => fs.readFile(path, 'utf-8'));
  if (text === undefined) return [];
  const parts = text.split(/^### (.+?)[ \t]*$/m);
  const entries: MergeSignoff[] = [];
  for (let i = 1; i < parts.length; i += 2) entries.push(parseEntry(parts[i], parts[i + 1] ?? ''));
  return entries;
}

function renderEntry(entry: MergeSignoff): string {
  return [
    `### ${entry.path}`,
    `- Content: ${entry.content}`,
    `- Chunks: ${entry.chunks.join(', ')}`,
    `- Merge: ${entry.merge}`,
    `- When: ${entry.when}`,
    `- Checks: ${MERGE_CHECKS}`,
    '',
  ].join('\n');
}

export function appendMergeSignoffs(existing: string | undefined, entries: MergeSignoff[]): string {
  const base = existing ?? HEADER;
  return [base.endsWith('\n') ? base : `${base}\n`, ...entries.map(renderEntry)].join('\n');
}
