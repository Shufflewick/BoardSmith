import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postcss from 'postcss';
import ts from 'typescript';
import { parse as parseSfc } from 'vue/compiler-sfc';
import { scanTestCitations } from '../src/cli/commands/trace-check.ts';
import { publicJsDocBlocks, vueAsScript } from './public-jsdoc.test-helper.mjs';
import { trackedFiles } from './tracked-files.test-helper.mjs';

// Links the files this check reads, so `vitest run --changed` runs it when one changes; nothing loads (#1504).
import.meta.glob(['/src/**/*.{ts,mts,cts,js,mjs,cjs,vue,css}', '/scripts/**/*.{ts,mts,cts,js,mjs,cjs}', '!/{src,scripts}/**/__fixtures__/**']);

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const SCANNED = /\.(?:[mc]?[jt]s|vue|css)$/;
const NOT_CODE = /(?:^|\/)__fixtures__\/|\.fixture\./;

const NOT_PUBLIC = 'not reachable from a package.json export; make it a one-line // why or delete it.';
const TOO_LONG = 'longer than one line; keep one line that says why, or delete it.';
const DIVIDER = 'a divider line; delete it.';

const TOOL_READS = [
  /^\/\/\/\s*<reference\b/,
  /@ts-expect-error\b/,
  /@vitest-environment\s/,
  /^\/\/\s*Dynamic import:\s*\S/,
  /\bfallow-ignore/,
  /\beslint-(?:disable|enable)\b.*\s--\s/s,
  /^\/\/\s*boardsmith-mutate-equivalent:/,
  /^\/\/\s*@platform-limit\s/,
];
// fallow counts an export these tags mark as used.
const VISIBILITY_TAGS_ONLY = /^\/\*\*\s*(?:@(?:internal|public|alpha|beta|expected-unused)\b\s*)+\*\/$/;
// In a plain JavaScript file these type the signature, and removing them widens it.
const JS_TYPE_TAG = /@(?:type|typedef|callback|template|satisfies|import)\b|@(?:param|returns?)\s*\{/;
const citesAnything = (text) => {
  const { claims, rulings } = scanTestCitations(text);
  return claims.length + rulings.length > 0;
};
const DIVIDER_LINE = /([-=*#~_─━═])\1{3,}/;
const QUOTED_COLOUR = /(['"`])#(?:\d{3}|\d{6}|\d{8})\1/g;
const QUOTED_LABEL = /"[A-Za-z]+ #\d+"/g;
const citesTicket = (text) => /(?<!&)#\d+\b/.test(text.replace(QUOTED_COLOUR, '').replace(QUOTED_LABEL, ''));

// Scanning only between the syntax tree's nodes means text in a string, template or regex is never a comment.
function scriptComments(path, text) {
  const kind = /\.[mc]?js$/.test(path) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind);
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, text);
  const comments = [];
  const scan = (from, to) => {
    if (from >= to) return;
    scanner.resetTokenState(from);
    while (scanner.getTokenEnd() < to) {
      const token = scanner.scan();
      if (token === ts.SyntaxKind.EndOfFileToken) break;
      if (token === ts.SyntaxKind.SingleLineCommentTrivia || token === ts.SyntaxKind.MultiLineCommentTrivia) {
        comments.push({ pos: scanner.getTokenStart(), text: scanner.getTokenText(), script: true, javaScript: kind === ts.ScriptKind.JS });
      }
    }
  };
  const visit = (node) => {
    const children = [];
    ts.forEachChild(node, (child) => void children.push(child));
    if (children.length === 0) return scan(node.pos, node.getStart(source));
    let cursor = node.pos;
    for (const child of children) {
      scan(cursor, child.pos);
      visit(child);
      cursor = child.end;
    }
    scan(cursor, node.end);
  };
  visit(source);
  return comments;
}

function vueComments(path, text) {
  const { descriptor } = parseSfc(text);
  const script = descriptor.scriptSetup ?? descriptor.script;
  const comments = script ? scriptComments(`${path}.${script.lang ?? 'js'}`, vueAsScript(text)) : [];
  const visit = (node) => {
    if (node.type === 3) comments.push({ pos: node.loc.start.offset, text: node.loc.source });
    node.children?.forEach(visit);
  };
  if (descriptor.template?.ast) visit(descriptor.template.ast);
  for (const style of descriptor.styles) comments.push(...styleComments(style.content, style.loc.start.offset));
  return comments.sort((a, b) => a.pos - b.pos);
}

function styleComments(css, offset = 0) {
  const comments = [];
  postcss.parse(css).walkComments((comment) => {
    comments.push({ pos: offset + comment.source.start.offset, text: css.slice(comment.source.start.offset, comment.source.end.offset) });
  });
  return comments;
}

function lineLocator(text) {
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') lineStarts.push(i + 1);
  return (pos) => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (lineStarts[middle] <= pos) low = middle;
      else high = middle - 1;
    }
    return { line: low + 1, startsLine: text.slice(lineStarts[low], pos).trim() === '' };
  };
}

const isJsDoc = (comment) => comment.script && comment.text.startsWith('/**') && !comment.text.startsWith('/**/');

function ruleBroken(comment, publicStarts) {
  if (isJsDoc(comment)) {
    const allowed = publicStarts.has(comment.pos) || VISIBILITY_TAGS_ONLY.test(comment.text) || (comment.javaScript && JS_TYPE_TAG.test(comment.text));
    return allowed ? undefined : NOT_PUBLIC;
  }
  if (comment.text.includes('\n')) return TOO_LONG;
  return DIVIDER_LINE.test(comment.text) ? DIVIDER : undefined;
}

function continueRun(run, line, findings) {
  if (run?.end !== line - 1) return { start: line, end: line, reported: false };
  if (!run.reported) findings.push({ line: run.start, reason: TOO_LONG });
  return { start: run.start, end: line, reported: true };
}

function commentsIn(path, text) {
  if (path.endsWith('.vue')) return vueComments(path, text);
  return path.endsWith('.css') ? styleComments(text) : scriptComments(path, text);
}

const readByATool = (comment, isTest) => TOOL_READS.some((pattern) => pattern.test(comment.text)) || (isTest && citesAnything(comment.text));

function commentFindings(path, text, publicStarts = new Set()) {
  const comments = commentsIn(path, text);
  const locate = lineLocator(text);
  const isTest = /\.test(?:-helper)?\./.test(path);
  const findings = [];
  let run;
  for (const comment of comments) {
    if (readByATool(comment, isTest)) continue;
    const { line, startsLine } = locate(comment.pos);
    const reason = ruleBroken(comment, publicStarts);
    if (reason) findings.push({ line, reason });
    run = startsLine && !reason && !isJsDoc(comment) ? continueRun(run, line, findings) : undefined;
  }
  return findings.sort((a, b) => a.line - b.line);
}

describe('commentFindings', () => {
  it('allows a one-line why, before code or after it', () => {
    const source = ['// The server sorts these, so order is stable.', 'const a = 1; // seconds, not ms', 'const b = 2;'].join('\n');
    expect(commentFindings('a.ts', source)).toEqual([]);
  });

  it('refuses a block comment over two lines, and two line comments in a row', () => {
    const source = ['/* one', '   two */', 'const a = 1;', '// one', '// two', '// three', 'const b = 2;'].join('\n');
    expect(commentFindings('a.ts', source)).toEqual([
      { line: 1, reason: TOO_LONG },
      { line: 4, reason: TOO_LONG },
    ]);
  });

  it('refuses a divider line', () => {
    expect(commentFindings('a.ts', '// ---------- Helpers ----------\nconst a = 1;')).toEqual([{ line: 1, reason: DIVIDER }]);
  });

  it('refuses a JSDoc block that is not public, and keeps one that is, whatever it says', () => {
    const source = ['/** Not public. */', 'function a() {}', '/**', ' * Public.', ' *', ' * ---------', ' */', 'export function b() {}'].join('\n');
    expect(commentFindings('a.ts', source, new Set([source.indexOf('/**\n')]))).toEqual([{ line: 1, reason: NOT_PUBLIC }]);
  });

  it('reads comments where a syntax tree puts them, not inside strings and templates', () => {
    const source = ['const a = "/* not a comment */";', 'const b = `// nor', '// this`;', 'const c = /\\/\\/ nor this/;'].join('\n');
    expect(commentFindings('a.ts', source)).toEqual([]);
  });

  it('reads a comment trailing a statement and one before a closing brace', () => {
    const source = ['function a() {', '  return 1; /* one', '  two */', '  /** three */', '}'].join('\n');
    expect(commentFindings('a.ts', source)).toEqual([
      { line: 2, reason: TOO_LONG },
      { line: 4, reason: NOT_PUBLIC },
    ]);
  });

  it('leaves alone the comments tools read', () => {
    const source = [
      '#!/usr/bin/env node',
      '/// <reference path="./global.d.ts" />',
      '// @vitest-environment jsdom',
      '// Dynamic import: after vi.resetModules(), so it loads fresh.',
      '// @ts-expect-error the test passes a wrong type on purpose',
      '/* eslint-disable no-console',
      '   -- a CLI prints */',
      '// fallow-ignore-next-line unused-class-member',
      '// boardsmith-mutate-equivalent: <mutant> -- why',
      '/** @internal */',
      'export const a = 1;',
    ].join('\n');
    expect(commentFindings('a.mjs', source)).toEqual([]);
  });

  it('keeps a platform-limit marker below its why, which ShufflewickPub reads', () => {
    expect(commentFindings('a.ts', ['// Copied from the platform, which refuses more.', '// @platform-limit MAX', 'const MAX = 25;'].join('\n'))).toEqual([]);
  });

  it('keeps JSDoc types in a plain JavaScript file', () => {
    const source = ['/**', ' * @param {string} name', ' * @returns {number}', ' */', 'export function a(name) { return name.length; }'].join('\n');
    expect(commentFindings('a.js', source)).toEqual([]);
    expect(commentFindings('a.ts', source)).toEqual([{ line: 1, reason: NOT_PUBLIC }]);
  });

  it('keeps a test citation, which `boardsmith test` reads', () => {
    const claim = ['// Covers claims 3 and 4: the dealer', '// shuffles before the deal.', "it('deals', () => {});"].join('\n');
    const ruling = ['// Ruling 5: the reserve price is hidden', '// and only the seller sees it.', "it('hides', () => {});"].join('\n');
    expect(commentFindings('a.test.ts', claim)).toEqual([]);
    expect(commentFindings('a.test.ts', ruling)).toEqual([]);
  });

  it('refuses prose after a visibility tag', () => {
    expect(commentFindings('a.ts', '/** @internal */\nexport const a = 1;')).toEqual([]);
    expect(commentFindings('a.ts', '/** @internal Rebuilds the view. */\nexport const a = 1;')).toEqual([{ line: 1, reason: NOT_PUBLIC }]);
  });

  it('places the second Vue script after a character outside the BMP in the first', () => {
    const source = ['<script lang="ts">', "export const icon = '🚫';", '</script>', '<script setup lang="ts">', '// one', '// two', 'const a = 1;', '</script>'].join('\n');
    expect(commentFindings('A.vue', source)).toEqual([{ line: 5, reason: TOO_LONG }]);
  });

  it('keeps JSDoc types in a plain JavaScript Vue script', () => {
    const source = ['<script>', "/** @type {import('vue').PropType<string>} */", 'export const a = String;', '</script>'].join('\n');
    expect(commentFindings('A.vue', source)).toEqual([]);
  });

  it('reads a Vue file: script, template and style', () => {
    const source = [
      '<script setup lang="ts">',
      '/** Not public. */',
      'const a = 1;',
      '</script>',
      '<template>',
      '  <!-- one',
      '       two -->',
      '  <div><!-- ======== --></div>',
      '</template>',
      '<style scoped>',
      '/* one */',
      '/* two */',
      '.a {}',
      '</style>',
    ].join('\n');
    expect(commentFindings('A.vue', source)).toEqual([
      { line: 2, reason: NOT_PUBLIC },
      { line: 6, reason: TOO_LONG },
      { line: 8, reason: DIVIDER },
      { line: 11, reason: TOO_LONG },
    ]);
  });
});

// Slow on a busy machine, so it runs at collection, where no test timeout applies (#354).
const publicBlocks = publicJsDocBlocks();
const scanned = trackedFiles(['src', 'scripts']).filter((path) => SCANNED.test(path) && !NOT_CODE.test(path));
const findings = scanned.flatMap((path) => {
  const publicStarts = new Set((publicBlocks.get(path) ?? []).map((block) => block.pos));
  return commentFindings(path, readFileSync(join(ROOT, path), 'utf-8'), publicStarts).map(({ line, reason }) => `${path}:${line}  ${reason}`);
});

describe('citesTicket', () => {
  it('finds a ticket number however it is written', () => {
    for (const text of ['/** Fixed in (#1897). */', '/** The private half (#3). */', '/** See `#1897`. */', '/** ShufflewickPub#423 */', "/** '#12' */"]) expect(citesTicket(text), text).toBe(true);
  });

  it('leaves a colour, an HTML entity and a quoted label alone', () => {
    for (const text of ["/** Defaults to '#333'. */", '/** `#000000` or `#e74c3c` */', '/** &#123; */', '/** Shown as "Guards #1" up to "Guards #10". */']) expect(citesTicket(text), text).toBe(false);
  });
});

describe('public JSDoc (#1889)', () => {
  const publicText = (path, needle) =>
    (publicBlocks.get(path) ?? []).map(({ pos, end }) => readFileSync(join(ROOT, path), 'utf-8').slice(pos, end)).filter((text) => text.includes(needle));

  it('holds the blocks tests read verbatim', () => {
    expect(publicText('src/engine/action/action-builder.ts', 'group(')).not.toEqual([]);
    expect(publicText('src/testing/debug.ts', 'toDebugString(')).not.toEqual([]);
  });

  it('holds an exported Vue component’s props', () => {
    expect(publicBlocks.get('src/ui/components/GameShell.vue')?.length).toBeGreaterThan(0);
  });

  it('holds the members of a class an unannotated export infers', () => {
    expect(publicText('src/client/audio.ts', 'Returns the unsubscribe')).not.toEqual([]);
  });

  it('leaves out a private member', () => {
    expect(publicText('src/runtime/runner.ts', 'checking it for the open step')).toEqual([]);
  });

  it('cites no ticket, which means nothing in a game author’s editor', () => {
    const notTrimmed = /^src\/(?:ui|session|runtime|testing|bot|bot-trainer|cli|client|contract|eslint-plugin|persistence|sim|types|utils|vite-config)\//;
    const citations = [...publicBlocks].filter(([path]) => !notTrimmed.test(path)).flatMap(([path, blocks]) => {
      const text = readFileSync(join(ROOT, path), 'utf-8');
      return blocks.filter(({ pos, end }) => citesTicket(text.slice(pos, end))).map(({ pos }) => `${path}:${text.slice(0, pos).split('\n').length}`);
    });
    expect(citations, 'Say the rule the ticket decided, not its number.').toEqual([]);
  });
});

describe('the comment rules (#1889)', () => {
  it('hold in every file', () => {
    expect(
      findings,
      'These comments restate code or carry history. Keep a comment only when it says what the code cannot '
        + '(a non-obvious why, a hazard, a constraint, a platform quirk), in one line. '
        + 'JSDoc stays only on what a package.json export reaches, which game authors see as hover text.',
    ).toEqual([]);
  });
});
