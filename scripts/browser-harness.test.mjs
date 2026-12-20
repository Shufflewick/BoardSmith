import { describe, it, expect, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, matchesGlob, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { browserScripts, knownFailure, recordWorldFrames, runBrowserRegression, runUntilHung } from './browser-harness.mjs';
import { BROWSER_SUITE_CONFIG } from '../src/cli/commands/test.ts';
// Imported so `vitest run --changed` runs this file, which lists the suite through it, when it changes (#1375).
import browserConfig from '../vitest.browser.config.ts';
import policy from '../.agent-policy.json';

// Links the files this check reads, so `vitest run --changed` runs it when only one changes; nothing loads (#1504).
import.meta.glob(['/src/testing/installed-modules.test-helper.ts', '/src/cli/spawn-cli.test-helper.ts']);

// Links the files this test reads by path, so `--changed` runs it when one alone changes; nothing loads (#1418).
import.meta.glob(['../src/cli/commands/dev-world.ts', '../src/cli/commands/fixture-table.test-helper.ts', '../src/cli/commands/fixture-world.test-helper.ts']);
// Links the browser suite's test file, which `vitest list` collects, so `--changed` runs this file (#1409).
import.meta.glob('./browser-regressions.browser-test.mjs');
// Links the commands the import walk starts from, so `--changed` runs this file when one changes (#1425).
import.meta.glob(['../src/cli/commands/init.ts', '../src/cli/commands/dev.ts']);
// Links the scripts and setup files the walk reads, for the same reason; nothing loads (#1425).
import.meta.glob(['./*-browser.mjs', './untracked-guard/*.mjs', '!./untracked-guard/*.test.mjs']);

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const REPO = join(SCRIPTS, '..');

const read = (name) => readFileSync(join(SCRIPTS, name), 'utf8');

const vitest = join(dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');
const listed = spawnSync(process.execPath, [vitest, 'list', '--config', BROWSER_SUITE_CONFIG], {
  cwd: REPO,
  encoding: 'utf8',
});
const browserSuiteCases = `${listed.stdout}${listed.stderr}`;

describe('#231: the fixture world has one owner', () => {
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
    expect(source, `${name} must not start its own world host`).not.toContain('startWorldHost');
    expect(source, `${name} must not write its own fixture`).not.toContain('writeWorldFixture');
    for (const lifetime of ['withFixtureWorld', 'withFixtureTable', 'withFixtureRealtime']) {
      expect(source, `${name} must not take the fixture lifetime apart`).not.toContain(lifetime);
    }
  });
});

describe('every browser regression launches the one Chromium build the harness picks', () => {
  it.each(browserScripts())('%s launches through the harness, not chromium.launch()', (name) => {
    const source = read(name);
    expect(source, `${name} must launch with the harness's launch(), directly or through onDesktopTable()`).toMatch(/await launch\((\{ classicScrollbars: true \})?\)|onDesktopTable\(launch,/);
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

describe('#231: the fixture world stops the host before it removes the project', () => {
  const harness = readFileSync(join(SCRIPTS, 'browser-harness.mjs'), 'utf8');
  const lifetime = readFileSync(
    join(REPO, 'src', 'cli', 'commands', 'fixture-world.test-helper.ts'),
    'utf8',
  );

  it('exports no piece of the lifetime on its own', () => {
    expect(lifetime).not.toMatch(/export (async )?function (writeWorldFixture|startWorldHost)\b/);
    expect(lifetime).toMatch(/export async function withFixtureWorld\b/);
    expect(harness).not.toMatch(/export (async )?function withFixtureWorld\b/);
    expect(harness).toMatch(/export async function runBrowserRegression\b/);
  });

  const table = readFileSync(join(REPO, 'src', 'cli', 'commands', 'fixture-table.test-helper.ts'), 'utf8');

  it('withFixtureProject, behind withFixtureTable and withFixtureRealtime, awaits the stop inside the guard that removes the project', () => {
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

  it('withFixtureWorld holds the project before the host, so its holdings close the host first', () => {
    const body = lifetime.slice(lifetime.indexOf('async function withFixtureWorld'));
    const remove = body.indexOf('rmSync(fixture');
    const host = body.indexOf('startWorldHost(fixture');
    expect(remove, 'withFixtureWorld must hold the fixture removal').toBeGreaterThan(-1);
    expect(host, 'withFixtureWorld must start the host').toBeGreaterThan(-1);
    expect(remove, 'the project must be held BEFORE the host, or it is removed under it (#231)').toBeLessThan(host);
    expect(body).toContain('await holdings.run()');
  });
});

describe('#358: a browser regression finds the packages where Node does', () => {
  // Starts a browser script in a node of its own, which under full-suite load on Windows passes Vitest's default. A hang guard, not a budget.
  it('gets past the install check in any checkout, a worktree included', { timeout: 30_000 }, () => {
    const run = spawnSync(process.execPath, [join(SCRIPTS, 'world-offers-latch-browser.mjs')], {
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

const inLibrary = (path) => /^src\/(?!cli\/|testing\/)/.test(path);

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
    // The table fixture runs these as child processes, which no import shows.
    'src/cli/commands/init.ts', 'src/cli/commands/dev.ts',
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
  it('runs the browser suite at merge when UI, dev host, world or a file the browser suite is built from changes', () => {
    expect(policy.merge?.extraMergeSteps, 'merge.extraMergeSteps in .agent-policy.json').toBeDefined();
    const step = policy.merge.extraMergeSteps.find((s) => s.name === 'browser');
    expect(step).toMatchObject({ run: 'node bin/boardsmith.js test --browser' });
    const runsFor = (path) => new RegExp(step.whenChanged).test(path);
    for (const path of ['src/ui/components/GameShell.vue', 'src/cli/dev-host/bridge.ts', 'src/world/engine.ts', 'scripts/ordered-list-browser.mjs']) {
      expect(runsFor(path), path).toBe(true);
    }
    const missing = browserSuiteFiles().filter((path) => !runsFor(path));
    expect(missing, `The browser suite runs these files, so add each to the browser step's whenChanged in .agent-policy.json:\n${missing.join('\n')}\n`).toEqual([]);
    for (const path of ['src/bot/mcts-bot.ts', 'src/cli/commands/verify.ts', 'docs/browser-testing.md', 'vitest.config.ts', 'scripts/browser-harness.test.mjs']) {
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

describe('#231: the world dev host hands back an awaitable stop', () => {
  const source = readFileSync(join(REPO, 'src', 'cli', 'commands', 'dev-world.ts'), 'utf8');
  const at = (needle) => {
    const index = source.indexOf(needle);
    expect(index, `dev-world.ts no longer contains ${JSON.stringify(needle)}`).toBeGreaterThan(-1);
    return index;
  };

  it('returns the stop rather than only registering a signal handler', () => {
    expect(source).toContain('interface WorldDevServer');
    expect(source).toMatch(/return \{ hostUrl, stop: \(\) => options\.holdings\.run\(\) \}/);
  });

  it('closes the pages and Vite, then the world, and only then lets the process go', () => {
    expect(at('(opened) => [closesWorld(opened)]')).toBeLessThan(at('(opened) => [...pages, ...opened.resources]'));
    expect(source).not.toMatch(/process\.exit\(/);
  });
});

describe('#922: one recorder for the world socket\'s frames', () => {
  function pageWithSocket(page, url) {
    const ws = Object.assign(new EventEmitter(), { url: () => url });
    page.emit('websocket', ws);
    return ws;
  }

  it('parses the frames each way and keeps one that is not a JSON object as text, rather than crashing', () => {
    const page = new EventEmitter();
    const frames = recordWorldFrames(page);
    const world = pageWithSocket(page, 'ws://127.0.0.1:5173/__boardsmith/world');
    const vite = pageWithSocket(page, 'ws://127.0.0.1:5173/?token=vite-hmr');
    world.emit('framesent', { payload: '{"type":"pick","requestId":1}' });
    world.emit('framesent', { payload: 'ping' });
    world.emit('framereceived', { payload: 'null' });
    world.emit('framereceived', { payload: '{"type":"world_pick_result","requestId":1}' });
    vite.emit('framesent', { payload: '{"type":"vite"}' });
    expect(frames.sent).toEqual([{ type: 'pick', requestId: 1 }, { unparsed: 'ping' }]);
    expect(frames.received).toEqual([{ unparsed: 'null' }, { type: 'world_pick_result', requestId: 1 }]);
  });

  it.each(browserScripts())('%s records socket frames through the browser harness', (name) => {
    expect(read(name), `${name} listens for socket frames itself; use a browser harness recorder`).not.toMatch(
      /framesent|framereceived/,
    );
  });
});

describe('#1318: a table fixture is `true` or `{ files }`', () => {
  it.each([[{}], [{ file: {} }], [{ files: null }]])('refuses table: %j before it serves anything', async (table) => {
    await expect(runBrowserRegression({ script: 'x-browser.mjs', table }, () => 0)).rejects.toThrow(
      'x-browser.mjs: `table` is `true` or `{ files: { <path in the project>: <text> } }`',
    );
  });
});

describe('#1604: a script names the browsers it runs in', () => {
  it.each([[[]], [['firefox']], [['chromium', 'safari']]])('refuses engines: %j before it serves anything', async (engines) => {
    await expect(runBrowserRegression({ script: 'x-browser.mjs', engines, table: true }, () => 0)).rejects.toThrow(
      "x-browser.mjs: `engines` lists 'chromium' and/or 'webkit'",
    );
  });
});

describe('#1604: a known failure passes only while it fails for its reason', () => {
  async function outcome(body) {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await knownFailure('a defect', { issue: '#1', because: 'the drag never started' }, body);
      return log.mock.calls.map((call) => call.join(' ')).join('\n');
    } finally {
      log.mockRestore();
    }
  }

  it('passes while the body fails with the reason', async () => {
    const printed = await outcome(() => {
      throw new Error('the drag never started: no drop target');
    });
    expect(printed).toContain('ok    a defect (fails until #1)');
    expect(printed).toContain('as expected: the drag never started: no drop target');
  });

  it('fails once the body passes, saying to make it a plain check', async () => {
    expect(await outcome(() => {})).toContain('it passes now, so #1 has fixed it: make it a plain check().');
  });

  it('fails when the body fails for another reason', async () => {
    const printed = await outcome(() => {
      throw new Error('locator.tap: Timeout');
    });
    expect(printed).toContain('FAIL  a defect (fails until #1)');
    expect(printed).toContain('it failed, but not because the drag never started: locator.tap: Timeout');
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
