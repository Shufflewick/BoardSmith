import { readdirSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import vue from '@vitejs/plugin-vue';
import { parseAst } from 'vite';
import { configDefaults, mergeConfig } from 'vitest/config';
import { GAME_EXCLUDES, SIM_FILE, SIM_FILES, SIM_MODE, SIM_NAME, TEST_FILE } from './test-files.js';

/**
 * A game's whole vite and vitest config. A game's `vite.config.ts` is
 *
 *   import { defineGameViteConfig } from 'boardsmith/vite-config';
 *   export default defineGameViteConfig();
 *
 * and it has no `vitest.config.*` (vitest reads `vite.config.ts` when there is none). Settings of the
 * game's own (`test.setupFiles`, an extra `test.exclude`) are passed in and merged over this one, so
 * an exclude a game adds sits beside the shipped ones rather than replacing them.
 *
 * What it sets:
 * - The Vue plugin, keeping no template comments. A component whose template starts with one
 *   compiles to a fragment, which drops a parent's attributes in production, and the CLI may have
 *   loaded Vue's development compiler, which keeps them by default, before vite sets NODE_ENV (#1817).
 * - `resolve.dedupe: ['vue']`. `boardsmith` installs as a symlink to a checkout carrying its own
 *   copy of vue, so without it the bundle can hold two Vue runtimes, two reactivity systems and two
 *   provide/inject registries, which silently breaks state shared across the game/library boundary.
 *   A single-copy guarantee, not a version pin: the game installs whichever vue it likes.
 * - A test run that covers this checkout only. vitest's discovery walks into dot-directories, so it
 *   leaves out `.boardsmith/` (chunks built side by side in `.boardsmith/worktrees/`, scratch
 *   scripts), `.worktrees/` (agent-policy threads, each a full checkout with its own suite) and the
 *   in-browser smoke test under `tests/browser/` at any depth, which runs under Playwright
 *   (`boardsmith verify`, `boardsmith smoke`), not vitest. `configDefaults.exclude` is spread in
 *   because setting `exclude` at all replaces vitest's defaults.
 * - The rerun triggers of `rerunTriggers` below.
 * - The test classes of `testClasses` below: sims (`*.sim.test.ts`) run only under `--mode sims`.
 *
 * `boardsmith test`, `constraint-check`, `chunk-merge` and `verify` refuse a project whose config is
 * not built with this (`testRunScopeProblem`).
 *
 * Plain JavaScript, with its types in `index.d.ts`, because Node loads a vite config's imports
 * itself: it strips no TypeScript from a file under `node_modules`, where a packed or vendored
 * boardsmith lives.
 *
 * @param {import('vitest/config').UserConfig} [overrides]
 * @returns {import('vitest/config').UserConfig}
 */
export function defineGameViteConfig(overrides = {}) {
  const config = mergeConfig(
    {
      plugins: [vue({ template: { compilerOptions: { comments: false } } }), rerunTriggers(), testClasses()],
      resolve: { dedupe: ['vue'] },
      test: {
        exclude: [...configDefaults.exclude, ...GAME_EXCLUDES],
        poolOptions: TEST_POOL_OPTIONS,
      },
    },
    overrides,
  );
  // After the game's own plugins, so a late plugin of the game's cannot add an include it leaves wide.
  return { ...config, plugins: [...(config.plugins ?? []), simsOnly()] };
}

// Node 25+ defines a global localStorage that is undefined without --localstorage-file and hides jsdom's.
const WORKER_EXEC_ARGV = ['--no-experimental-webstorage'];
export const TEST_POOL_OPTIONS = { forks: { execArgv: WORKER_EXEC_ARGV }, threads: { execArgv: WORKER_EXEC_ARGV } };

/**
 * Files no test imports whose change makes `vitest --changed` run the whole suite: vitest's own
 * triggers, the project's `vite.config.*` or `vitest.config.*` (vitest 3's default glob ends in `/**`
 * and so misses the file itself, #1419, #1420), and its `boardsmith.json`, which `TestGame` and the
 * headless session read game options from (#1211). BoardSmith's own vitest config uses it too.
 *
 * Every trigger is anchored at the project root (vite's `root`, not a `test.root` inside it), which a
 * plugin learns from the config it is handed (#1307): vitest matches triggers against absolute paths
 * and its `**` skips dot folders, so an unanchored trigger missed a game checked out under
 * `.worktrees/`, and matched other checkouts' and folders' files.
 *
 * @returns {import('vite').Plugin}
 */
export function rerunTriggers() {
  return {
    name: 'boardsmith:rerun-triggers',
    config(config) {
      // vitest compares forward-slash paths, so a Windows root is written with them before glob characters are escaped.
      const root = resolve(config.root || process.cwd()).split(sep).join('/').replace(/[\\*?[\]{}()!+@|]/g, '\\$&');
      return { test: { forceRerunTriggers: [...configDefaults.forceRerunTriggers, '{vitest,vite}.config.*', 'boardsmith.json'].map((trigger) => `${root}/${trigger}`) } };
    },
  };
}

const SIM_TOOLS = {
  'boardsmith/testing': ['simulateRandomGames', 'replayRandomGame'],
  'boardsmith/sim': ['playGame'],
  'boardsmith/bot': ['createBot', 'MCTSBot'],
};

const WORKSPACE_FILE = /^vitest\.(workspace|projects)\.([cm]?[jt]s|json)$/;

/**
 * Gives each inline test project the run's test class (#2003). vitest starts an inline project in its
 * own mode, not the run's, and a project may extend a config without this plugin, so the class's
 * exclude and `simsOnly` go on the project itself. A project named by a path builds a config this cannot reach.
 *
 * @param {import('vitest/config').TestProjectConfiguration} project
 * @param {string} mode
 * @returns {import('vitest/config').TestProjectConfiguration}
 */
function classedProject(project, mode) {
  if (typeof project === 'string') {
    throw new Error(
      `The test project '${project}' is named by a path, so its tests would not keep to the run's test class: a plain run would run its sims, and \`boardsmith test --sims\` would skip them. ` +
        `Write it inline in test.projects in vite.config.ts, extending its config file: { extends: './<its config file>' }.`,
    );
  }
  if (typeof project === 'function') return async (env) => classedProject(await project(env), mode);
  return Promise.resolve(project).then((inline) => ({
    ...inline,
    mode,
    plugins: [...(inline.plugins ?? []), simsOnly()],
    test: { ...inline.test, exclude: [...configDefaults.exclude, ...GAME_EXCLUDES, ...(inline.test?.exclude ?? []), ...classExclude(mode)] },
  }));
}

/** @param {string} mode */
const classExclude = (mode) => (mode === SIM_MODE ? [] : [SIM_FILES]);

/**
 * Narrows a `--mode sims` run to the sims among the files its include names (#2003): each include
 * pattern becomes the files it matches whose name is also a sim's, so a project keeps its own files.
 * It comes after the game's own plugins and runs late, so it narrows the include they set.
 *
 * @returns {import('vite').Plugin}
 */
function simsOnly() {
  return {
    name: 'boardsmith:sims-only',
    enforce: 'post',
    config(config, { mode }) {
      if (mode !== SIM_MODE) return;
      // Set, not returned: vite would add the narrowed patterns beside the game's own.
      config.test = { ...config.test, include: (config.test?.include ?? configDefaults.include).map(simsPattern) };
    },
  };
}

/**
 * The sims among the files `pattern` matches: a last segment of `**` gains a sim's name, and any other
 * last segment must match both itself and a sim's name (`!(!(a)|!(b))` is a and b). A negated pattern
 * only removes files, so it stays as it is.
 *
 * @param {string} pattern
 */
function simsPattern(pattern) {
  if (pattern.startsWith('!') && !pattern.startsWith('!(')) return pattern;
  const slash = lastTopLevelSlash(pattern);
  const name = pattern.slice(slash + 1);
  if (name.includes('/')) {
    throw new Error(
      `The test include '${pattern}' groups a / in its last part, so a sims run cannot narrow it to the sims among its files. Write each alternative as its own include pattern.`,
    );
  }
  return name === '**' ? `${pattern}/${SIM_NAME}` : `${pattern.slice(0, slash + 1)}!(!(${name})|!(${SIM_NAME}))`;
}

/**
 * The index of the last `/` outside any `{}`, `()` or `[]` group, or -1.
 *
 * @param {string} pattern
 */
function lastTopLevelSlash(pattern) {
  let depth = 0;
  let slash = -1;
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    if (char === '\\') i++;
    else if ('{(['.includes(char)) depth++;
    else if ('})]'.includes(char)) depth--;
    else if (char === '/' && depth === 0) slash = i;
  }
  return slash;
}

/**
 * A game's test classes by file name (#1494): a unit test is `*.test.ts`, a sim is `*.sim.test.ts`.
 * Sims never run automatically: a plain run (`boardsmith test`, `verify`, the mutation runner,
 * agent-policy's `vitest run --changed` and suite slices) leaves them out, and `vitest --mode sims`
 * (`boardsmith test --sims`) runs only them, in every inline test project, each keeping its own include.
 *
 * A test file outside `*.sim.test.ts` that imports a sim tool (`SIM_TOOLS`) fails as vitest loads
 * it, naming the file and its new name, so a slow test cannot drift back into the automated suite.
 * The check lives here because this config is the one thing every run of a game's tests loads.
 * shortcut: it reads the test file's own imports only, so a helper module that wraps a sim tool passes; follow the imports if that happens.
 *
 * @returns {import('vite').Plugin}
 */
function testClasses() {
  let root = process.cwd();
  return {
    name: 'boardsmith:test-classes',
    config(config, { mode }) {
      const projectRoot = resolve(config.root || process.cwd());
      if (config.test?.workspace !== undefined || (!config.test?.projects && readdirSync(projectRoot).some((name) => WORKSPACE_FILE.test(name)))) {
        throw new Error(
          "A Vitest workspace (test.workspace, or a vitest.workspace or vitest.projects file) builds configs that would not keep to the run's test class. " +
            'List the projects inline in test.projects in vite.config.ts instead, and delete the workspace.',
        );
      }
      if (config.test?.projects) config.test.projects = config.test.projects.map((project) => classedProject(project, mode));
      return { test: { exclude: classExclude(mode) } };
    },
    configResolved(config) {
      root = config.root;
    },
    transform(code, id) {
      if (!TEST_FILE.test(id) || SIM_FILE.test(id)) return undefined;
      const used = parseAst(code).body.flatMap((node) => {
        const tools = node.type === 'ImportDeclaration' ? SIM_TOOLS[node.source.value] : undefined;
        if (tools === undefined) return [];
        const names = node.specifiers.flatMap((s) => (s.type === 'ImportSpecifier' && tools.includes(s.imported.name) ? [s.imported.name] : []));
        return names.length === 0 ? [] : [`${names.join(' and ')} from ${node.source.value}`];
      });
      if (used.length === 0) return undefined;
      const file = relative(root, id).split(sep).join('/');
      throw new Error(
        `${file} uses ${used.join(', ')}, which plays whole games. A test that does is a sim, and sims run only on request: ` +
          `rename it to ${file.replace(TEST_FILE, (suffix) => `.sim${suffix}`)} and run it with \`boardsmith test --sims\`.`,
      );
    },
  };
}
