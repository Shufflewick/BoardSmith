import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, matchesGlob, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { browserScripts, recordRealtimeFrames, runBrowserRegression, runUntilHung } from './browser-harness.mjs';
import { BROWSER_SUITE_CONFIG } from '../src/cli/commands/test.ts';
// Imported so `vitest run --changed` runs this file, which lists the suite through it, when it changes (#1375).
import browserConfig from '../vitest.browser.config.ts';
import policy from '../.agent-policy.json';

// Links the files this check reads, so `vitest run --changed` runs it when only one changes; nothing loads (#1504).
import.meta.glob(['/src/testing/installed-modules.test-helper.ts', '/src/cli/spawn-cli.test-helper.ts']);

// Links the files this test reads by path, so `--changed` runs it when one alone changes; nothing loads (#1418).
import.meta.glob(['../src/cli/commands/fixture-table.test-helper.ts']);
// Links the browser suite's test file, which `vitest list` collects, so `--changed` runs this file (#1409).
import.meta.glob('./browser-regressions.browser-test.mjs');
// Links the commands the import walk starts from, so `--changed` runs this file when one changes (#1425).
import.meta.glob(['../src/cli/commands/init.ts', '../src/cli/commands/dev.ts', '../src/cli/lib/config.ts', '../src/game-tsconfig.json', '../tsconfig.json', '../docs/motion/pages.mjs']);
import.meta.glob(['../docs/brand/boardsmith.svg', '../src/cli/new-game/{table,realtime}.md'], { query: '?raw' });
// Links the scripts and setup files the walk reads, for the same reason; nothing loads (#1425).
import.meta.glob(['./*-browser.mjs', './untracked-guard/*.mjs', './test-home/*.mjs', '!./{untracked-guard,test-home}/*.test.mjs']);

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const REPO = join(SCRIPTS, '..');

const read = (name) => readFileSync(join(SCRIPTS, name), 'utf8');

const vitest = join(dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');
// Run, not parsed, so each case of an it.each is listed by its own name.
const listed = spawnSync(process.execPath, [vitest, 'list', '--no-staticParse', '--config', BROWSER_SUITE_CONFIG], {
  cwd: REPO,
  encoding: 'utf8',
});
const browserSuiteCases = `${listed.stdout}${listed.stderr}`;

describe('#231: the fixture game has one owner', () => {
  it('finds the browser regressions to check', () => {
    // If this ever reads zero, the naming changed and every assertion below went quiet.
    expect(browserScripts().length).toBeGreaterThanOrEqual(3);
  });

  it.each(browserScripts())('%s runs through runBrowserRegression', (name) => {
    expect(
      read(name),
      `${name} must run through runBrowserRegression. That is the only place that ` +
        `stops the host before removing the project and exits only after both, ` +
        `which is the whole of the fix for #231.`,
    ).toContain('runBrowserRegression(');
  });

  it.each(browserScripts())('%s does not remove a directory itself', (name) => {
    expect(read(name), `${name} must not remove its own fixture; the harness does`).not.toMatch(
      /\brm(Sync|dir|)\s*\(/,
    );
  });

  it.each(browserScripts())('%s cannot start a host or write a fixture on its own', (name) => {
    const source = read(name);
    for (const lifetime of ['withFixtureStepped', 'withFixtureRealtime', 'withMotionGraphics', 'withBuiltStepped', 'withSite']) {
      expect(source, `${name} must not take the fixture lifetime apart`).not.toContain(lifetime);
    }
  });
});

describe('every browser regression launches the one Chromium build the harness picks', () => {
  it.each(browserScripts())('%s launches through the harness, not chromium.launch()', (name) => {
    const source = read(name);
    expect(source, `${name} must launch with the harness's launch()`).toMatch(/await launch\((\{ classicScrollbars: true \})?\)/);
    expect(source, `${name} must not choose its own browser build`).not.toContain('chromium.launch(');
  });

  it('launches the full Chromium build, headless', () => {
    expect(read('browser-harness.mjs')).toContain("chromium.launch({ channel: 'chromium',");
  });
});

describe('#1669: a regression waits for transitions through the harness settle', () => {
  it.each(browserScripts())('%s does not wait on an animation finished promise itself', (name) => {
    expect(read(name), `${name} must wait for transitions with the harness's settle(frame)`).not.toMatch(/\.finished\b/);
  });
});

describe('#1604: a regression that lays a page out at phone size names its browsers', () => {
  it.each(browserScripts())('%s names its engines when it uses a phone viewport or touch', (name) => {
    const source = read(name);
    if (!/width: (3\d\d|4[0-3]\d)\b|\b844\b|hasTouch/.test(source)) return;
    expect(
      source,
      `${name} lays a page out at phone size, so its runBrowserRegression call must name the browsers it runs in: ` +
        "`engines: ['chromium', 'webkit']`, since WebKit is where iOS differs, or `engines: ['chromium']` with a comment saying why WebKit cannot run it.",
    ).toMatch(/engines: \[/);
  });
});

describe('#231: the fixture game stops the host before it removes the project', () => {
  const table = readFileSync(join(REPO, 'src', 'cli', 'commands', 'fixture-table.test-helper.ts'), 'utf8');

  it('withFixtureProject, behind withFixtureRealtime, awaits the stop inside the guard that removes the project', () => {
    const body = table.slice(table.indexOf('async function withFixtureProject'));
    const stop = body.indexOf('await started.finish(');
    const remove = body.indexOf('rmSync(parent');
    expect(stop, 'withFixtureProject must await the host stop').toBeGreaterThan(-1);
    expect(remove, 'withFixtureProject must remove the fixture').toBeGreaterThan(-1);
    expect(
      stop,
      'the stop must be awaited BEFORE the fixture is removed, or the removal races ' +
        'the host it never stopped (#231)',
    ).toBeLessThan(remove);
  });
});

describe('#358: a browser regression finds the packages where Node does', () => {
  // Starts a browser script in a node of its own, which under full-suite load on Windows passes Vitest's default. A hang guard, not a budget.
  it('gets past the install check in any checkout, a worktree included', { timeout: 30_000 }, () => {
    const run = spawnSync(process.execPath, [join(SCRIPTS, 'realtime-lobby-browser.mjs')], {
      cwd: REPO,
      encoding: 'utf8',
      env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: join(REPO, 'no-browsers-here') },
    });
    const output = `${run.stdout}${run.stderr}`;
    expect(run.status).toBe(1);
    expect(output).not.toContain('no node_modules/vue');
    expect(output).toContain('Run `boardsmith install-browser`');
    expect(output).not.toContain('does not depend on a browser');
  });
});

// In a variable of its own: Vite drops the links of a glob written inside Object.keys(), and `--changed` needs them.
const guideFiles = import.meta.glob('/docs/**/*.md', { query: '?raw' });
const guidePages = Object.keys(guideFiles).map((path) => path.slice(1));

const inLibrary = (path) => /^src\/(?!cli\/|testing\/|site\/|game-tsconfig\.json$)/.test(path);

// `import { type A }` still loads its module: verbatimModuleSyntax keeps it as `import {}`.
const isStaticLoad = (node) =>
  (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && !(node.importClause?.isTypeOnly ?? node.isTypeOnly);

const isDynamicLoad = (node) =>
  ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && ts.isStringLiteralLike(node.arguments[0]);

function runtimeImports(path) {
  const source = ts.createSourceFile(path, readFileSync(join(REPO, path), 'utf8'), ts.ScriptTarget.Latest);
  const specifiers = [];
  const visit = (node) => {
    if (isStaticLoad(node)) specifiers.push(node.moduleSpecifier.text);
    else if (isDynamicLoad(node)) specifiers.push(node.arguments[0].text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return specifiers.filter((specifier) => specifier.startsWith('.')).map((specifier) => {
    const target = join(REPO, dirname(path), specifier);
    // tsx loads a `.js` specifier from its `.ts` source.
    const file = [target, target.replace(/\.js$/, '.ts'), `${target}.ts`, join(target, 'index.ts')].find((f) => existsSync(f) && statSync(f).isFile());
    if (!file) throw new Error(`${path} imports ${specifier}, which is no file in this checkout`);
    // Written with /, as the policy's whenChanged and the entries above are.
    return relative(REPO, file).split(sep).join('/');
  });
}

function browserSuiteFiles() {
  const { include, globalSetup, setupFiles } = browserConfig.test;
  const entries = [
    BROWSER_SUITE_CONFIG, ...include, ...globalSetup, ...setupFiles,
    'scripts/browser-harness.mjs', ...browserScripts().map((name) => `scripts/${name}`),
    'src/cli/commands/test.ts',
    // The fixture runs these as child processes, which no import shows.
    'src/cli/commands/init.ts', 'src/cli/commands/dev.ts', 'docs/motion/pages.mjs',
    // The suite's hand-run scripts import it from their source text.
    'src/cli/lib/config.ts',
    // Every game the suite makes with `boardsmith init` inherits it.
    'src/game-tsconfig.json',
    // `boardsmith init` writes one into each of those games.
    'src/cli/new-game/table.md', 'src/cli/new-game/realtime.md',
    // Every page of the site shows it.
    'docs/brand/boardsmith.svg',
    // Vite reads it for the library source the games link to, and serves no page when it cannot.
    'tsconfig.json',
    ...guidePages,
  ];
  const found = new Set(['bin/boardsmith.js', 'src/cli/cli.ts']);
  const walk = (path) => {
    if (found.has(path) || inLibrary(path)) return;
    found.add(path);
    if (/\.[cm]?[jt]s$/.test(path)) runtimeImports(path).forEach(walk);
  };
  entries.forEach(walk);
  return [...found].sort();
}

describe('#533: every browser regression runs automatically', () => {
  it('runs the browser suite at merge when UI, dev host or a file the browser suite is built from changes', () => {
    expect(policy.merge?.extraMergeSteps, 'merge.extraMergeSteps in .agent-policy.json').toBeDefined();
    const step = policy.merge.extraMergeSteps.find((s) => s.name === 'browser');
    expect(step).toMatchObject({ run: 'node bin/boardsmith.js test --browser' });
    const runsFor = (path) => new RegExp(step.whenChanged).test(path);
    for (const path of ['src/ui/components/PlayShell.vue', 'src/stepped/ui/TablePage.vue', 'src/cli/dev-host/stepped-host-main.ts', 'scripts/ordered-list-browser.mjs', 'docs/motion/hidden-information.js', 'docs/README.md', 'docs/kit.md', 'docs/api/client.md', 'src/game-tsconfig.json', 'package.json', 'package-lock.json', 'src/site/home.html', 'src/site/site.css']) {
      expect(runsFor(path), path).toBe(true);
    }
    const missing = browserSuiteFiles().filter((path) => !runsFor(path));
    expect(missing, `The browser suite runs these files, so add each to the browser step's whenChanged in .agent-policy.json:\n${missing.join('\n')}\n`).toEqual([]);
    for (const path of ['src/stepped/game.ts', 'src/cli/commands/verify.ts', 'docs/brand/style-guide.html', 'vitest.config.ts', 'scripts/browser-harness.test.mjs']) {
      expect(runsFor(path), path).toBe(false);
    }
  });

  it('leaves no file the browser suite runs untested, or a change to it alone would skip the check above', () => {
    const untested = browserSuiteFiles().filter((path) => policy.untested.some((glob) => matchesGlob(path, glob)));
    expect(untested, 'take these out of `untested` in .agent-policy.json; this test is related to them').toEqual([]);
  });

  it('runs the browser suite after typecheck and before the slow related tests', () => {
    const names = policy.verify.map((check) => check.name);
    const step = policy.merge.extraMergeSteps.find((s) => s.name === 'browser');
    expect(step, 'merge.extraMergeSteps has no step named browser').toBeDefined();
    const after = step.after;
    expect(names, 'the verify list needs typecheck and related-tests').toEqual(expect.arrayContaining(['typecheck', 'related-tests']));
    expect(names, `browser runs after "${after}", which is not a verify check`).toContain(after);
    expect(names.indexOf(after)).toBeGreaterThanOrEqual(names.indexOf('typecheck'));
    expect(names.indexOf(after)).toBeLessThan(names.indexOf('related-tests'));
  });

  it('lists the browser suite without an error', () => {
    expect(listed.status, browserSuiteCases).toBe(0);
  });

  it.each(browserScripts())('%s is a case of the browser suite', (name) => {
    expect(browserSuiteCases, `${name} has no case in \`boardsmith test --browser\``).toContain(name);
  });
});

describe('#922: one recorder for the real-time socket\'s frames', () => {
  function pageWithSocket(page, url) {
    const ws = Object.assign(new EventEmitter(), { url: () => url });
    page.emit('websocket', ws);
    return ws;
  }

  it('parses the frames each way and keeps one that is not a JSON object as text, rather than crashing', () => {
    const page = new EventEmitter();
    const frames = recordRealtimeFrames(page);
    const realtime = pageWithSocket(page, 'ws://127.0.0.1:5173/__boardsmith/realtime');
    const vite = pageWithSocket(page, 'ws://127.0.0.1:5173/?token=vite-hmr');
    realtime.emit('framesent', { payload: '{"type":"pick","requestId":1}' });
    realtime.emit('framesent', { payload: 'ping' });
    realtime.emit('framereceived', { payload: 'null' });
    realtime.emit('framereceived', { payload: '{"type":"pick_result","requestId":1}' });
    vite.emit('framesent', { payload: '{"type":"vite"}' });
    expect(frames.sent).toEqual([{ type: 'pick', requestId: 1 }, { unparsed: 'ping' }]);
    expect(frames.received).toEqual([{ unparsed: 'null' }, { type: 'pick_result', requestId: 1 }]);
  });

  it.each(browserScripts())('%s records socket frames through the browser harness', (name) => {
    expect(read(name), `${name} listens for socket frames itself; use a browser harness recorder`).not.toMatch(
      /framesent|framereceived/,
    );
  });
});

describe('#1318: a real-time fixture is `true` or `{ devFlags, files }`', () => {
  it.each([[null], [{ files: null }], [{ devFlags: 'x' }]])('refuses realtime: %j before it serves anything', async (realtime) => {
    await expect(runBrowserRegression({ script: 'x-browser.mjs', realtime }, () => 0)).rejects.toThrow(
      'x-browser.mjs: `realtime` is `true` or a configuration with `devFlags` and `files`',
    );
  });
});

describe('#1604: a script names the browsers it runs in', () => {
  it.each([[[]], [['edge']], [['chromium', 'safari']]])('refuses engines: %j before it serves anything', async (engines) => {
    await expect(runBrowserRegression({ script: 'x-browser.mjs', engines, realtime: true }, () => 0)).rejects.toThrow(
      "x-browser.mjs: `engines` lists 'chromium', 'webkit' and/or 'firefox'",
    );
  });
});

describe('#1645: a browser regression that hangs is stopped, and says how far it got', () => {
  // Windows ends a child at once on SIGTERM, running no handler, so a stopped script has no last words there.
  const lastWords = it.skipIf(process.platform === 'win32');
  const hungOnceItPrints = (marker) => (child) =>
    new Promise((resolve) => child.stdout.on('data', (chunk) => String(chunk).includes(marker) && resolve()));
  const harness = JSON.stringify(pathToFileURL(join(SCRIPTS, 'browser-harness.mjs')).href);
  const stuck = (then) =>
    `const { check, sayWhereOnStop, step } = await import(${harness}); sayWhereOnStop(); await check('the first check', () => {}); setInterval(() => {}, 1000); ${then}`;

  lastWords('stops a script still running at the guard and hands back what it printed, its last words included', async () => {
    const hanging = "process.on('SIGTERM', () => { console.log('stopped while waiting on the second'); process.exit(1); }); console.log('  ok    the first check'); setInterval(() => {}, 1000);";
    const run = await runUntilHung(['-e', hanging], { hung: hungOnceItPrints('the first check'), stopGraceMs: 30_000 });
    expect(run.hung).toBe(true);
    expect(run.output).toContain('  ok    the first check');
    expect(run.output).toContain('stopped while waiting on the second');
  });

  // A grace longer than these cases: a script SIGTERM did not end would time the case out.
  lastWords('says which step a stopped script was waiting on, and ends it when nothing else stops it', async () => {
    const waiting = stuck("console.log('waiting'); await step('opening the controls menu', () => new Promise(() => {}));");
    const run = await runUntilHung(['--input-type=module', '-e', waiting], { hung: hungOnceItPrints('waiting'), stopGraceMs: 600_000 });
    expect(run.hung).toBe(true);
    expect(run.output).toContain('ok    the first check');
    expect(run.output).toContain('Stopped while waiting on: opening the controls menu');
  }, 120_000);

  lastWords('says which step a script stopped outside any step had finished last', async () => {
    const waiting = stuck("console.log('waiting'); await new Promise(() => {});");
    const run = await runUntilHung(['--input-type=module', '-e', waiting], { hung: hungOnceItPrints('waiting'), stopGraceMs: 600_000 });
    expect(run.output).toContain('Stopped outside any step, after: the first check');
  }, 120_000);

  it('hands back the exit code and output of a script that ends on its own, whole characters included', async () => {
    const run = await runUntilHung(['-e', "console.error('1/2 checks passed \u2014 one left'); process.exit(3);"], { hung: () => new Promise(() => {}), stopGraceMs: 30_000 });
    expect(run).toEqual({ hung: false, code: 3, output: '1/2 checks passed \u2014 one left\n' });
  });
});
