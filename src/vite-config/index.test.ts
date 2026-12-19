import { describe, it, expect } from 'vitest';
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configDefaults } from 'vitest/config';
import { defineGameViteConfig } from './index.js';
import { VITEST_EXCLUDES } from './test-files.js';
import { tempTree } from '../testing/temp-tree.test-helper.js';
import { INSTALLED_MODULES, VITEST_SCRIPT } from '../testing/installed-modules.test-helper.js';
import { commitAll, git, initRepo } from '../cli/lib/verify-result.test-helper.js';

const CHECKOUT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function packedGame(prefix: string, within = ''): string {
  const tree = tempTree(prefix);
  const game = join(tree, within);
  const packed = join(game, 'node_modules', 'boardsmith');
  mkdirSync(join(packed, 'src'), { recursive: true });
  cpSync(join(CHECKOUT, 'package.json'), join(packed, 'package.json'));
  cpSync(join(CHECKOUT, 'src', 'vite-config'), join(packed, 'src', 'vite-config'), { recursive: true });
  for (const name of readdirSync(INSTALLED_MODULES)) symlinkSync(join(INSTALLED_MODULES, name), join(game, 'node_modules', name), 'dir');
  writeFileSync(join(game, 'package.json'), '{ "type": "module" }\n');
  writeFileSync(join(game, 'vite.config.ts'), "import { defineGameViteConfig } from 'boardsmith/vite-config';\nexport default defineGameViteConfig();\n");
  return game;
}

describe('defineGameViteConfig', () => {
  it('gives a game the Vue plugin and one Vue runtime', () => {
    const config = defineGameViteConfig();
    expect(config.plugins?.flat().map((p) => (p && typeof p === 'object' && 'name' in p ? p.name : p))).toEqual(['vite:vue', 'boardsmith:rerun-triggers', 'boardsmith:test-classes', 'boardsmith:sims-only']);
    expect(config.resolve?.dedupe).toEqual(['vue']);
  });

  it("copies vitest's default excludes for the CLI, which does not load vitest", () => {
    expect(VITEST_EXCLUDES).toEqual(configDefaults.exclude);
  });

  it("anchors the rerun triggers at the project root, not a test root inside it (#1307)", () => {
    const plugin = defineGameViteConfig().plugins?.flat().find((p) => p && typeof p === 'object' && 'name' in p && p.name === 'boardsmith:rerun-triggers') as unknown as { config: (c: object) => { test: { forceRerunTriggers: string[] } } };
    // Resolved, so on Windows the root carries its drive, as a real project root does.
    const root = resolve('/p/game');
    const { test } = plugin.config({ root, test: { root: join(root, 'tests') } });
    const forward = root.split(sep).join('/');
    expect(test.forceRerunTriggers).toEqual([...configDefaults.forceRerunTriggers, '{vitest,vite}.config.*', 'boardsmith.json'].map((t) => `${forward}/${t}`));
  });

  it("keeps a game's own settings, adding its excludes to the shipped ones", () => {
    const config = defineGameViteConfig({ test: { setupFiles: ['./tests/setup.ts'], exclude: ['tests/tdd/**'] } });
    expect(config.test?.setupFiles).toEqual(['./tests/setup.ts']);
    expect(config.test?.exclude).toEqual([
      ...configDefaults.exclude,
      '.boardsmith/**',
      '.worktrees/**',
      '**/tests/browser/**',
      'tests/tdd/**',
    ]);
    expect(config.resolve?.dedupe).toEqual(['vue']);
  });

  it('loads from a packed boardsmith under node_modules, where Node strips no TypeScript', () => {
    const game = packedGame('bs-vite-config-packed-');
    for (const file of ['tests/a.test.ts', '.worktrees/x/tests/a.test.ts', '.boardsmith/worktrees/y/tests/a.test.ts']) {
      mkdirSync(dirname(join(game, file)), { recursive: true });
      writeFileSync(join(game, file), "import { it } from 'vitest';\nit('holds', () => {});\n");
    }

    const listed = spawnSync(process.execPath, [VITEST_SCRIPT, 'list', '--filesOnly'], { cwd: game, encoding: 'utf-8' });

    expect(`${listed.stdout}${listed.stderr}`.trim()).toBe('tests/a.test.ts');
    expect(listed.status).toBe(0);
  }, 60_000);

  function packedGameWith(prefix: string, files: Record<string, string>): string {
    const game = packedGame(prefix);
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(game, file)), { recursive: true });
      writeFileSync(join(game, file), text);
    }
    return game;
  }

  const PASSING = "import { it } from 'vitest';\nit('holds', () => {});\n";

  it.each([
    [[], ['tests/a.test.ts', 'tests/e.spec.js']],
    [['--mode', 'sims'], ['tests/b.sim.test.ts', 'tests/c.sim.spec.ts', 'tests/d.sim.test.js']],
  ])('leaves the sims out of a run, and runs only them in vitest %j (#1494)', (args, expected) => {
    // `boardsmith test --sims` is `vitest run --mode sims`; every other run (verify, slices, --changed) is plain.
    const files = ['tests/a.test.ts', 'tests/b.sim.test.ts', 'tests/c.sim.spec.ts', 'tests/d.sim.test.js', 'tests/e.spec.js'];
    const game = packedGameWith('bs-vite-config-classes-', Object.fromEntries(files.map((file) => [file, PASSING])));

    const listed = spawnSync(process.execPath, [VITEST_SCRIPT, 'list', '--filesOnly', ...args], { cwd: game, encoding: 'utf-8' });

    expect(`${listed.stdout}${listed.stderr}`.trim().split('\n').sort()).toEqual(expected);
    expect(listed.status).toBe(0);
  }, 60_000);

  it.each([
    ["{ include: ['tests/**/*.test.ts'] }", 'tests/b.sim.test.ts'],
    ["{ include: ['tests/**/*.ts'] }", 'tests/b.sim.test.ts'],
    ["{ include: ['tests/**'] }", 'tests/b.sim.test.ts'],
    ["{ projects: [{ extends: true, test: { name: 'p', include: ['tests/**/*.ts'] } }] }", '[p] tests/b.sim.test.ts'],
    ["{ include: ['{src,tests}/**/*.{ts,js}'] }", 'tests/b.sim.test.ts'],
    ["{}, plugins: [{ name: 'late', enforce: 'post', config: () => ({ test: { include: ['tests/**/*.ts'] } }) }]", 'tests/b.sim.test.ts'],
  ])('runs only the sims under --mode sims, whatever include the game passes in: %s (#1494, #2003)', (test, expected) => {
    const game = packedGameWith('bs-vite-config-classes-include-', {
      'vite.config.ts': `import { defineGameViteConfig } from 'boardsmith/vite-config';\nexport default defineGameViteConfig({ test: ${test} });\n`,
      'tests/a.test.ts': PASSING,
      'tests/b.sim.test.ts': PASSING,
      'tests/rules.check.ts': PASSING,
    });

    const listed = spawnSync(process.execPath, [VITEST_SCRIPT, 'list', '--filesOnly', '--mode', 'sims'], { cwd: game, encoding: 'utf-8' });

    expect(`${listed.stdout}${listed.stderr}`.trim()).toBe(expected);
    expect(listed.status).toBe(0);
  }, 60_000);

  it.each([
    [[], ['[node] tests/a.test.ts', '[node] tests/foo.simulate.test.ts', '[ui] ui/c.test.ts']],
    [['--mode', 'sims'], ['[node] tests/b.sim.test.ts', '[ui] ui/d.sim.test.ts']],
  ])('selects each test class inside inline projects, keeping each project its own files, in vitest %j (#2003)', (args, expected) => {
    // The ui project extends a config without the game's plugin, as a browser project's config may.
    const game = packedGameWith('bs-vite-config-classes-projects-', {
      'vite.config.ts':
        "import { defineGameViteConfig } from 'boardsmith/vite-config';\nexport default defineGameViteConfig({ test: { projects: [\n" +
        "  async () => ({ extends: true, test: { name: 'node', exclude: ['ui/**'] } }),\n" +
        "  { extends: './vitest.ui.config.ts', test: { name: 'ui' } },\n] } });\n",
      'vitest.ui.config.ts': "import { defineConfig } from 'vitest/config';\nexport default defineConfig({ test: { include: ['ui/**/*.test.ts'] } });\n",
      'tests/a.test.ts': PASSING,
      'tests/foo.simulate.test.ts': PASSING,
      'tests/b.sim.test.ts': PASSING,
      'ui/c.test.ts': PASSING,
      'ui/d.sim.test.ts': PASSING,
    });

    const listed = spawnSync(process.execPath, [VITEST_SCRIPT, 'list', '--filesOnly', ...args], { cwd: game, encoding: 'utf-8' });

    expect(`${listed.stdout}${listed.stderr}`.trim().split('\n').sort()).toEqual(expected);
    expect(listed.status).toBe(0);
  }, 60_000);

  it.each([
    [{ 'vite.config.ts': "import { defineGameViteConfig } from 'boardsmith/vite-config';\nexport default defineGameViteConfig({ test: { projects: ['tests'] } });\n" }, "The test project 'tests' is named by a path"],
    [{ 'vite.config.ts': "import { defineGameViteConfig } from 'boardsmith/vite-config';\nexport default defineGameViteConfig({ test: { workspace: [{ extends: true }] } });\n" }, 'A Vitest workspace'],
    [{ 'vitest.workspace.ts': 'export default [{ extends: true }];\n' }, 'A Vitest workspace'],
  ])('refuses test projects it cannot hold to the test classes, in a plain run and a sims run: %j (#2003)', (files, refusal) => {
    const game = packedGameWith('bs-vite-config-classes-project-refused-', { ...files, 'tests/b.sim.test.ts': PASSING });

    for (const args of [[], ['--mode', 'sims']]) {
      const listed = spawnSync(process.execPath, [VITEST_SCRIPT, 'list', '--filesOnly', ...args], { cwd: game, encoding: 'utf-8' });

      expect(`${listed.stdout}${listed.stderr}`).toContain(refusal);
      expect(listed.status).not.toBe(0);
    }
  }, 60_000);

  it('refuses a sims run whose include groups a slash in its last part, saying how to split it (#2003)', () => {
    const game = packedGameWith('bs-vite-config-classes-include-grouped-', {
      'vite.config.ts': "import { defineGameViteConfig } from 'boardsmith/vite-config';\nexport default defineGameViteConfig({ test: { include: ['{tests/**/*.ts,ui/*.ts}'] } });\n",
      'tests/b.sim.test.ts': PASSING,
    });

    const listed = spawnSync(process.execPath, [VITEST_SCRIPT, 'list', '--filesOnly', '--mode', 'sims'], { cwd: game, encoding: 'utf-8' });

    expect(`${listed.stdout}${listed.stderr}`).toContain(
      "The test include '{tests/**/*.ts,ui/*.ts}' groups a / in its last part, so a sims run cannot narrow it to the sims among its files. Write each alternative as its own include pattern.",
    );
    expect(listed.status).not.toBe(0);
  }, 60_000);

  it('refuses a plain test file that calls simulateRandomGames, telling them to rename it (#1494)', () => {
    const game = packedGameWith('bs-vite-config-sim-tool-', {
      'tests/a.test.ts': "import { it } from 'vitest';\nimport { simulateRandomGames } from 'boardsmith/testing';\nit('plays', () => simulateRandomGames);\n",
    });

    const run = spawnSync(process.execPath, [VITEST_SCRIPT, 'run'], { cwd: game, encoding: 'utf-8' });

    expect(`${run.stdout}${run.stderr}`).toContain(
      'tests/a.test.ts uses simulateRandomGames from boardsmith/testing, which plays whole games. A test that does is a sim, and sims run only on request: rename it to tests/a.sim.test.ts and run it with `boardsmith test --sims`.',
    );
    expect(run.status).not.toBe(0);
  }, 60_000);

  function refusal(code: string, id: string): string | undefined {
    const plugin = defineGameViteConfig().plugins?.flat().find((p) => p && typeof p === 'object' && 'name' in p && p.name === 'boardsmith:test-classes') as unknown as { configResolved: (c: object) => void; transform: (code: string, id: string) => unknown };
    plugin.configResolved({ root: '/p/game' });
    try {
      plugin.transform(code, id);
      return undefined;
    } catch (error) {
      return (error as Error).message;
    }
  }

  it.each([
    ["import { simulateRandomGames as sim } from 'boardsmith/testing';", 'simulateRandomGames from boardsmith/testing'],
    ["import { replayRandomGame } from 'boardsmith/testing';", 'replayRandomGame from boardsmith/testing'],
    ["import { playGame } from 'boardsmith/sim';", 'playGame from boardsmith/sim'],
    ["import { createBot, searchCopyForSeat } from 'boardsmith/bot';", 'createBot from boardsmith/bot'],
    ["import { MCTSBot } from 'boardsmith/bot';", 'MCTSBot from boardsmith/bot'],
  ])('names the sim tool a plain test file uses: %s (#1494)', (code, named) => {
    expect(refusal(code, '/p/game/tests/x.spec.ts')).toContain(`tests/x.spec.ts uses ${named}, which plays whole games.`);
    expect(refusal(code, '/p/game/tests/x.spec.ts')).toContain('rename it to tests/x.sim.spec.ts');
  });

  it.each([
    ["import { simulateRandomGames } from 'boardsmith/testing';", '/p/game/tests/x.sim.test.ts'],
    ["import { simulateRandomGames } from 'boardsmith/testing';", '/p/game/tests/x.sim.spec.js'],
    ["import { playGame } from 'boardsmith/sim';", '/p/game/src/sim/run.ts'],
    ["import { searchCopyForSeat, parseBotLevel } from 'boardsmith/bot';", '/p/game/tests/x.test.ts'],
    ["import { createTestGame } from 'boardsmith/testing';", '/p/game/tests/x.test.ts'],
  ])('lets a sim file, a non-test file, or a test using no sim tool through: %s at %s (#1494)', (code, id) => {
    expect(refusal(code, id)).toBeUndefined();
  });

  function changedRun(within: string, changed: string) {
    const game = packedGame('bs-vite-config-rerun-', within);
    writeFileSync(join(game, 'boardsmith.json'), '{ "name": "g" }\n');
    mkdirSync(dirname(join(game, changed)), { recursive: true });
    if (!existsSync(join(game, changed))) writeFileSync(join(game, changed), '{ "name": "g" }\n');
    mkdirSync(join(game, 'tests'), { recursive: true });
    writeFileSync(join(game, 'tests', 'a.test.ts'), "import { it } from 'vitest';\nit('holds', () => {});\n");
    writeFileSync(join(game, '.gitignore'), 'node_modules\n');
    initRepo(game);
    commitAll(game, 'base');
    appendFileSync(join(game, changed), '\n');
    expect(git(game, 'status', '--porcelain')).toBe(` M ${changed}\n`);
    return spawnSync(process.execPath, [VITEST_SCRIPT, 'run', '--changed', 'HEAD', '--passWithNoTests'], { cwd: game, encoding: 'utf-8' });
  }

  it.each([
    ['', 'boardsmith.json'],
    ['.worktrees/t', 'boardsmith.json'],
    ['.worktrees/t', 'package.json'],
    ['', 'vite.config.ts'],
    ['.worktrees/t', 'vite.config.ts'],
  ])('runs every test under --changed when only its own config changed, in a game at "%s": %s (#1211, #1307)', (within, changed) => {
    // No test imports boardsmith.json or vite.config.ts, yet tests read their options from them (#1420).
    const run = changedRun(within, changed);

    expect(`${run.stdout}${run.stderr}`).toContain('tests/a.test.ts');
    expect(run.status).toBe(0);
  }, 60_000);

  it.each(['sub/boardsmith.json', '.worktrees/x/boardsmith.json', '.boardsmith/worktrees/y/boardsmith.json'])(
    'runs no test under --changed when only a boardsmith.json other than its own changed: %s (#1307)',
    (changed) => {
      const run = changedRun('', changed);

      expect(`${run.stdout}${run.stderr}`).not.toContain('tests/a.test.ts');
      expect(run.status).toBe(0);
    },
    60_000,
  );
});
