import { describe, it, expect, beforeEach, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { writeFakeTool } from '../lib/fake-tool.test-helper.js';
import { fixtureSandbox, stubSandboxEnv } from '../../testing/fixture-sandbox.test-helper.js';
import { spawnPipelineCli } from '../spawn-cli.test-helper.js';
import { checkConstraints, constraintCheckCommand, runVitest, testFilesInReport, type TestRunner } from './constraint-check.js';
import { linkGameModules } from '../../testing/installed-modules.test-helper.js';
import { GAME_VITE_CONFIG, GAME_VITE_CONFIG_FILE } from '../lib/test-run-scope.js';

let tree: string;

beforeEach(() => {
  tree = tempTree('bs-constraint-check-');
  process.exitCode = undefined;
});

async function makeProject(files: Record<string, string>): Promise<string> {
  const project = join(tree, 'game');
  for (const [rel, text] of Object.entries(files)) {
    await fs.mkdir(dirname(join(project, rel)), { recursive: true });
    await fs.writeFile(join(project, rel), text);
  }
  return project;
}

const ledger = (constraints: string, structures = ''): string =>
  `# Constraints\n\n## Hard Constraints\n\n${constraints}\n## Growing Structures\n\n${structures}`;

const MAIL = [
  '### G1',
  '- State: Almanac.mail, in the world partition',
  '- Grows with: players and time',
  '- Chunk: clans',
].join('\n');

const passingRunner: TestRunner = async (_dir, files) => ({ ok: true, output: '', ran: [...files] });

function expectOneRefusal(refusals: string[], ...patterns: RegExp[]): void {
  expect(refusals).toHaveLength(1);
  for (const pattern of patterns) expect(refusals[0]).toMatch(pattern);
}

async function refusalsFor(files: Record<string, string>, slug?: string): Promise<string[]> {
  const project = await makeProject(files);
  return (await checkConstraints(project, { slug })).refusals;
}

describe('an entry heading the checker cannot read is refused, never skipped', () => {
  it('refuses an indented entry heading, naming its line and the heading syntax', async () => {
    const refusals = await refusalsFor({ 'design/CONSTRAINTS.md': ledger('', `  ${MAIL}`) });
    expectOneRefusal(refusals, /line 8/, /"  ### G1"/, /"### G<n>"/);
  });

  it('refuses a template placeholder left in place, and ignores one inside a closed comment', async () => {
    const refusals = await refusalsFor({
      'design/CONSTRAINTS.md': ledger('### C<n>\n<!--\n  ### C<n>\n-->\n'),
    });
    expectOneRefusal(refusals, /line 5/, /"### C<n>"/);
  });

  it('reads entry headings in a ledger saved with Windows line endings', async () => {
    const refusals = await refusalsFor({ 'design/CONSTRAINTS.md': ledger('', MAIL).replace(/\n/g, '\r\n') });
    expectOneRefusal(refusals, /G1/, /no cap/i);
  });

  it('leaves alone a heading that only starts with an entry letter', async () => {
    expect(await refusalsFor({ 'design/CONSTRAINTS.md': `${ledger('')}\n## C++ port notes\n\n### G-rated content\n` })).toEqual([]);
  });
});

describe('the ledger must exist', () => {
  it('refuses a project with no design/CONSTRAINTS.md and names the template', async () => {
    const refusals = await refusalsFor({ 'design/SKETCH.md': '# Sketch\n' });
    expectOneRefusal(refusals, /design\/CONSTRAINTS\.md/, /CONSTRAINTS\.template\.md/);
  });

  it('passes an empty ledger for a project with no hard constraints and nothing growing', async () => {
    expect(await refusalsFor({ 'design/CONSTRAINTS.md': ledger('') })).toEqual([]);
  });
});

describe('a structure that grows needs a cap the code enforces, or a designer ruling', () => {
  it('refuses a growing structure with neither, naming both ways out', async () => {
    const refusals = await refusalsFor({ 'design/CONSTRAINTS.md': ledger('', MAIL) });
    expectOneRefusal(refusals, /G1/, /Almanac\.mail/, /no cap/i, /Cap:/, /Ruling/);
  });

  it('accepts a cap enforced in the named file and measured by a test that uses it', async () => {
    const refusals = await refusalsFor({
      'design/CONSTRAINTS.md': ledger(
        '',
        `${MAIL}\n- Cap: MAILBOX_CAP in src/rules/mail.ts\n- Measured by: tests/mail-budget.test.ts\n`,
      ),
      'src/rules/mail.ts': 'export const MAILBOX_CAP = 20;\nif (box.length >= MAILBOX_CAP) refuse();\n',
      'tests/mail-budget.test.ts': "import { MAILBOX_CAP } from '../src/rules/mail';\n",
    });
    expect(refusals).toEqual([]);
  });

  it('refuses a cap the named file does not contain', async () => {
    const refusals = await refusalsFor({
      'design/CONSTRAINTS.md': ledger(
        '',
        `${MAIL}\n- Cap: MAILBOX_CAP in src/rules/mail.ts\n- Measured by: tests/mail-budget.test.ts\n`,
      ),
      'src/rules/mail.ts': 'export const MAILBOX = 20;\n',
      'tests/mail-budget.test.ts': 'MAILBOX_CAP\n',
    });
    expect(refusals.join('\n')).toMatch(/MAILBOX_CAP.*src\/rules\/mail\.ts/);
  });

  it('refuses a cap with no measurement, and a measurement that never uses the cap', async () => {
    const noTest = await refusalsFor({
      'design/CONSTRAINTS.md': ledger('', `${MAIL}\n- Cap: MAILBOX_CAP in src/rules/mail.ts\n`),
      'src/rules/mail.ts': 'export const MAILBOX_CAP = 20;\n',
    });
    expect(noTest.join('\n')).toMatch(/Measured by/);

    const arbitrary = await refusalsFor({
      'design/CONSTRAINTS.md': ledger(
        '',
        `${MAIL}\n- Cap: MAILBOX_CAP in src/rules/mail.ts\n- Measured by: tests/mail-budget.test.ts\n`,
      ),
      'src/rules/mail.ts': 'export const MAILBOX_CAP = 20;\n',
      'tests/mail-budget.test.ts': 'for (let i = 0; i < 4; i++) push();\n',
    });
    expect(arbitrary.join('\n')).toMatch(/tests\/mail-budget\.test\.ts.*MAILBOX_CAP/);
  });

  it('accepts a designer ruling that exists in RULINGS.md, and refuses one that does not', async () => {
    const withRuling = `${MAIL}\n- Ruling: Ruling 7\n`;
    expect(
      await refusalsFor({
        'design/CONSTRAINTS.md': ledger('', withRuling),
        'design/RULINGS.md': '# Rulings\n\n## Ledger\n\n### Ruling 7\n- Decision: mail may grow.\n',
      }),
    ).toEqual([]);
    const missing = await refusalsFor({
      'design/CONSTRAINTS.md': ledger('', withRuling),
      'design/RULINGS.md': '# Rulings\n\n## Ledger\n',
    });
    expect(missing.join('\n')).toMatch(/Ruling 7/);
    expect(missing.join('\n')).toMatch(/RULINGS\.md/);
  });
});

const AGENTS_MD = [
  '# My Game',
  '',
  '## Hard constraints',
  '',
  '- **A partition is refused past 512 KiB**, in UTF-8 bytes, at genesis and at every checkpoint.',
  '- **A command declares its partitions from arguments and seat alone**, before anything is',
  '  loaded.',
  '',
  '## Commands',
  '',
  '- npm test',
].join('\n');

const C1 = [
  '### C1',
  '- Quote: A partition is refused past 512 KiB, in UTF-8 bytes, at genesis and at every checkpoint.',
  '- Source: AGENTS.md',
  '- Kind: measured',
  '- Test: tests/world-budget.test.ts',
].join('\n');

const C2 = [
  '### C2',
  '- Quote: A command declares its partitions from arguments and seat alone, before anything is loaded.',
  '- Source: AGENTS.md',
  '- Kind: reviewed',
].join('\n');

describe("every hard constraint in the project's AGENTS.md is in the ledger", () => {
  it('accepts a ledger that quotes every hard-constraint bullet', async () => {
    const refusals = await refusalsFor({
      'AGENTS.md': AGENTS_MD,
      'tests/world-budget.test.ts': 'test\n',
      'design/CONSTRAINTS.md': ledger(`${C1}\n\n${C2}\n`),
    });
    expect(refusals).toEqual([]);
  });

  it('refuses a hard constraint no entry quotes, quoting it back', async () => {
    const refusals = await refusalsFor({
      'AGENTS.md': AGENTS_MD,
      'tests/world-budget.test.ts': 'test\n',
      'design/CONSTRAINTS.md': ledger(`${C1}\n`),
    });
    expectOneRefusal(refusals, /AGENTS\.md/, /declares its partitions/);
  });

  it('refuses a quote its source does not contain', async () => {
    const refusals = await refusalsFor({
      'AGENTS.md': AGENTS_MD,
      'tests/world-budget.test.ts': 'test\n',
      'design/CONSTRAINTS.md': ledger(`${C1.replace('512 KiB', '1 MiB')}\n\n${C2}\n`),
    });
    expect(refusals.join('\n')).toMatch(/C1.*1 MiB/s);
  });

  it('refuses an empty or one- or two-word quote, which would match nearly any text (#819)', async () => {
    for (const quote of ['**', 'A', 'A partition']) {
      const refusals = await refusalsFor({
        'AGENTS.md': AGENTS_MD,
        'tests/world-budget.test.ts': 'test\n',
        'design/CONSTRAINTS.md': ledger(`${C1}\n\n${C2}\n\n${C1.replace(/C1/, 'C3').replace(/- Quote: .*/, `- Quote: ${quote}`)}\n`),
      });
      expectOneRefusal(refusals, /C3's quote .*at least 3.*Quote the whole constraint from AGENTS\.md/);
    }
  });

  it('counts a hard constraint as quoted only by a quote holding the whole bullet (#819)', async () => {
    const part = C1.replace(/- Quote: .*/, '- Quote: A partition is refused past 512 KiB');
    const refusals = await refusalsFor({
      'AGENTS.md': AGENTS_MD,
      'tests/world-budget.test.ts': 'test\n',
      'design/CONSTRAINTS.md': ledger(`${part}\n\n${C2}\n`),
    });
    expectOneRefusal(refusals, /hard constraint "A partition is refused past 512 KiB, in UTF-8 bytes/, /quotes it whole/);
  });

  it('refuses a measured constraint whose test does not exist', async () => {
    const refusals = await refusalsFor({
      'AGENTS.md': AGENTS_MD,
      'design/CONSTRAINTS.md': ledger(`${C1}\n\n${C2}\n`),
    });
    expect(refusals.join('\n')).toMatch(/C1.*tests\/world-budget\.test\.ts/s);
  });
});

describe('a game whose hard rules are still in CLAUDE.md is told to move them to AGENTS.md (#2123)', () => {
  it('refuses the hard rules left in CLAUDE.md and every entry quoting CLAUDE.md, saying what to move', async () => {
    const refusals = await refusalsFor({
      'CLAUDE.md': AGENTS_MD,
      'tests/world-budget.test.ts': 'test\n',
      'design/CONSTRAINTS.md': ledger(`${C1}\n\n${C2}\n`.replaceAll('Source: AGENTS.md', 'Source: CLAUDE.md')),
    });
    expect(refusals).toHaveLength(3);
    expect(refusals[0]).toMatch(/CLAUDE\.md has a "## Hard constraints" section with 2 rule/);
    expect(refusals[0]).toMatch(/Move the section to AGENTS\.md.*@AGENTS\.md/s);
    expect(refusals.slice(1).join('\n')).toMatch(/C1 quotes CLAUDE\.md.*"- Source: AGENTS\.md"/s);
    expect(refusals.slice(1).join('\n')).toMatch(/C2 quotes CLAUDE\.md/);
  });

  it('reads a Source path written another way as the file it names', async () => {
    const refusals = await refusalsFor({
      'CLAUDE.md': AGENTS_MD,
      'AGENTS.md': AGENTS_MD,
      'tests/world-budget.test.ts': 'test\n',
      'design/CONSTRAINTS.md': ledger(`${C1.replace('Source: AGENTS.md', 'Source: ./claude.md')}\n\n${C2.replace('Source: AGENTS.md', 'Source: ./AGENTS.md')}\n`),
    });
    expect(refusals.join('\n')).toMatch(/C1 quotes CLAUDE\.md/);
    expect(refusals.join('\n')).not.toMatch(/declares its partitions/);
  });

  it('accepts the migrated game: CLAUDE.md imports AGENTS.md, which holds the rules the ledger quotes', async () => {
    const refusals = await refusalsFor({
      'CLAUDE.md': '@AGENTS.md\n',
      'AGENTS.md': AGENTS_MD,
      'tests/world-budget.test.ts': 'test\n',
      'design/CONSTRAINTS.md': ledger(`${C1}\n\n${C2}\n`),
    });
    expect(refusals).toEqual([]);
  });
});

const chunk = (review: string): string =>
  `# clans\n\nStatus: built\n\n## Constraints Review\n\n${review}\n\n## Findings Ledger\n`;

describe("a chunk's constraints review covers every constraint, and none is violated", () => {
  const base = {
    'AGENTS.md': AGENTS_MD,
    'tests/world-budget.test.ts': 'test\n',
    'design/CONSTRAINTS.md': ledger(`${C1}\n\n${C2}\n`),
  };

  it('accepts a review with a verdict and a citation for every constraint', async () => {
    const refusals = await refusalsFor(
      {
        ...base,
        'design/chunks/clans/CHUNK.md': chunk(
          '- C1: held. tests/world-budget.test.ts fills mail to MAILBOX_CAP at 500 seats.\n' +
            '- C2: not applicable. This chunk adds no command.',
        ),
      },
      'clans',
    );
    expect(refusals).toEqual([]);
  });

  it('refuses a missing verdict, a violated constraint, and a verdict with no citation', async () => {
    const refusals = await refusalsFor(
      {
        ...base,
        'design/chunks/clans/CHUNK.md': chunk('- C1: violated. src/rules/mail.ts:40 has no cap.'),
      },
      'clans',
    );
    const text = refusals.join('\n');
    expect(text).toMatch(/C1.*violated/);
    expect(text).toMatch(/C2/);

    const bare = await refusalsFor(
      { ...base, 'design/chunks/clans/CHUNK.md': chunk('- C1: held.\n- C2: held. src/x.ts') },
      'clans',
    );
    expect(bare.join('\n')).toMatch(/C1.*citation/i);
  });
});

describe('measured constraints run as code', () => {
  it('runs every measured test and every cap measurement, and refuses when they fail', async () => {
    const project = await makeProject({
      'AGENTS.md': AGENTS_MD,
      'tests/world-budget.test.ts': 'test\n',
      'tests/mail-budget.test.ts': 'MAILBOX_CAP\n',
      'src/rules/mail.ts': 'export const MAILBOX_CAP = 20;\n',
      'design/CONSTRAINTS.md': ledger(
        `${C1}\n\n${C2}\n`,
        `${MAIL}\n- Cap: MAILBOX_CAP in src/rules/mail.ts\n- Measured by: tests/mail-budget.test.ts\n`,
      ),
    });
    const asked: string[][] = [];
    const failing: TestRunner = async (_dir, files) => {
      asked.push([...files]);
      return { ok: false, output: 'mail partition is 600 KiB' };
    };
    const result = await checkConstraints(project, { runTests: failing });
    expect(asked).toEqual([['tests/world-budget.test.ts', 'tests/mail-budget.test.ts']]);
    expect(result.refusals.join('\n')).toMatch(/600 KiB/);

    expect((await checkConstraints(project, { runTests: passingRunner })).refusals).toEqual([]);
  });

  it('refuses a measurement named as a sim, which no constraint run includes (#1501)', async () => {
    const refusals = await refusalsFor({
      'AGENTS.md': AGENTS_MD,
      'tests/world-budget.sim.test.ts': 'test\n',
      'tests/mail-budget.sim.test.ts': 'MAILBOX_CAP\n',
      'src/rules/mail.ts': 'export const MAILBOX_CAP = 20;\n',
      'design/CONSTRAINTS.md': ledger(
        `${C1.replace('world-budget.test.ts', 'world-budget.sim.test.ts')}\n\n${C2}\n`,
        `${MAIL}\n- Cap: MAILBOX_CAP in src/rules/mail.ts\n- Measured by: tests/mail-budget.sim.test.ts\n`,
      ),
    });
    expect(refusals).toHaveLength(2);
    expect(refusals[0]).toMatch(/C1 is measured by tests\/world-budget\.sim\.test\.ts, a sim\. A measurement must be a unit test/);
    expect(refusals[1]).toMatch(/G1 .* is measured by tests\/mail-budget\.sim\.test\.ts, a sim\. A measurement must be a unit test/);
  });

  it('refuses a constraint whose test file did not run, or a run that cannot say which ran (#821)', async () => {
    const project = await makeProject({
      'AGENTS.md': AGENTS_MD,
      'tests/world-budget.test.ts': 'test\n',
      'design/CONSTRAINTS.md': ledger(`${C1}\n\n${C2}\n`),
    });
    const skipped = await checkConstraints(project, { runTests: async () => ({ ok: true, output: '', ran: [] }) });
    expectOneRefusal(skipped.refusals, /tests\/world-budget\.test\.ts did not run/, /include/);
    const unknown = await checkConstraints(project, { runTests: async () => ({ ok: true, output: '' }) });
    expectOneRefusal(unknown.refusals, /cannot be confirmed/, /JSON report/);
  });

  it('refuses a constraint whose test file the real vitest config excludes, and holds once it runs (#821)', async () => {
    const files = {
      'AGENTS.md': AGENTS_MD,
      'tests/world-budget.test.ts': "import { it } from 'vitest';\nit('holds', () => {});\n",
      // A second named file that does run, so vitest still exits 0 with the excluded one skipped.
      'tests/mail-budget.test.ts': "import { it } from 'vitest';\n// MAILBOX_CAP\nit('holds', () => {});\n",
      'src/rules/mail.ts': 'export const MAILBOX_CAP = 20;\n',
      'design/CONSTRAINTS.md': ledger(
        `${C1}\n\n${C2}\n`,
        `${MAIL}\n- Cap: MAILBOX_CAP in src/rules/mail.ts\n- Measured by: tests/mail-budget.test.ts\n`,
      ),
      'package.json': '{ "type": "module" }\n',
    };
    const excluding = GAME_VITE_CONFIG.replace(
      'defineGameViteConfig()',
      "defineGameViteConfig({ test: { exclude: ['tests/world-budget.test.ts'] } })",
    );
    const project = await makeProject({ ...files, [GAME_VITE_CONFIG_FILE]: excluding });
    linkGameModules(project);
    expectOneRefusal((await checkConstraints(project, { runTests: runVitest })).refusals, /tests\/world-budget\.test\.ts did not run/);

    await fs.writeFile(join(project, GAME_VITE_CONFIG_FILE), GAME_VITE_CONFIG);
    expect((await checkConstraints(project, { runTests: runVitest })).refusals).toEqual([]);
  }, 60_000);

  it('does not run tests when the ledger itself is refused', async () => {
    const project = await makeProject({ 'design/CONSTRAINTS.md': ledger('', MAIL) });
    let ran = false;
    await checkConstraints(project, {
      runTests: async () => {
        ran = true;
        return { ok: true, output: '' };
      },
    });
    expect(ran).toBe(false);
  });
});

describe('boardsmith-pipeline constraint-check', () => {
  it('exits non-zero on an uncapped structure, and zero on a clean ledger', async () => {
    const bad = await makeProject({ 'design/CONSTRAINTS.md': ledger('', MAIL) });
    await constraintCheckCommand(undefined, { project: bad, json: true });
    expect(process.exitCode).toBe(1);

    process.exitCode = undefined;
    await fs.writeFile(join(bad, 'design/CONSTRAINTS.md'), ledger(''));
    await constraintCheckCommand(undefined, { project: bad, json: true });
    expect(process.exitCode).toBeUndefined();
  });
});

describe('constraint-check through the real CLI entry point', () => {
  vi.setConfig({ testTimeout: 60_000 });

  it('is registered and exits 1 on an uncapped structure', async () => {
    const project = await makeProject({ 'design/CONSTRAINTS.md': ledger('', MAIL) });
    const refused = await spawnPipelineCli(['constraint-check', '--project', project]);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toMatch(/G1 .* has no cap/);
  });
});

describe('provisional ids on a parallel branch, and ids used twice', () => {
  const PROVISIONAL_MAIL = MAIL.replace('### G1', '### G@clans.1');

  it('checks a provisional growing structure like any other', async () => {
    const refusals = await refusalsFor({ 'design/CONSTRAINTS.md': ledger('', PROVISIONAL_MAIL) });
    expectOneRefusal(refusals, /G@clans\.1/, /no cap/i);
  });

  it('accepts a provisional ruling that the branch recorded', async () => {
    const refusals = await refusalsFor({
      'design/CONSTRAINTS.md': ledger('', `${PROVISIONAL_MAIL}\n- Ruling: Ruling @clans.1\n`),
      'design/RULINGS.md': '# Rulings\n\n### Ruling @clans.1\n- Decision: mail may grow; the designer accepts it.\n',
    });
    expect(refusals).toEqual([]);
  });

  it('refuses an id used by two entries', async () => {
    const refusals = await refusalsFor({
      'design/CONSTRAINTS.md': ledger('', `${MAIL}\n- Ruling: Ruling 1\n\n${MAIL}\n- Ruling: Ruling 1\n`),
      'design/RULINGS.md': '# Rulings\n\n### Ruling 1\n- Decision: mail may grow.\n',
    });
    expectOneRefusal(refusals, /G1 is used by 2 entries/);
  });
});

describe('testFilesInReport', () => {
  const root = '/project';

  it('lists the files the report says ran, relative to the project', () => {
    const text = JSON.stringify({ testResults: [{ name: '/project/tests/a.test.ts' }, { name: '/project/tests/sub/b.test.ts' }] });
    expect(testFilesInReport(text, root)).toEqual(['tests/a.test.ts', 'tests/sub/b.test.ts']);
    expect(testFilesInReport(JSON.stringify({ testResults: [] }), root)).toEqual([]);
  });

  it('says nothing for a report that is missing, cut short, or not the shape vitest writes', () => {
    expect(testFilesInReport(undefined, root)).toBeUndefined();
    expect(testFilesInReport('{"testResults": [{"name": "/project/tests/a.te', root)).toBeUndefined();
    expect(testFilesInReport('{}', root)).toBeUndefined();
    expect(testFilesInReport('null', root)).toBeUndefined();
    expect(testFilesInReport(JSON.stringify({ testResults: [{ file: 'x' }] }), root)).toBeUndefined();
  });
});

describe('runVitest leaves chunk worktrees out of the run', () => {
  // A game is an ES module package, as `boardsmith init` writes it, so its config can import boardsmith.
  const GAME = { [GAME_VITE_CONFIG_FILE]: GAME_VITE_CONFIG, 'package.json': '{ "type": "module" }\n' };
  const WIP = {
    'tests/ok.test.ts': "import { it } from 'vitest';\nit('holds', () => {});\n",
    '.boardsmith/worktrees/quests/tests/wip.test.ts':
      "import { it, expect } from 'vitest';\nit('is still being built', () => { expect(1).toBe(2); });\n",
  };

  it('passes a project whose only failing test is inside .boardsmith/worktrees', async () => {
    const project = await makeProject({ ...WIP, ...GAME });
    linkGameModules(project);
    const run = await runVitest(project, []);
    expect(run).toMatchObject({ ok: true, ran: ['tests/ok.test.ts'] });
    const { output } = run as { output: string };
    expect(output).toContain('ok.test.ts');
    expect(output).not.toContain('wip.test.ts');
  }, 60_000);

  it('reports which named files ran, since vitest skips one its config excludes and still passes (#479)', async () => {
    const config = GAME_VITE_CONFIG.replace('defineGameViteConfig()', "defineGameViteConfig({ test: { exclude: ['tests/skipped.test.ts'] } })");
    const project = await makeProject({
      'tests/ok.test.ts': WIP['tests/ok.test.ts'],
      'tests/skipped.test.ts': WIP['tests/ok.test.ts'],
      ...GAME,
      [GAME_VITE_CONFIG_FILE]: config,
    });
    linkGameModules(project);
    const run = await runVitest(project, ['tests/ok.test.ts', 'tests/skipped.test.ts']);
    expect(run).toMatchObject({ ok: true, ran: ['tests/ok.test.ts'] });
  }, 60_000);

  it('refuses a run whose JSON report it cannot read, rather than saying no report was written (#1049)', async () => {
    const sandbox = fixtureSandbox('bs-constraint-report-', { tools: [] });
    const project = join(sandbox.root, 'game');
    writeFakeTool(
      project,
      'vitest',
      "const flag = process.argv.find((a) => a.startsWith('--outputFile.json='));\n" +
        "require('node:fs').mkdirSync(flag.slice('--outputFile.json='.length));\n",
    );
    await fs.writeFile(join(project, GAME_VITE_CONFIG_FILE), GAME_VITE_CONFIG);
    stubSandboxEnv(sandbox);
    vi.stubEnv('NODE_OPTIONS', sandbox.env.NODE_OPTIONS);
    try {
      await expect(runVitest(project, [])).rejects.toThrow(/Could not read .*report\.json \(EISDIR\)/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('keeps a character whose bytes arrive in two chunks whole (#1691)', async () => {
    const sandbox = fixtureSandbox('bs-constraint-output-', { tools: [] });
    const project = join(sandbox.root, 'game');
    // Far more than one pipe chunk of three-byte characters, so some chunk ends inside one.
    writeFakeTool(project, 'vitest', "process.stdout.write('€'.repeat(200000));\n");
    await fs.writeFile(join(project, GAME_VITE_CONFIG_FILE), GAME_VITE_CONFIG);
    stubSandboxEnv(sandbox);
    vi.stubEnv('NODE_OPTIONS', sandbox.env.NODE_OPTIONS);
    try {
      expect(await runVitest(project, [])).toMatchObject({ ok: true, output: '€'.repeat(200000) });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('refuses a project with no vitest of its own, naming the install command, and never runs npx (#595)', async () => {
    const project = await makeProject({ ...WIP, ...GAME });
    const run = await runVitest(project, []);
    expect(run).toEqual({ refused: 'vitest is not installed in this project.\nInstall it with: npm install -D vitest' });
  });

  it('refuses to run a project whose vitest config would collect the worktrees', async () => {
    const project = await makeProject({ ...WIP, 'vitest.config.mjs': 'export default { test: {} };\n' });
    linkGameModules(project);
    const run = await runVitest(project, []);
    expect(run).toEqual({ refused: expect.stringMatching(/vitest\.config\.mjs does not build its config with defineGameViteConfig/) });
  });
});
