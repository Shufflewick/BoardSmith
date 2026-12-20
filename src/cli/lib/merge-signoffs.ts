import { promises as fs } from 'node:fs';
import { MERGE_SIGNOFFS_MD, designPath } from './project-paths.js';
import { readIfExists } from './read-if-exists.js';
import { bodyField } from './ledger-entries.js';

export type MergeSignoff = {
  path: string;
  content: string;
  chunks: string[];
  when: string;
} & ({ merge: string } | { fix: string });

const MERGE_CHECKS = 'tests, chunk-check, claim-quote-check';

const HEADER = `# Merge Sign-offs

<!-- MACHINE-OWNED. Written by \`npx --no-install boardsmith-pipeline chunk-merge\` and \`npx --no-install boardsmith-pipeline fix-signoff\`.
     Each entry records a file as it was when the named chunks passed their checks. -->
`;

function parseEntry(path: string, body: string): MergeSignoff {
  const content = bodyField(body, 'Content');
  const chunks = bodyField(body, 'Chunks');
  const merge = bodyField(body, 'Merge');
  const fix = bodyField(body, 'Fix');
  const when = bodyField(body, 'When');
  const source = merge && !fix ? { merge } : fix && !merge ? { fix } : undefined;
  if (!content || !chunks || !when || !source) {
    throw new Error(
      `design/${MERGE_SIGNOFFS_MD}'s entry for ${path} is missing a Content, Chunks, Merge or When ` +
        `line or has conflicting Merge and Fix lines. Restore the file from git. It is ` +
        `written by \`npx --no-install boardsmith-pipeline chunk-merge\` and \`npx --no-install boardsmith-pipeline fix-signoff\`.`,
    );
  }
  return { path, content, chunks: chunks.split(',').map((c) => c.trim()), when, ...source };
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
    'fix' in entry ? `- Fix: ${entry.fix}` : `- Merge: ${entry.merge}`,
    `- When: ${entry.when}`,
    `- Checks: ${MERGE_CHECKS}${'fix' in entry ? ', typecheck' : ''}`,
    '',
  ].join('\n');
}

export function appendMergeSignoffs(existing: string | undefined, entries: MergeSignoff[]): string {
  const base = existing ?? HEADER;
  return [base.endsWith('\n') ? base : `${base}\n`, ...entries.map(renderEntry)].join('\n');
}
