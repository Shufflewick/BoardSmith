import { DESIGN_DIR } from './lib/project-paths.js';
import { gameTsConfig } from './lib/game-tsconfig.test-helper.js';
import { describe, it, expect, vi } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promises as fs, readdirSync, readFileSync } from 'node:fs';
import { tempTree } from '../testing/temp-tree.test-helper.js';
import { renderIndex } from './commands/ingest-archive.js';
import { REPO_ROOT, spawnCli, spawnPipelineCli } from './spawn-cli.test-helper.js';

// Links the files this check reads, so `vitest run --changed` runs it when only one changes; nothing loads (#1504).
import.meta.glob(['/src/cli/**/*.{ts,mjs}', '!**/*.test.ts']);

// A spawn can exceed vitest's 5s default under load; a hang guard, not a budget (spawn-cli.test-helper.ts).
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

describe('verify-derive-check — end to end', () => {
  it('runs end-to-end against a real project and emits parseable, non-empty JSON, exit 0', async () => {
    const dir = tempTree('bs-cli-verify-derive-check-');
    const project = join(dir, 'project');
    await fs.mkdir(join(project, DESIGN_DIR, 'rulebook'), { recursive: true });
    await fs.writeFile(
      join(project, DESIGN_DIR, 'rulebook', '01-x.md'),
      'Card numbers range from 1 to 7.\n\nDerived (p.1): There are 7 unique numbers.\n',
    );

    const result = await spawnPipelineCli(['verify-derive-check', '--project', project, '--json']);

    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.stdout);
    expect(Array.isArray(parsed.slices)).toBe(true);
    expect(parsed.slices.length).toBeGreaterThan(0);
    expect(parsed.roles).toEqual({
      enumeratorA: 'judgement',
      enumeratorB: 'second-opinion',
      reconciler: 'judgement',
    });
  });
});

describe('verify-derive-recheck — the retired command is unreachable', () => {
  it('is NOT registered: exits non-zero with commander\'s own "unknown command" error', async () => {
    const result = await spawnCli(['verify-derive-recheck', '--project', REPO_ROOT]);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('unknown command');
    expect(result.stderr).toContain('verify-derive-recheck');
  });
});

describe('verify-example-replay — end to end (CHECK-06)', () => {
  it('runs end-to-end against a real project and emits parseable, non-empty JSON, exit 0', async () => {
    const dir = tempTree('bs-cli-verify-example-replay-');
    const project = join(dir, 'project');
    await fs.mkdir(join(project, DESIGN_DIR, 'rulebook'), { recursive: true });
    await fs.writeFile(
      join(project, DESIGN_DIR, 'rulebook', '01-x.md'),
      'p.1, Attack Examples:\n"If you are attacked while your Tower is UP, it turns DOWN."\n',
    );

    const result = await spawnPipelineCli(['verify-example-replay', '--project', project, '--json']);

    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.stdout);
    expect(Array.isArray(parsed.slices)).toBe(true);
    expect(parsed.slices.length).toBeGreaterThan(0);
    expect(Array.isArray(parsed.unarchivedSources)).toBe(true);
  });
});

describe('verify-example-record — required options (CHECK-06, the extraction/translation write surface)', () => {
  it('exits non-zero with a message naming the missing required options when none are supplied', async () => {
    const result = await spawnPipelineCli(['verify-example-record', '--project', '/tmp']);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('required option');
  });
});

describe('a ledger written before records carried lineText (#1700)', () => {
  it('ingest-check refuses it, saying to record its slices again', async () => {
    const dir = tempTree('bs-cli-pre-line-text-ledger-');
    const project = join(dir, 'project');
    const rulebook = join(project, DESIGN_DIR, 'rulebook');
    await fs.mkdir(join(rulebook, '.example-replay'), { recursive: true });
    const line = 'Example (p.2): "Draw a card, then discard one."';
    await fs.writeFile(join(rulebook, '02-turn.md'), `# Turn\n\np.2, Turn:\n${line}\n`);
    await fs.writeFile(
      join(rulebook, 'INDEX.md'),
      renderIndex({
        gameName: 'interview',
        edition: 'unpublished — designer statement',
        archivedPath: 'not applicable — no source rulebook (interview path)',
        sourceHash: 'not applicable — no source rulebook (interview path)',
        transcribed: '2026-09-24',
      }),
    );
    const oldRecord = {
      exampleId: 'rulebook/02-turn.md:4',
      slicePath: 'rulebook/02-turn.md',
      lineNumber: 4,
      kind: 'transition',
      verdict: 'unexecutable',
      reason: 'no-matching-symbol: nothing draws a card yet.',
      supportingQuoteLines: [line],
      provenance: 'quote-verified',
      recordedAt: '2026-09-24T04:02:35.674Z',
    };
    await fs.writeFile(
      join(rulebook, '.example-replay', 'EXAMPLE-VERDICTS.md'),
      '<!-- boardsmith:example-replay-verdicts:begin -->\n' +
        `${JSON.stringify(oldRecord)}\n` +
        '<!-- boardsmith:example-replay-verdicts:end -->\n',
    );

    const refused = await spawnPipelineCli(['ingest-check', '--project', project, '--json']);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain('1 record(s) written before records carried lineText');
    expect(refused.stderr).toContain("Delete the ledger and record every slice's examples again");
    expect(refused.stderr).not.toContain('verify-example-ledger-upgrade');
    expect(refused.stderr).not.toMatch(/\bat \S+\.ts:\d+/);
  });
});

describe('chunk-gate-transition — the one-time transition of chunks verified before the gates (#397)', () => {
  it('refuses without the designer, in a readable message', async () => {
    const result = await spawnPipelineCli(['chunk-gate-transition', '--project', '/tmp']);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('--by');
    expect(result.stderr).not.toMatch(/\bat \S+\.ts:\d+/);
  });
});

describe('verify-example-translate — end to end (CHECK-06, the second dispatch\'s byte source)', () => {
  it('exits non-zero with a message naming the missing required options when none are supplied', async () => {
    const result = await spawnPipelineCli(['verify-example-translate', '--project', '/tmp']);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('required option');
  });

  it('runs end-to-end against a real project and emits parseable, non-empty JSON, exit 0', async () => {
    const dir = tempTree('bs-cli-verify-example-translate-');
    const project = join(dir, 'project');
    await fs.mkdir(join(project, DESIGN_DIR, 'rulebook'), { recursive: true });
    await fs.mkdir(join(project, 'src', 'rules'), { recursive: true });
    await fs.writeFile(
      join(project, DESIGN_DIR, 'rulebook', '02-towers.md'),
      'p.2, Attack Examples:\n"If you are attacked while your Tower is UP, it turns DOWN."\n',
    );
    await fs.writeFile(
      join(project, 'src', 'rules', 'index.ts'),
      'export function checkAttack(input: { up: boolean }): boolean {\n' +
        '  return input.up;\n' +
        '}\n',
    );
    await fs.writeFile(join(project, 'tsconfig.json'), gameTsConfig());
    const extraction = {
      examples: [
        {
          lineNumber: 2,
          pageCitation: 'p.2, Attack Examples',
          kind: 'transition',
          sourceText: 'If you are attacked while your Tower is UP, it turns DOWN.',
          setup: 'Tower is UP.',
          action: 'Tower is attacked.',
          expected: 'Tower turns DOWN.',
          supportingQuoteLines: ['If you are attacked while your Tower is UP, it turns DOWN.'],
        },
      ],
    };
    const extractionPath = join(dir, 'extraction.json');
    await fs.writeFile(extractionPath, JSON.stringify(extraction, null, 2));

    const result = await spawnPipelineCli([
      'verify-example-translate',
      '--project',
      project,
      '--slice-path',
      'rulebook/02-towers.md',
      '--extraction',
      extractionPath,
      '--json',
    ]);

    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.stdout);
    expect(Array.isArray(parsed.payloads)).toBe(true);
    expect(parsed.payloads.length).toBe(1);
    expect(parsed.payloads[0].translationPayload).toContain('BS-EXAMPLE-TRANSLATE-V1');
    expect(Array.isArray(parsed.notTranslated)).toBe(true);
  });
});

describe('verify-example-emit — end to end (TEST-01, the build-side write surface)', () => {
  it('exits non-zero naming --chunk as required when it is not supplied', async () => {
    const result = await spawnPipelineCli(['verify-example-emit', '--project', '/tmp']);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('required option');
    expect(result.stderr).toContain('--chunk');
  });

  it('runs end-to-end against a real project with zero worked examples, exit 0, and writes a real file', async () => {
    const dir = tempTree('bs-cli-verify-example-emit-');
    const project = join(dir, 'project');
    await fs.mkdir(join(project, DESIGN_DIR, 'rulebook'), { recursive: true });
    await fs.writeFile(join(project, DESIGN_DIR, 'rulebook', '01-x.md'), 'No worked examples here.\n');
    await fs.mkdir(join(project, DESIGN_DIR, 'chunks', 'chunk-a'), { recursive: true });
    await fs.writeFile(
      join(project, DESIGN_DIR, 'chunks', 'chunk-a', 'CHUNK.md'),
      '# chunk-a\n\n## Verified Against\n\nCites rulebook/01-x.md.\n',
    );

    const result = await spawnPipelineCli([
      'verify-example-emit',
      '--project',
      project,
      '--chunk',
      'chunk-a',
      '--json',
    ]);

    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.stdout);
    expect(parsed.chunkExempt).toBe(true);
    expect(parsed.emittedCount).toBe(0);
    const bytes = await fs.readFile(
      join(project, 'tests', 'examples', 'chunk-a.examples.test.ts'),
      'utf-8',
    );
    expect(bytes).toContain('chunk-a');
  });
});

describe('verify-example-run — required options (the only source of agrees/disagrees)', () => {
  it('exits non-zero naming --chunk as required when it is not supplied', async () => {
    const result = await spawnPipelineCli(['verify-example-run', '--project', '/tmp']);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('--chunk');
  });
});

describe('no CLI failure reaches a user as a raw error object', () => {
  const cliDir = dirname(fileURLToPath(import.meta.url));

  // Comments are stripped: several of them quote the defect they replaced.
  function stripComments(text: string): string {
    return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  }

  function consoleErrorArguments(text: string): string[] {
    const calls: string[] = [];
    const CALL = 'console.error(';
    for (let at = text.indexOf(CALL); at !== -1; at = text.indexOf(CALL, at + 1)) {
      let depth = 0;
      for (let i = at + CALL.length - 1; i < text.length; i++) {
        if (text[i] === '(') depth++;
        else if (text[i] === ')' && --depth === 0) {
          calls.push(text.slice(at + CALL.length, i).replace(/\s+/g, ' '));
          break;
        }
      }
    }
    return calls;
  }

  const files = readdirSync(cliDir, { recursive: true, encoding: 'utf-8' })
    .filter((path) => path.endsWith('.ts') || path.endsWith('.mjs'))
    .filter((path) => !path.endsWith('.test.ts') && !path.endsWith('.test-helper.ts'))
    .filter((path) => !path.includes('__fixtures__'))
    .map((path) => ({ path, text: stripComments(readFileSync(join(cliDir, path), 'utf-8')) }));

  it('reads the CLI tree it thinks it is reading', () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it('never hands a caught error itself to console.error', () => {
    const offenders = files.flatMap(({ path, text }) =>
      consoleErrorArguments(text)
        .filter((args) => /(?:^|[\s,(])(?:error|err|e)\s*(?:,|$)/.test(args))
        .map((args) => `${path}: console.error(${args})`),
    );
    expect(offenders).toEqual([]);
  });
});

describe('init reports a bad <name> as one clean line (#240)', () => {
  it('refuses a path-shaped name with no stack trace and no internal path', async () => {
    const dir = tempTree('bs-cli-init-240-');
    const result = await spawnCli(['init', join(dir, 'mygame')], dir);

    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('is a path, not a name');
    expect(result.stderr).not.toMatch(/\n\s+at /);
    expect(result.stderr).not.toMatch(/\.ts:\d+/);
    expect(result.stderr).not.toContain(REPO_ROOT);
    expect(result.stderr).not.toContain('node_modules');
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe('init --world and --realtime (#2234)', () => {
  it('refuses both together, and creates nothing', async () => {
    const dir = tempTree('bs-cli-init-2234-');
    const result = await spawnCli(['init', 'mygame', '--world', '--realtime'], dir);

    expect(result.code).not.toBe(0);
    expect(result.stderr).toMatch(/--world.*cannot be used with.*--realtime/);
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe('init --into-existing is a flag on the real command (#304)', () => {
  it('refuses a conflicting scaffold file as one clean line naming it', async () => {
    const repo = tempTree('bs-cli-init-304-');
    await fs.mkdir(join(repo, '.git'));
    await fs.writeFile(join(repo, 'package.json'), '{}\n');

    const result = await spawnCli(['init', 'mygame', '--without-rulebook', '--into-existing'], repo);

    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('package.json');
    expect(result.stderr).not.toMatch(/\n\s+at /);
    expect(result.stderr).not.toContain(REPO_ROOT);
    expect(readdirSync(repo).sort()).toEqual(['.git', 'package.json']);
  });
});
