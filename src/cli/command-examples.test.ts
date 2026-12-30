import { describe, it, expect } from 'vitest';
import type { Command, Option } from 'commander';
import { createProgram } from './cli.js';
import { createPipelineProgram } from './pipeline-cli.js';
import { START_COMMANDS } from '../site/pages.js';

// Imported so `--changed` links this test to the Markdown (#1370); the migration guide names removed commands on purpose.
const MARKDOWN = import.meta.glob<string>(
  ['/src/cli/slash-command/**/*.md', '/docs/**/*.md', '!/docs/migration-guide.md', '/README.md'],
  { eager: true, query: '?raw', import: 'default' },
);
// Raw, so the CLI sources are read as text rather than run.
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
// Outside a game, npx is told which package and registry `boardsmith` comes from.
const RUN = String.raw`(?:npx\s+(?:--no-install\s+|--@boardsmith:registry=\S+\s+-p\s+@boardsmith/engine\s+)?)?boardsmith(?:-pipeline)?\s`;
const COMMAND = new RegExp(`^${RUN}`);
const FENCED_COMMAND = new RegExp(String.raw`(?:^|&&)\s*(?:\$\s+)?(${RUN}.*)$`);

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
    ...source.matchAll(/\\`((?:npx (?:--no-install )?)?boardsmith(?:-pipeline)? [^`]*?)\\`/g),
    ...source.matchAll(/'[^'\n]*?`((?:npx (?:--no-install )?)?boardsmith(?:-pipeline)? [^`'\n]*)`[^'\n]*'/g),
  ];
  return spans.map(([, span]) => ({ text: span.replace(/\$\{[^}]*\}/g, '<value>'), whole: false }));
}

const PROGRAMS: Record<string, Command> = { boardsmith: createProgram(), 'boardsmith-pipeline': createPipelineProgram() };

// The program a line runs and the words after its name.
function programWords(text: string): { program: Command; words: string[] } {
  const words: string[] = [];
  for (const [word] of text.matchAll(WORD)) {
    if (SHELL_END.has(word)) break;
    words.push(word);
  }
  const at = words.findIndex((word) => word in PROGRAMS);
  return { program: PROGRAMS[words[at]], words: words.slice(at + 1) };
}

function subcommand(program: Command, words: string[]): Command {
  let command = program;
  for (let sub = command.commands.find((c) => c.name() === words[0]); sub; sub = command.commands.find((c) => c.name() === words[0])) {
    command = sub;
    words.shift();
  }
  return command;
}

const isHelp = (word: string | undefined) => word === '--help' || word === '-h';
const takesValue = (words: string[]) => words.length > 0 && !words[0].startsWith('-');

interface Parsed {
  positionals: string[];
  given: Set<string>;
}

// Reads one option and its value from `words`: a problem, null when the rest cannot be checked, or undefined.
function readOption(command: Command, word: string, words: string[], whole: boolean, given: Set<string>): string | null | undefined {
  const [flag, inlineValue] = word.split('=', 2);
  if (flag.includes('<') || isHelp(flag)) return null;
  const option = command.options.find((o) => o.long === flag || o.short === flag);
  if (!option) return `"${command.name()}" has no ${flag} option`;
  given.add(option.attributeName());
  const valued = option.required || option.optional;
  return valued && inlineValue === undefined ? readValue(option, words, whole) : undefined;
}

function readValue(option: Option, words: string[], whole: boolean): string | null | undefined {
  if (option.required && !takesValue(words)) return words.length || whole ? `${option.long} needs a value` : null;
  if (takesValue(words)) words.shift();
  while (option.variadic && takesValue(words)) words.shift();
  return undefined;
}

// Consumes `words` as commander would; returns a problem, or the words it read when there is none.
function parse(command: Command, words: string[], whole: boolean): string | Parsed | undefined {
  const parsed: Parsed = { positionals: [], given: new Set() };
  while (words.length) {
    const word = words.shift()!;
    if (!word.startsWith('-')) {
      parsed.positionals.push(word);
      continue;
    }
    const found = readOption(command, word, words, whole, parsed.given);
    if (found !== undefined) return found ?? undefined;
  }
  return parsed;
}

function excess(command: Command, { positionals }: Parsed): string | undefined {
  const declared = command.registeredArguments;
  if (declared.some((a) => a.variadic) || positionals.length <= declared.length) return undefined;
  return `"${command.name()}" takes ${declared.length} word(s) before its options, not ${positionals.length}: ${positionals.join(' ')}`;
}

function missing(command: Command, { positionals, given }: Parsed): string | undefined {
  const missingArgument = command.registeredArguments.slice(positionals.length).find((a) => a.required);
  if (missingArgument) return `"${command.name()}" needs <${missingArgument.name()}>`;
  const missingOption = command.options.find((o) => o.mandatory && !given.has(o.attributeName()));
  return missingOption && `"${command.name()}" needs ${missingOption.long}`;
}

function topLevelProblem(program: Command, first: string | undefined): string | undefined {
  return first === undefined || isHelp(first) || first === '--version' ? undefined : `${program.name()} has no "${first}" command`;
}

function problem({ text, whole }: Invocation): string | undefined {
  const { program, words } = programWords(text);
  const command = subcommand(program, words);
  if (command === program) return topLevelProblem(program, words[0]);
  if (!words.length || isHelp(words[0])) return undefined;
  const parsed = parse(command, words, whole);
  if (typeof parsed !== 'object') return parsed;
  // A code span may leave out what a command needs; a command line may not.
  return excess(command, parsed) ?? (whole ? missing(command, parsed) : undefined);
}

function broken(invocations: Invocation[]): Array<{ invocation: string; problem: string }> {
  return invocations.flatMap((invocation) => {
    const found = problem(invocation);
    return found === undefined ? [] : [{ invocation: invocation.text, problem: found }];
  });
}

describe('every boardsmith command a doc or skill shows runs as written (#1909)', () => {
  it.each(Object.keys(MARKDOWN))('%s', (path) => {
    expect(broken(markdownInvocations(MARKDOWN[path]))).toEqual([]);
  });
});

describe('a command that starts a game, which names its registry and package (#2234)', () => {
  it.each(START_COMMANDS)('%s', (start) => {
    const shown = (command: string) => markdownInvocations(`\`\`\`bash\n${command}\n\`\`\`\n`);
    expect(shown(start)).toHaveLength(1);
    expect(broken(shown(start))).toEqual([]);
    expect(broken(shown(`${start} --no-such-flag`))).toHaveLength(1);
  });
});

describe('every boardsmith command a CLI message tells the reader to run runs as written (#1909)', () => {
  it.each(Object.keys(SOURCES))('%s', (path) => {
    expect(broken(sourceInvocations(SOURCES[path]))).toEqual([]);
  });
});

// A game linked before the pipeline bin existed has no .bin/boardsmith-pipeline, and a bare npx then fetches a stranger's package of that name.
describe('every npx call of boardsmith-pipeline refuses to download it (#2059)', () => {
  it.each([...Object.keys(MARKDOWN), ...Object.keys(SOURCES)])('%s', (path) => {
    const text = MARKDOWN[path] ?? SOURCES[path];
    expect(text.match(/npx\s+boardsmith-pipeline\b[^\n]*/g) ?? [], 'write `npx --no-install boardsmith-pipeline`').toEqual([]);
  });
});

// A game's node_modules/.bin is not on PATH, so a bare `boardsmith-pipeline <command>` an agent runs is "command not found".
describe('every call of boardsmith-pipeline in the docs, skills and CLI messages goes through npx --no-install (#2059)', () => {
  it.each([...Object.keys(MARKDOWN), ...Object.keys(SOURCES)])('%s', (path) => {
    const calls = path in MARKDOWN ? markdownInvocations(MARKDOWN[path]) : sourceInvocations(SOURCES[path]);
    const bare = calls.filter(({ text }) => text.startsWith('boardsmith-pipeline')).map(({ text }) => text);
    if (path in SOURCES) bare.push(...(SOURCES[path].match(/\b(?:[Rr]un:?|then|running)\s+boardsmith-pipeline\s[^\n]*/g) ?? []));
    expect(bare, 'write `npx --no-install boardsmith-pipeline <command>`').toEqual([]);
  });
});
