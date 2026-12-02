interface MarkedDocBlock {
  readonly doc: string;
  readonly path: string | undefined;
  readonly code: string;
}

const MARKER = /<!-- typecheck: ([a-z-]+)(?: (\S+))? -->\r?\n```[a-z]*\r?\n([\s\S]*?)```/g;
const ANY_MARKER = /^<!-- typecheck:/gm;

const KNOWN_KINDS = ['game', 'board'] as const;

export function parseMarkedBlocks(file: string, text: string, kind: string): MarkedDocBlock[] {
  const blocks = [...text.matchAll(MARKER)];
  const markers = text.match(ANY_MARKER)?.length ?? 0;
  if (markers !== blocks.length) {
    throw new Error(
      `${file} has ${markers} "<!-- typecheck: ... -->" lines but only ${blocks.length} sit directly ` +
        'above a fenced code block. Put each marker on the line right before the block it names.',
    );
  }
  for (const [, blockKind] of blocks) {
    if (!(KNOWN_KINDS as readonly string[]).includes(blockKind)) {
      throw new Error(
        `${file} marks a block "${blockKind}", which no gate compiles. Use one of ` +
          `${KNOWN_KINDS.map((known) => `"${known}"`).join(', ')}.`,
      );
    }
  }
  const doc = file.replace(/\.md$/, '');
  return blocks.filter(([, blockKind]) => blockKind === kind).map(([, , path, code]) => ({ doc, path, code }));
}

export function unmarkedFileBlocks(text: string): number[] {
  const lines = text.split(/\r?\n/);
  const unmarked: number[] = [];
  let open: number | undefined;
  lines.forEach((line, i) => {
    if (!line.startsWith('```')) return;
    if (open === undefined) {
      open = i;
      return;
    }
    const fileStart = FILE_START[lines[open].slice(3).trim()];
    const isFile = lines.slice(open + 1, i).some((code) => fileStart?.test(code));
    if (isFile && !COMPILED_MARKER.test(lines[open - 1] ?? '')) unmarked.push(open + 1);
    open = undefined;
  });
  return unmarked;
}

// Any line, not only the first: comments, indents or a template above it must not hide a file.
const IMPORT_LINE = /^\s*import\s/;
const FILE_START: Record<string, RegExp> = { ts: IMPORT_LINE, typescript: IMPORT_LINE, vue: /^\s*<script\b/ };

// A `doc-test: file` block is compiled by the doc's own test (docs/balance-simulator.test.ts, #556).
const COMPILED_MARKER = /^<!-- (typecheck:|doc-test: file )/;

const MARKED_DOCS = import.meta.glob<string>(['/docs/*.md', '/docs/api/*.md', '/src/cli/slash-command/aspects/*.md'], {
  eager: true,
  import: 'default',
});

export function markedDocBlocks(kind: string): MarkedDocBlock[] {
  return Object.entries(MARKED_DOCS).flatMap(([path, text]) => parseMarkedBlocks(path.slice(1), text, kind));
}

export function gameBlockFiles(blocks: readonly MarkedDocBlock[]): Map<string, string> {
  const files = new Map<string, string>();
  for (const block of blocks) {
    if (!block.path) {
      throw new Error(
        `${block.doc}.md marks a block "<!-- typecheck: game -->" without a path. Name the file the block ` +
          'is, e.g. "<!-- typecheck: game src/rules/actions.ts -->", so the blocks it imports resolve.',
      );
    }
    if (!block.path.endsWith('.ts')) {
      throw new Error(
        `${block.doc}.md marks "${block.path}" as game code, but only .ts game files are compiled. ` +
          'Name a .ts path, or mark a .vue board with "<!-- typecheck: board -->" instead.',
      );
    }
    const file = `${block.doc}/${block.path}`;
    if (files.has(file)) {
      throw new Error(
        `${block.doc}.md marks two blocks "${block.path}", so one would overwrite the other unseen. ` +
          'Give each block its own path.',
      );
    }
    files.set(file, block.code);
  }
  return files;
}
