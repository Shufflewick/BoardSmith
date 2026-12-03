import { describe, it, expect } from 'vitest';
import type { Command } from 'commander';
import { createProgram } from './cli.js';

// Imported, not read from disk, so `vitest run --changed` links this test to the Markdown it checks (#1370).
// The migration guide names removed commands on purpose.
const MARKDOWN = import.meta.glob<string>(
  ['/src/cli/slash-command/**/*.md', '/docs/**/*.md', '!/docs/migration-guide.md', '/README.md'],
  { eager: true, import: 'default' },
);
// `--changed` drops `?raw` imports, so it reruns this test only for the CLI sources createProgram imports.
const SOURCES = import.meta.glob<string>(['/src/cli/**/*.ts', '!**/*.test.ts', '!**/*.test-helper.ts'], {
  eager: true,
  query: '?raw',
  import: 'default',
});

interface Invocation {
  text: string;
  // A command line must run whole; a code span may name a command by part of it (`boardsmith verify --chunk`).
  whole: boolean;
}

// A `<placeholder>` is one word however many words it holds; quotes group as the shell groups them.
const WORD = /(?:<[^>]*>|"[^"]*"|'[^']*'|[^\s<"'])+/g;
const SHELL_END = new Set(['|', '||', '&&', ';', '>', '2>&1', '#']);
const COMMAND = /^(?:npx\s+)?boardsmith\s/;
const FENCED_COMMAND = /(?:^|&&)\s*(?:\$\s+)?((?:npx\s+)?boardsmith\s.*)$/;

function markdownInvocations(markdown: string): Invocation[] {
  const found: Invocation[] = [];
  const prose = markdown.replace(/^ *(`{3,}|~{3,})[^\n]*\n([\s\S]*?)^ *\1/gm, (_, _fence, body: string) => {
    for (const line of body.replace(/\\\n\s*/g, ' ').split('\n')) {
      const command = FENCED_COMMAND.exec(line)?.[1];
      if (command) found.push({ text: command, whole: true });
    }
    return '';
  });
  for (const [, , span] of prose.matchAll(/(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g)) {
    const text = span.trim().replace(/\s+/g, ' ');
    if (COMMAND.test(text)) found.push({ text, whole: false });
  }
  return found;
}

// Code spans in messages: escaped inside template literals, plain inside quoted strings; `${x}` stands for one word.
function sourceInvocations(source: string): Invocation[] {
  const spans = [
    ...source.matchAll(/\\`((?:npx )?boardsmith [^`]*?)\\`/g),
    ...source.matchAll(/'[^'\n]*?`((?:npx )?boardsmith [^`'\n]*)`[^'\n]*'/g),
  ];
  return spans.map(([, span]) => ({ text: span.replace(/\$\{[^}]*\}/g, '<value>'), whole: false }));
}

function problem(program: Command, { text, whole }: Invocation): string | undefined {
  const words: string[] = [];
  for (const [word] of text.matchAll(WORD)) {
    if (SHELL_END.has(word)) break;
    words.push(word);
  }
  words.splice(0, words.indexOf('boardsmith') + 1);

  let command = program;
  for (;;) {
    const sub = command.commands.find((c) => c.name() === words[0]);
    if (!sub) break;
    command = sub;
    words.shift();
  }
  if (words[0] === '--help' || words[0] === '-h' || (command === program && words[0] === '--version')) return undefined;
  if (command === program) return words.length ? `boardsmith has no "${words[0]}" command` : undefined;
  if (!words.length) return undefined;

  const declared = command.registeredArguments;
  const positionals: string[] = [];
  const given = new Set<string>();
  while (words.length) {
    const word = words.shift()!;
    if (!word.startsWith('-')) {
      positionals.push(word);
      continue;
    }
    const [flag, inlineValue] = word.split('=', 2);
    if (flag.includes('<') || flag === '--help' || flag === '-h') return undefined;
    const option = command.options.find((o) => o.long === flag || o.short === flag);
    if (!option) return `"${command.name()}" has no ${flag} option`;
    given.add(option.attributeName());
    if (inlineValue !== undefined || !(option.required || option.optional)) continue;
    if (option.required && !words.length && !whole) return undefined;
    if (option.required && (!words.length || words[0].startsWith('-'))) return `${flag} needs a value`;
    if (option.variadic) {
      while (words.length && !words[0].startsWith('-')) words.shift();
    } else if (words.length && !words[0].startsWith('-')) {
      words.shift();
    }
  }
  if (!declared.some((a) => a.variadic) && positionals.length > declared.length) {
    return `"${command.name()}" takes ${declared.length} word(s) before its options, not ${positionals.length}: ${positionals.join(' ')}`;
  }
  if (!whole) return undefined;
  const missingArgument = declared.slice(positionals.length).find((a) => a.required);
  if (missingArgument) return `"${command.name()}" needs <${missingArgument.name()}>`;
  const missingOption = command.options.find((o) => o.mandatory && !given.has(o.attributeName()));
  if (missingOption) return `"${command.name()}" needs ${missingOption.long}`;
  return undefined;
}

function broken(invocations: Invocation[]): Array<{ invocation: string; problem: string }> {
  const program = createProgram();
  return invocations.flatMap((invocation) => {
    const found = problem(program, invocation);
    return found === undefined ? [] : [{ invocation: invocation.text, problem: found }];
  });
}

describe('every boardsmith command a doc or skill shows runs as written (#1909)', () => {
  it.each(Object.keys(MARKDOWN))('%s', (path) => {
    expect(broken(markdownInvocations(MARKDOWN[path]))).toEqual([]);
  });
});

describe('every boardsmith command a CLI message tells the reader to run runs as written (#1909)', () => {
  it.each(Object.keys(SOURCES))('%s', (path) => {
    expect(broken(sourceInvocations(SOURCES[path]))).toEqual([]);
  });
});
