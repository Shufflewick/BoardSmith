// Removed lines count as changed, since deleting something is how a reference between chunks breaks (#294).

import { gitOutput } from '../lib/git-output.js';

const SOURCE_EXTENSIONS = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|vue|json)$/;
const NOT_SOURCE = /(?:^|\/)(?:design|tests?|__tests__|node_modules|dist)\/|\.(?:test|spec)\.[a-z]+$|(?:^|\/)package(?:-lock)?\.json$/;

const KEYWORDS = new Set(
  (
    'abstract any as async await boolean break case catch class const continue debugger declare default delete do ' +
    'else enum export extends false finally for from function get if implements import in instanceof interface ' +
    'keyof let module namespace never new null number object of private protected public readonly require return ' +
    'satisfies set static string super switch symbol this throw true try type typeof undefined unknown var void ' +
    'while with yield'
  ).split(' '),
);

const IDENTIFIER = /[A-Za-z_$][\w$]*/g;
const DECLARATION = /\b(?:const|let|var|function|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/g;
const KEY = /^\s*(?:(?:public|private|protected|readonly|static)\s+)*["']?([A-Za-z_$][\w$-]*)["']?\s*[?!]?\s*[:=](?!=)/;
const LITERAL = /(['"`])([A-Za-z][\w-]{2,})\1/g;

interface ChangedSide {
  files: Set<string>;
  names: Map<string, Set<string>>;
  defined: Set<string>;
}

function isSource(path: string): boolean {
  return SOURCE_EXTENSIONS.test(path) && !NOT_SOURCE.test(path);
}

function recordLine(side: ChangedSide, file: string, line: string): void {
  for (const [name] of line.matchAll(IDENTIFIER)) {
    if (name.length < 3 || KEYWORDS.has(name)) continue;
    const files = side.names.get(name) ?? new Set<string>();
    files.add(file);
    side.names.set(name, files);
  }
  for (const m of line.matchAll(DECLARATION)) side.defined.add(m[1]);
  for (const m of line.matchAll(LITERAL)) side.defined.add(m[2]);
  const key = KEY.exec(line)?.[1];
  if (key) side.defined.add(key);
}

const C_ESCAPES: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };

function unquoteGitPath(body: string): string {
  const bytes = Buffer.from(body, 'utf8');
  const out: number[] = [];
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== 92) {
      out.push(bytes[i]);
      continue;
    }
    const next = String.fromCharCode(bytes[++i]);
    if (/[0-7]/.test(next)) {
      out.push(parseInt(bytes.subarray(i, i + 3).toString('latin1'), 8));
      i += 2;
    } else {
      out.push(C_ESCAPES[next]);
    }
  }
  return Buffer.from(out).toString('utf8');
}

// The backreference needs both paths equal, which holds only because changedSideBetween passes --no-renames.
const DIFF_HEADER = /^diff --git (?:"a\/((?:[^"\\]|\\.)*)" "b\/\1"|a\/(.+) b\/\2)$/;

function headerFile(line: string): string {
  const header = DIFF_HEADER.exec(line);
  if (!header) throw new Error(`Could not read the file name in this git diff header, which changedSideBetween should have written: ${line}`);
  return header[1] !== undefined ? unquoteGitPath(header[1]) : header[2];
}

function changedLines(body: string[]): string[] {
  const firstHunk = body.findIndex((line) => line.startsWith('@@'));
  if (firstHunk === -1) return [];
  return body.slice(firstHunk).filter((line) => line.startsWith('+') || line.startsWith('-')).map((line) => line.slice(1));
}

export function changedSide(diff: string): ChangedSide {
  const side: ChangedSide = { files: new Set(), names: new Map(), defined: new Set() };
  for (const section of diff.split(/^(?=diff --git )/m)) {
    const [header, ...body] = section.split('\n');
    if (!header.startsWith('diff --git ')) continue;
    const file = headerFile(header);
    if (!isSource(file)) continue;
    side.files.add(file);
    for (const line of changedLines(body)) recordLine(side, file, line);
  }
  return side;
}

// The flags pin the diff to the form changedSide parses, whatever the user's git diff config says.
export async function changedSideBetween(dir: string, from: string, to: string): Promise<ChangedSide> {
  return changedSide(
    await gitOutput(dir, ['diff', '--unified=0', '--no-renames', '--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/', from, to]),
  );
}

interface SharedName {
  name: string;
  branchFiles: string[];
  mainFiles: string[];
}

interface CrossReferences {
  sharedFiles: string[];
  sharedNames: SharedName[];
}

export function crossReferences(branch: ChangedSide, main: ChangedSide): CrossReferences {
  const sharedFiles = [...branch.files].filter((f) => main.files.has(f)).sort();
  const sharedNames = [...branch.names.keys()]
    .filter((name) => main.names.has(name) && (branch.defined.has(name) || main.defined.has(name)))
    .sort()
    .map((name) => ({
      name,
      branchFiles: [...(branch.names.get(name) as Set<string>)].sort(),
      mainFiles: [...(main.names.get(name) as Set<string>)].sort(),
    }));
  return { sharedFiles, sharedNames };
}

const HEADER = `# Cross-Chunk References

<!-- Written by \`npx --no-install boardsmith-pipeline chunk-merge\` (#294), one entry per merge of a chunk that was built
     at the same time as other chunks. Each entry lists every place the merged chunk's changes
     meet what the main line gained while it was being built. The audit's cross-chunk lens
     (build/audit.md) reads the combined code at each one and replaces "pending" with a verdict:
       - Verdict: no conflict: <why these references are safe>
       - Verdict: conflict: <slug> reopened, <what breaks>   (after \`npx --no-install boardsmith-pipeline chunk-reopen <slug>\`)
     \`npx --no-install boardsmith-pipeline ledger-check\` fails while any verdict is pending, so no chunk closes and no
     further merge lands until every entry is ruled on. -->
`;

const NOTHING_SHARED = 'no conflict: nothing is shared between these chunks\' changes';

function renderRefs(refs: CrossReferences): string[] {
  const files = refs.sharedFiles.length ? refs.sharedFiles.map((f) => `  - ${f}`) : ['  - none'];
  const names = refs.sharedNames.length
    ? refs.sharedNames.map(
        (n) => `  - \`${n.name}\`: this chunk in ${n.branchFiles.join(', ')}; alongside in ${n.mainFiles.join(', ')}`,
      )
    : ['  - none'];
  return ['- Shared files:', ...files, '- Shared names:', ...names];
}

export function appendCrossChunkEntry(
  text: string | undefined,
  entry: { chunk: string; alongside: string[]; refs: CrossReferences },
): string {
  const base = text ?? HEADER;
  const numbers = [...base.matchAll(/^### Merge (\d+)[ \t]*$/gm)].map((m) => Number(m[1]));
  const n = Math.max(0, ...numbers) + 1;
  const shared = entry.refs.sharedFiles.length + entry.refs.sharedNames.length > 0;
  const lines = [
    `### Merge ${n}`,
    `- Chunk: ${entry.chunk}`,
    `- Built alongside: ${entry.alongside.join(', ')}`,
    ...renderRefs(entry.refs),
    `- Verdict: ${shared ? 'pending' : NOTHING_SHARED}`,
  ];
  return `${base.replace(/\s*$/, '\n')}\n${lines.join('\n')}\n`;
}

function verdictProblem(n: string, verdict: string | undefined, chunks: readonly string[]): string | undefined {
  const fix =
    'Run the audit\'s cross-chunk lens (build/audit.md) on the combined code and write its ruling as ' +
    '"- Verdict: no conflict: <why>" or, after `npx --no-install boardsmith-pipeline chunk-reopen <slug>`, ' +
    '"- Verdict: conflict: <slug> reopened, <what breaks>".';
  if (verdict === undefined || verdict === 'pending') {
    return `Merge ${n} has references between chunks built at the same time that have not been reviewed. ${fix}`;
  }
  if (/^no conflict:\s*\S/.test(verdict)) return undefined;
  const conflict = /^conflict:\s*([A-Za-z0-9_-]+) reopened,\s*\S/.exec(verdict);
  if (!conflict) return `Merge ${n} has the verdict "${verdict}", which is not a ruling. ${fix}`;
  if (!chunks.includes(conflict[1])) {
    return `Merge ${n} says ${conflict[1]} was reopened, but there is no chunk ${conflict[1]}. Name the chunk that was reopened.`;
  }
  return undefined;
}

export function checkCrossChunkLedger(
  text: string,
  chunks: readonly string[],
): Array<{ entry: string; detail: string }> {
  const visible = text.replace(/<!--[\s\S]*?-->/g, '');
  const entries = [...visible.matchAll(/^### Merge (\d+)[ \t]*$/gm)];
  return entries.flatMap((m, i) => {
    const body = visible.slice(m.index, i + 1 < entries.length ? entries[i + 1].index : visible.length);
    const verdict = /^- Verdict:[ \t]*(.*)$/m.exec(body)?.[1].trim();
    const problem = verdictProblem(m[1], verdict, chunks);
    return problem ? [{ entry: `Merge ${m[1]}`, detail: problem }] : [];
  });
}
