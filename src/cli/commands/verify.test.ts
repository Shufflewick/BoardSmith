import { describe, it, expect, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { fixtureSandbox, stubSandboxEnv } from '../../testing/fixture-sandbox.test-helper.js';
import { escapeRegExp } from '../../utils/regexp.js';
import { holdableNames } from '../../testing/holdable-names.test-helper.js';
import { writeFakeTool } from '../lib/fake-tool.test-helper.js';
import { GAME_VITE_CONFIG } from '../lib/test-run-scope.js';
import { readVerifyResult, verifiedProblem } from '../lib/verify-result.js';
import { commitAll, git, writeFiles as write } from '../lib/verify-result.test-helper.js';
import { plantOtherRuns } from '../lib/command-build-dirs.test-helper.js';
import { check } from './verify-cli.test-helper.js';
import { VERIFY_CHECKS, changedSince, resolveBase, runVerify } from './verify.js';
import { repo, gameOnBranch, CHECKS, signoff } from './verify-fixture.test-helper.js';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 60_000 });

describe("the test check names vitest's report when it cannot read it (#1174)", () => {
  it('rather than taking the suite for one that wrote no report', async () => {
    const sandbox = fixtureSandbox('bs-verify-report-');
    const dir = join(sandbox.root, 'game');
    await write(dir, {
      'vite.config.ts': GAME_VITE_CONFIG,
      'tests/a.test.ts': "import { it } from 'vitest';\nit('runs', () => {});\n",
    });
    writeFakeTool(
      dir,
      'vitest',
      "const flag = '--outputFile.json=';\nrequire('node:fs').mkdirSync(process.argv.find((a) => a.startsWith(flag)).slice(flag.length));\n",
    );
    const report = join(dir, '.boardsmith');
    stubSandboxEnv(sandbox);
    vi.stubEnv('NODE_OPTIONS', sandbox.env.NODE_OPTIONS);
    try {
      await expect(VERIFY_CHECKS.test({ projectDir: dir, changed: { files: [] } } as unknown as Parameters<typeof VERIFY_CHECKS.test>[0])).rejects.toThrow(
        new RegExp(`Could not read ${escapeRegExp(report)}.*test-report\\.json \\(EISDIR\\)`),
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('resolveBase: where the changes are measured from', () => {
  it('defaults to the merge base with main, not main\'s newer commits', async () => {
    const dir = await repo({ 'src/a.ts': 'export const a = 1;\n' });
    const forkPoint = git(dir, 'rev-parse', 'HEAD').trim();
    git(dir, 'checkout', '-q', '-b', 'work');
    await write(dir, { 'src/a.ts': 'export const a = 2;\n' });
    commitAll(dir, 'work');
    git(dir, 'checkout', '-q', 'main');
    await write(dir, { 'src/b.ts': 'export const b = 1;\n' });
    commitAll(dir, 'main moves on');
    git(dir, 'checkout', '-q', 'work');

    expect(await resolveBase(dir, undefined)).toEqual({ ref: 'main', commit: forkPoint });
    expect(await resolveBase(dir, 'HEAD~1')).toEqual({ ref: 'HEAD~1', commit: forkPoint });
  });

  it('says to pass --base when there is no main branch, and names a --base it cannot find', async () => {
    const dir = await repo({ 'src/a.ts': '' });
    git(dir, 'branch', '-m', 'trunk');
    await expect(resolveBase(dir, undefined)).rejects.toThrow(/no main or master branch.*--base/s);
    await expect(resolveBase(dir, 'no-such-ref')).rejects.toThrow(/--base no-such-ref.*commit/s);
  });
});

describe('changedSince: the files and code lines a change touched', () => {
  it('counts committed, uncommitted and untracked changes, and mutates only code under src/', async () => {
    const dir = await repo({
      'src/rules.ts': 'export const a = 1;\nexport const b = 2;\nexport const c = 3;\n',
      'src/gone.ts': 'export const g = 1;\n',
      'tests/rules.test.ts': "it('x', () => {});\n",
    });
    const base = git(dir, 'rev-parse', 'HEAD').trim();
    await write(dir, { 'src/rules.ts': 'export const a = 1;\nexport const b = 20;\nexport const c = 3;\n' });
    commitAll(dir, 'change b');
    await write(dir, {
      'src/rules.ts': 'export const a = 1;\nexport const b = 20;\nexport const c = 30;\nexport const d = 4;\n',
      'src/ui/Board.vue': '<template><p>{{ 1 + 1 }}</p></template>\n',
      'tests/rules.test.ts': "it('y', () => {});\n",
      'README.md': 'notes\n',
    });
    await fs.rm(join(dir, 'src/gone.ts'));

    const changed = await changedSince(dir, base);
    expect(changed.files).toEqual(['README.md', 'src/gone.ts', 'src/rules.ts', 'src/ui/Board.vue', 'tests/rules.test.ts']);
    expect([...changed.code.keys()]).toEqual(['src/rules.ts', 'src/ui/Board.vue']);
    expect([...changed.code.get('src/rules.ts')!]).toEqual([2, 3, 4]);
    expect([...changed.code.get('src/ui/Board.vue')!]).toEqual([1]);
  });

  it('names paths from the game project, not the repository, when the game sits in a subfolder of its repo', async () => {
    const root = await repo({
      'README.md': 'the repository\n',
      'games/bid/src/rules.ts': 'export const a = 1;\n',
      'games/bid/tests/rules.test.ts': "it('x', () => {});\n",
      'games/other/src/rules.ts': 'export const o = 1;\n',
    });
    const dir = join(root, 'games', 'bid');
    const base = git(root, 'rev-parse', 'HEAD').trim();
    await write(root, {
      'games/bid/src/rules.ts': 'export const a = 2;\n',
      'games/other/src/rules.ts': 'export const o = 2;\n',
      'README.md': 'changed outside the game\n',
    });
    commitAll(root, 'change both games');
    await write(dir, { 'src/new.ts': 'export const n = 1;\n', 'tests/new.test.ts': "it('n', () => {});\n" });

    const changed = await changedSince(dir, base);
    expect(changed.files).toEqual(['src/new.ts', 'src/rules.ts', 'tests/new.test.ts']);
    expect([...changed.code.keys()]).toEqual(['src/new.ts', 'src/rules.ts']);
    expect([...changed.code.get('src/rules.ts')!]).toEqual([1]);
  });

  // git ends a name with a space with a tab and C-quotes one with a quote or non-ASCII letter (#834).
  const ODD_NAMES = holdableNames(['src/a b.ts', 'src/say"hi".ts', 'src/café.ts']);

  it('keeps committed changes to files whose names git would quote', async () => {
    const dir = await repo(Object.fromEntries(ODD_NAMES.map((name) => [name, 'export const a = 1;\nexport const b = 2;\n'])));
    const base = git(dir, 'rev-parse', 'HEAD').trim();
    await write(dir, Object.fromEntries(ODD_NAMES.map((name) => [name, 'export const a = 1;\nexport const b = 3;\n'])));
    commitAll(dir, 'change b');

    const changed = await changedSince(dir, base);
    const sorted = [...ODD_NAMES].sort();
    expect(changed.files).toEqual(sorted);
    expect([...changed.code.keys()]).toEqual([...ODD_NAMES].sort((a, b) => a.localeCompare(b)));
    for (const name of ODD_NAMES) expect([...changed.code.get(name)!]).toEqual([2]);
  });

  it('counts only the edited lines of a renamed file', async () => {
    const dir = await repo({ 'src/old.ts': 'export const a = 1;\nexport const b = 2;\nexport const c = 3;\n' });
    const base = git(dir, 'rev-parse', 'HEAD').trim();
    git(dir, 'mv', 'src/old.ts', 'src/new name.ts');
    await write(dir, { 'src/new name.ts': 'export const a = 1;\nexport const b = 20;\nexport const c = 3;\n' });
    commitAll(dir, 'rename and edit');

    const changed = await changedSince(dir, base);
    expect(changed.files).toEqual(['src/new name.ts']);
    expect([...changed.code.get('src/new name.ts')!]).toEqual([2]);
  });

  it('keeps untracked files whose names git would quote', async () => {
    const dir = await repo({ 'src/rules.ts': 'export const a = 1;\n' });
    const base = git(dir, 'rev-parse', 'HEAD').trim();
    await write(dir, Object.fromEntries(ODD_NAMES.map((name) => [name, 'export const n = 1;\n'])));

    const changed = await changedSince(dir, base);
    expect(changed.files).toEqual([...ODD_NAMES].sort());
    for (const name of ODD_NAMES) expect([...changed.code.get(name)!]).toEqual([1]);
  });
});

describe('boardsmith verify: a claim of green is refused when a test outside the changed files fails', () => {
  it('fails the full suite, names the file the change did not touch, and every done claim is refused', async () => {
    const dir = await gameOnBranch(true);
    const head = git(dir, 'rev-parse', 'HEAD').trim();

    const { result, path } = await runVerify({ projectDir: dir, checks: CHECKS, log: () => {} });

    expect(path).toBe(join(dir, '.boardsmith', 'verify', `${head}.json`));
    expect(await readVerifyResult(dir, head)).toEqual(result);
    expect(result.passed).toBe(false);
    expect(git(dir, 'status', '--porcelain')).toBe('');
    expect(result.commit).toBe(head);
    expect(result.cleanTree).toBe(true);
    expect(result.base.ref).toBe('main');
    expect(result.checks.map((c) => [c.name, c.passed])).toEqual([
      ['test', false],
      ['typecheck', true],
      ['build', true],
      ['validate', true],
      ['verbs', true],
    ]);
    const test = check(result, 'test');
    expect(test.summary).toBe('1 test failed in the full suite, in a file you did not change: tests/bid.test.ts.');
    expect(test.next).toBe('Run `boardsmith test` to see it.');
    expect(test.counts).toEqual({ files: 2, tests: 3, passed: 2, failed: 1, skipped: 0 });
    expect((await fs.readdir(join(dir, '.boardsmith'))).filter((name) => name.includes('test-run'))).toEqual([]);

    const problem = await verifiedProblem(dir);
    expect(problem).toContain('test: 1 test failed in the full suite, in a file you did not change: tests/bid.test.ts.');
    expect(problem).toContain('boardsmith verify');
    await expect(signoff(dir)).rejects.toThrow(/boardsmith verify/);
    expect(git(dir, 'status', '--porcelain')).toBe('');
  });

  it('passes once the whole suite is green, and the claim is accepted', async () => {
    const dir = await gameOnBranch(false);
    const expectOtherRunsKept = plantOtherRuns(dir);

    const { result } = await runVerify({ projectDir: dir, checks: CHECKS, log: () => {} });

    expectOtherRunsKept();
    expect(result.checks.filter((c) => !c.passed)).toEqual([]);
    expect(result.passed).toBe(true);
    expect(check(result, 'test').counts).toEqual({ files: 2, tests: 3, passed: 3, failed: 0, skipped: 0 });
    expect(await verifiedProblem(dir)).toBeUndefined();
  });

  it('passes on the main branch with no --base, since no check needs a change to measure (#1495)', async () => {
    const dir = await gameOnBranch(false);
    git(dir, 'checkout', '-q', 'main');
    git(dir, 'merge', '-q', '--ff-only', 'chunk/deal');

    const { result } = await runVerify({ projectDir: dir, checks: CHECKS, log: () => {} });

    expect(result.base).toEqual({ ref: 'main', commit: git(dir, 'rev-parse', 'HEAD').trim() });
    expect(result.passed).toBe(true);
  });
});

describe('the verbs check: every verb the game defines is dispatched through the engine by a test (#1486)', () => {
  const verbs = (projectDir: string) => VERIFY_CHECKS.verbs({ projectDir } as Parameters<typeof VERIFY_CHECKS.verbs>[0]);

  it('names a verb no test dispatches, wherever the game defines it, and passes once one does', async () => {
    const dir = await repo({
      'src/actions.ts': "export const draw = Action.create('draw');\nexport const pass = Action.create('pass');\n",
      'tests/draw.test.ts': "it('draws', () => { testGame.doAction(0, 'draw'); });\n",
    });
    const missing = await verbs(dir);
    expect(missing.passed).toBe(false);
    expect(missing.summary).toBe('1 of 2 verbs the game defines is not dispatched through the engine by any test: pass.');
    expect(missing.next).toContain("testGame.doAction(seat, 'verb')");

    await write(dir, { 'src/pass.test.ts': "it('passes', () => { testGame.doAction(0, 'pass'); });\n" });
    expect(await verbs(dir)).toEqual({ passed: true, summary: 'Every one of the 2 verbs the game defines is dispatched through the engine by a test.' });
  });

  it('names a boardsmith/next move no test plays, and counts a refused one as not played (#2059)', async () => {
    const dir = await repo({
      'src/rules/index.ts': `import { defineSchema, rulesFor, value } from 'boardsmith/next';
const rules = rulesFor(defineSchema({ n: value<number>() }));
const take = rules.move({ who: () => 1 }).apply(() => {});
const pass = rules.move({ who: () => 1 }).apply(() => {});
const moves = { take, 'pass': pass };
export const game = rules.game({ name: 'x', players: { min: 2, max: 2 }, setup: () => ({ n: 0 }), moves });
`,
      'tests/game.test.ts': "it('takes', () => { played.play(1, 'take'); expect(played.refusal(1, 'pass')).toMatch(/./); });\n",
    });
    expect((await verbs(dir)).summary).toBe('1 of 2 verbs the game defines is not dispatched through the engine by any test: pass.');

    await write(dir, { 'tests/pass.test.ts': "it('passes', () => { played.play(1, 'pass'); });\n" });
    expect((await verbs(dir)).passed).toBe(true);
  });

  it('reads a boardsmith/next move spread into moves from an object in the same file (#2059)', async () => {
    const dir = await repo({
      'src/rules/index.ts': `import { defineSchema, rulesFor, value } from 'boardsmith/next';
const rules = rulesFor(defineSchema({ n: value<number>() }));
const take = rules.move({ who: () => 1 }).apply(() => {});
const pass = rules.move({ who: () => 1 }).apply(() => {});
const combat = { take };
export const game = rules.game({ name: 'x', players: { min: 2, max: 2 }, setup: () => ({ n: 0 }), moves: { ...combat, pass } });
`,
      'tests/game.test.ts': "it('passes', () => { played.play(1, 'pass'); });\n",
    });
    expect((await verbs(dir)).summary).toBe('1 of 2 verbs the game defines is not dispatched through the engine by any test: take.');
  });

  it('refuses to count verbs when a boardsmith/next game takes its moves from another file, rather than reporting none (#2059)', async () => {
    const dir = await repo({
      'src/rules/moves.ts': `import { defineSchema, rulesFor, value } from 'boardsmith/next';
export const rules = rulesFor(defineSchema({ n: value<number>() }));
export const moves = { take: rules.move({ who: () => 1 }).apply(() => {}) };
`,
      'src/rules/index.ts': `import { moves, rules } from './moves.js';
export const game = rules.game({ name: 'x', players: { min: 2, max: 2 }, setup: () => ({ n: 0 }), moves });
`,
      'tests/game.test.ts': "it('nothing', () => {});\n",
    });
    await expect(verbs(dir)).rejects.toThrow(/src\/rules\/index\.ts[^]*moves[^]*object written where rules\.game is called/);
  });

  it('refuses to count verbs when a boardsmith/next game takes its whole config from another file (#2059)', async () => {
    const dir = await repo({
      'src/rules/config.ts': "export const config = { name: 'x', moves: {} };\n",
      'src/rules/index.ts': `import { rulesFor, defineSchema, value } from 'boardsmith/next';
import { config } from './config.js';
const rules = rulesFor(defineSchema({ n: value<number>() }));
export const game = rules.game(config);
`,
      'tests/game.test.ts': "it('nothing', () => {});\n",
    });
    await expect(verbs(dir)).rejects.toThrow(/src\/rules\/index\.ts[^]*object written where rules\.game is called/);
  });

  it.each([
    ['spreads an imported config', "import { rulesFor } from 'boardsmith/next';\nimport { gameDefinition } from './config.js';\ndeclare const rules: ReturnType<typeof rulesFor>;\nexport const game = rules.game({ ...gameDefinition, name: 'Variant' });\n"],
    ['passes a config imported beside its rules', "import { rules, config } from './config.js';\nexport const game = rules.game(config);\n"],
  ])('refuses to count verbs when a game %s (#2059)', async (_what, index) => {
    const dir = await repo({
      'src/rules/config.ts': "import { rulesFor } from 'boardsmith/next';\ndeclare const schema: Parameters<typeof rulesFor>[0];\nexport const rules = rulesFor(schema);\nexport const config = {};\nexport const gameDefinition = {};\n",
      'src/rules/index.ts': index,
      'tests/game.test.ts': "it('nothing', () => {});\n",
    });
    await expect(verbs(dir)).rejects.toThrow(/src\/rules\/index\.ts[^]*object written where rules\.game is called/);
  });

  it('passes over a game or world call that is not on the rules, such as a camera or an API client (#2059)', async () => {
    const dir = await repo({
      'src/rules/index.ts': `import { defineSchema, rulesFor, value } from 'boardsmith/next';
import { api } from './api.js';
declare const camera: { world(point: number): number };
const rules = rulesFor(defineSchema({ n: value<number>() }));
const take = rules.move({ who: () => 1 }).apply(() => {});
export const origin = camera.world(0);
export const loaded = api.game('id');
export const game = rules.game({ name: 'x', players: { min: 2, max: 2 }, setup: () => ({ n: 0 }), moves: { take } });
`,
      'src/rules/api.ts': "export const api = { game: (id: string) => id };\n",
      'tests/game.test.ts': "it('nothing', () => {});\n",
    });
    expect((await verbs(dir)).summary).toBe('1 of 1 verb the game defines is not dispatched through the engine by any test: take.');
  });

  it('reads the moves of a game built with game taken out of the rules (#2059)', async () => {
    const dir = await repo({
      'src/rules/index.ts': `import { defineSchema, rulesFor, value } from 'boardsmith/next';
const rules = rulesFor(defineSchema({ n: value<number>() }));
const { game: defineGame } = rules;
const take = rules.move({ who: () => 1 }).apply(() => {});
export const game = defineGame({ name: 'x', players: { min: 2, max: 2 }, setup: () => ({ n: 0 }), moves: { take } });
`,
      'tests/game.test.ts': "it('nothing', () => {});\n",
    });
    expect((await verbs(dir)).summary).toBe('1 of 1 verb the game defines is not dispatched through the engine by any test: take.');
  });

  it('counts a verb a test dispatches from data: a table row, a loop, a conditional or an order object (#1792)', async () => {
    const dir = await repo({
      'src/rules/game.ts': [
        "import { worldAction } from 'boardsmith/world';",
        'export const actions = [',
        ...['literal', 'eachRow', 'forOf', 'ternaryA', 'ternaryB', 'fromOrder'].map((verb) => `  worldAction('${verb}'),`),
        '];',
        '',
      ].join('\n'),
      'tests/game.test.ts': `import { it } from 'vitest';
declare const world: { take(seat: number, name: string, args?: object): Promise<unknown> };
it('literal', async () => { await world.take(1, 'literal'); });
it.each([{ name: 'eachRow' }] as const)('$name', async ({ name }) => { await world.take(1, name); });
it('for-of', async () => { for (const name of ['forOf'] as const) await world.take(1, name); });
it.each([true, false])('ternary %s', async (a) => { await world.take(1, a ? 'ternaryA' : 'ternaryB'); });
it('from an order', async () => {
  const order = { kind: 'fromOrder', planet: 'p' } as const;
  const { kind, ...args } = order;
  await world.take(1, kind, args);
});
`,
    });
    expect(await verbs(dir)).toEqual({ passed: true, summary: 'Every one of the 6 verbs the game defines is dispatched through the engine by a test.' });
  });

  it('counts a verb dispatched in tests a helper registers when a test file calls it, and not when one only imports it (#1845)', async () => {
    const defined = ['repair', 'viewPage', 'hooked', 'shared', 'nested', 'viaNamespace', 'asSuite', 'skipped', 'uncalled'];
    const dir = await repo({
      'src/rules/game.ts': [
        "import { worldAction } from 'boardsmith/world';",
        ...defined.map((verb) => `export const ${verb} = worldAction('${verb}');`),
        '',
      ].join('\n'),
      'tests/helpers/world.ts': 'export async function run(name: string) { await runner.apply({ command: { name, args: {} } }); }\n',
      'tests/helpers/repair-batch.ts': `import { beforeEach, it } from 'vitest';
import { run } from './world.js';
import { nestedTests } from './nested.js';
const sharedStep = () => run('shared');
export function repairBatchTests(build: () => unknown) {
  beforeEach(() => run('hooked'));
  it('repairs', async () => {
    build();
    await run('repair');
    await run('viewPage');
    await sharedStep();
  });
  it.skip('skipped', async () => { await run('skipped'); });
  nestedTests();
}
export function uncalledTests() {
  it('never registered', async () => { await run('uncalled'); });
}
`,
      'tests/helpers/nested.ts': "import { it } from 'vitest';\nimport { run } from './world.js';\nexport const nestedTests = () => it('nested', () => run('nested'));\n",
      'tests/helpers/suites.ts': `import { it } from 'vitest';
import { run } from './world.js';
export const namespaced = () => it('namespaced', () => run('viaNamespace'));
export const suite = () => it('in a suite', () => run('asSuite'));
`,
      'tests/repair-batch.test.ts': `import { describe } from 'vitest';
import { repairBatchTests, uncalledTests } from './helpers/repair-batch.js';
import * as suites from './helpers/suites.js';
void uncalledTests;
repairBatchTests(() => ({}));
suites.namespaced();
describe('as a suite', suites.suite);
`,
    });
    expect((await verbs(dir)).summary).toBe('2 of 9 verbs the game defines are not dispatched through the engine by any test: skipped, uncalled.');
  });
});
