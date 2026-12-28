// A mutant that breaks a file on import credits no test, or a tautology in that file would be credited too.
import { spawn } from 'node:child_process';
import { existsSync, promises as fs, realpathSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  parseSource,
  walk,
  findTestBlocks,
  UnreadableSourceError,
  type AstNode,
  type ParsedSource,
  type TestBlock,
} from './test-step-ast.js';
import { codeRegions } from './test-step-sfc.js';
import type { ChunkTestFile, TestStepFinding } from './test-step-check.js';
import { COVERAGE_SETUP, coverageEnv, readCoverage, testKeyOf, type FileCoverage } from './test-step-coverage.js';
import { GLOBAL_SETUP_MARK, REACH_SETUP, reachEnv, readReach } from './test-step-reach.js';
import type { MutationBudget } from '../lib/mutation-budget.js';
import { withCommandBuildDir } from '../lib/command-build-dir.js';
import { killTreeWindows } from '../lib/process-tree.js';
import { readIfExists } from '../lib/read-if-exists.js';
import { VITEST_CONFIG_NAMES } from '../lib/test-run-scope.js';
import { toolCommand } from '../lib/run-tool.js';
import { SeededRandom } from '../../utils/random.js';

interface Mutant {
  file: string;
  line: number;
  column: number;
  description: string;
  change: { offset: number; before: string; after: string };
  source: string;
}

const OPERATOR_SWAPS: Readonly<Record<string, string>> = Object.freeze({
  '===': '!==',
  '!==': '===',
  '==': '!=',
  '!=': '==',
  '<': '<=',
  '<=': '<',
  '>': '>=',
  '>=': '>',
  '+': '-',
  '-': '+',
  '*': '/',
  '/': '*',
  '%': '*',
  '&&': '||',
  '||': '&&',
});

const TYPE_CONTEXTS = new Set([
  'TSLiteralType',
  'TSTypeAnnotation',
  'TSTypeParameterInstantiation',
  'TSTypeAliasDeclaration',
  'TSInterfaceDeclaration',
]);

const FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);

type Edit = [from: number, to: number, replacement: string];

interface MutationSite {
  node: AstNode;
  ancestors: AstNode[];
  source: string;
  tokens: ParsedSource['tokens'];
}

type Change = { description: string; edit: Edit };

type Mutator = (site: MutationSite) => Change | readonly Change[] | undefined;

const nodeText = ({ node, source }: MutationSite, target: AstNode = node) => source.slice(target.range[0], target.range[1]);

const swapOperator: Mutator = ({ node, tokens }) => {
  const operator = node.operator as string;
  const swap = OPERATOR_SWAPS[operator];
  if (!swap) return undefined;
  const [left, right] = [node.left as AstNode, node.right as AstNode];
  const token = tokens.find((t) => t.value === operator && t.range[0] >= left.range[1] && t.range[1] <= right.range[0]);
  return token ? { description: `${operator} -> ${swap}`, edit: [token.range[0], token.range[1], swap] } : undefined;
};

const BOT_SEARCH_SIZES = new Set(['iterations', 'playoutDepth', 'timeout', 'parallel']);

const propertyName = (node: AstNode | undefined): unknown => {
  if (node?.type !== 'Property') return undefined;
  const key = node.key as AstNode;
  return key.type === 'Identifier' ? key.name : key.value;
};

// `levels.<difficulty>.<size>` in a bot strategy: mutate runs unit tests only, and only a sim can judge a search size (#1941).
const isBotSearchSize = (ancestors: AstNode[]): boolean => {
  const [size, , levels] = ancestors.filter((a) => a.type === 'Property').reverse();
  return propertyName(levels) === 'levels' && BOT_SEARCH_SIZES.has(propertyName(size) as string);
};

const changeLiteral: Mutator = (site) => {
  const { node, ancestors } = site;
  const parent = ancestors[ancestors.length - 1];
  if (ancestors.some((a) => TYPE_CONTEXTS.has(a.type)) || (parent?.type === 'Property' && parent.key === node) || isBotSearchSize(ancestors)) {
    return undefined;
  }
  if (typeof node.value === 'boolean') {
    return { description: `${node.value} -> ${!node.value}`, edit: [node.range[0], node.range[1], String(!node.value)] };
  }
  if (typeof node.value !== 'number') return undefined;
  // Down as well as up, so a bound is caught from either side; never below zero, where `-` before the literal would read as `--`.
  const values = node.value >= 1 ? [node.value + 1, node.value - 1] : [node.value + 1];
  return values.map((next) => ({ description: `${nodeText(site)} -> ${next}`, edit: [node.range[0], node.range[1], String(next)] }));
};

const removeNot: Mutator = ({ node }) =>
  node.operator === '!' ? { description: 'removed !', edit: [node.range[0], node.range[0] + 1, ''] } : undefined;

const negateCondition: Mutator = (site) => {
  const test = site.node.test as AstNode;
  const description = site.node.type === 'IfStatement' ? 'if condition negated' : 'condition negated';
  return { description, edit: [test.range[0], test.range[1], `!(${nodeText(site, test)})`] };
};

const replaceReturn: Mutator = ({ node }) => {
  const argument = node.argument as AstNode | null;
  if (!argument || (argument.type === 'Identifier' && argument.name === 'undefined')) return undefined;
  return { description: 'return value replaced with undefined', edit: [argument.range[0], argument.range[1], 'undefined'] };
};

// Only inside a function: a module's top-level statements run on import.
const removeStatement: Mutator = ({ node, ancestors }) => {
  if (typeof node.directive === 'string') return undefined;
  const expression = node.expression as AstNode;
  if (expression.type === 'CallExpression' && (expression.callee as AstNode).type === 'Super') return undefined;
  if (!ancestors.some((a) => FUNCTION_TYPES.has(a.type))) return undefined;
  return { description: 'statement removed', edit: [node.range[0], node.range[1], ';'] };
};

const MUTATORS: Readonly<Record<string, Mutator>> = Object.freeze({
  BinaryExpression: swapOperator,
  LogicalExpression: swapOperator,
  Literal: changeLiteral,
  UnaryExpression: removeNot,
  IfStatement: negateCondition,
  ConditionalExpression: negateCondition,
  ReturnStatement: replaceReturn,
  ExpressionStatement: removeStatement,
});

interface MutantSite {
  line: number;
  column: number;
  description: string;
  edit: Edit;
}

function mutationSites(file: string, source: string, lines: ReadonlySet<number>): MutantSite[] {
  const found: Array<Omit<MutantSite, 'column'> & { start: number; order: number }> = [];
  for (const region of codeRegions(file, source)) {
    const { ast, tokens } = parseSource(region.text, file);
    walk(ast, (node, ancestors) => {
      const line = region.firstLine + node.loc.start.line - 1;
      const mutator = MUTATORS[node.type];
      if (!mutator || !lines.has(line)) return;
      const changes = mutator({ node, ancestors, source: region.text, tokens }) ?? [];
      for (const change of Array.isArray(changes) ? changes : [changes]) {
        const [from, to, replacement] = change.edit;
        found.push({
          start: region.offset + node.range[0],
          order: found.length,
          line,
          description: change.description,
          edit: [region.offset + from, region.offset + to, replacement],
        });
      }
    });
  }
  return found
    .sort((a, b) => a.line - b.line || a.start - b.start || a.order - b.order)
    .map(({ line, start, description, edit }) => ({ line, column: start - source.lastIndexOf('\n', start - 1) - 1, description, edit }));
}

const mutantAt = (file: string, source: string, { line, column, description, edit: [from, to, replacement] }: MutantSite): Mutant => ({
  file,
  line,
  column,
  description,
  source: source.slice(0, from) + replacement + source.slice(to),
  change: { offset: from, before: source.slice(from, to), after: replacement },
});

export function generateMutants(file: string, source: string, addedLines: ReadonlySet<number>): Mutant[] {
  return mutationSites(file, source, addedLines).map((site) => mutantAt(file, source, site));
}

// A sample shows the tests can fail; trying every mutant took hours on a real game's first publish, and mutate runs at every merge.
const CHUNK_SAMPLE_SIZE = 30;
const MUTATE_SAMPLE_SIZE = 3;

// Files take turns, so every changed file is tried and a file no test loads is still found.
export function sampleMutants<T extends { file: string }>(mutants: readonly T[], seed: string, size: number): T[] {
  if (mutants.length <= size) return [...mutants];
  const random = new SeededRandom(seed);
  const byFile = new Map<string, number[]>();
  mutants.forEach((mutant, i) => byFile.set(mutant.file, [...(byFile.get(mutant.file) ?? []), i]));
  const turns = random.shuffle([...byFile.values()]).map((indexes) => random.shuffle(indexes));
  const picked = new Set<number>();
  for (let round = 0; picked.size < size; round++) {
    for (const indexes of turns) if (round < indexes.length && picked.size < size) picked.add(indexes[round]);
  }
  return mutants.filter((_, i) => picked.has(i));
}

// Seeded by what the mutants change, not where or in which commit, so a commit that moves no code tries the same ones (#1500, #1938).
const mutantSeed = (mutants: readonly Mutant[]): string =>
  mutants.map((m) => [m.file, m.description, m.change.before, m.change.after].join('\0')).join('\n');

export const sampleChunkMutants = <T extends Mutant>(mutants: readonly T[]): T[] => sampleMutants(mutants, mutantSeed(mutants), CHUNK_SAMPLE_SIZE);

// A sample can hold only mutants no test could catch, so a test it never fails gets more of the code it runs (#1938), a share of its own so many such tests do not crowd one out (#2010).
const FOLLOW_UP_MUTANTS_PER_TEST = 10;

// A whole game can give thousands of mutants, each one vitest run of the file; the check stops once every test has failed.
const PIN_MUTANT_CAP = 100;

const COVERAGE_SETUP_NAME = 'coverage-setup.mjs';

const REACH_SETUP_NAME = 'reach-setup.mjs';

const OVERLAY_NAME = 'overlay.mjs';

interface PinModule<T> {
  path: string;
  rank: number;
  mutants: T[];
}

export function orderPinSites<T>(modules: ReadonlyArray<PinModule<T>>): T[] {
  return groupsInOrder(modules, (m) => m.rank).flatMap((ranked) =>
    takeTurns(
      ranked
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
        .map((m) => spread(m.mutants)),
    ),
  );
}

function groupsInOrder<T>(items: readonly T[], key: (item: T) => number): T[][] {
  const groups = new Map<number, T[]>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group) group.push(item);
    else groups.set(key(item), [item]);
  }
  return [...groups].sort(([a], [b]) => a - b).map(([, group]) => group);
}

function takeTurns<T>(lists: ReadonlyArray<readonly T[]>): T[] {
  const rounds = Math.max(0, ...lists.map((list) => list.length));
  return Array.from({ length: rounds }, (_, round) => lists.flatMap((list) => list.slice(round, round + 1))).flat();
}

const spread = <T>(items: readonly T[]): T[] => spreadOrder(items.length).map((k) => items[k]);

export function spreadOrder(count: number): number[] {
  const order: number[] = [];
  const queue: Array<[number, number]> = [[0, count]];
  while (queue.length > 0) {
    const [from, to] = queue.shift()!;
    if (from >= to) continue;
    const middle = (from + to) >> 1;
    order.push(middle);
    queue.push([from, middle], [middle + 1, to]);
  }
  return order;
}

const REPORT_NAME = 'report.json';

// A test project may inherit nothing from the root config (#937), so every one is extended alike.
function overlayModule(workDir: string): string {
  return `// Generated by boardsmith-pipeline test-step-check or boardsmith verify; removed when the check ends.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { mergeConfig } from 'vitest/config';

const mutantPath = process.env.BOARDSMITH_MUTANT;
export const mutant = mutantPath ? JSON.parse(readFileSync(mutantPath, 'utf-8')) : null;
const normalizePath = (p) => resolve(p).replace(/^[A-Za-z]:/, (d) => d.toLowerCase());
const mutantFile = mutant ? normalizePath(mutant.file) : null;

export const overlay = () => ({
  plugins: [
    {
      name: 'boardsmith-mutant',
      enforce: 'pre',
      load(id) {
        const [path, query = ''] = id.split('?');
        const params = new URLSearchParams(query);
        // Vue fills a component's own blocks from the mutated source it already parsed; a src block it reads from disk (#2127).
        const vueBlock = params.has('vue') && !params.has('src');
        return mutant && !vueBlock && normalizePath(path) === mutantFile ? mutant.source : null;
      },
    },
  ],
  test: {
    includeTaskLocation: true,
    // Vitest would reuse a transform cached from another run, the original code or another mutant (#2124).
    fsModuleCache: false,
    setupFiles: [
      ...(process.env.BOARDSMITH_COVERAGE ? [${JSON.stringify(join(workDir, COVERAGE_SETUP_NAME))}] : []),
      ...(process.env.BOARDSMITH_REACH ? [${JSON.stringify(join(workDir, REACH_SETUP_NAME))}] : []),
    ],
  },
});

export const hookProjects = (entries, base) => {
  const hooked = (project) => mergeConfig({
    ...project,
    ...(typeof project.extends === 'string' ? { extends: resolve(base, project.extends) } : {}),
    ...(typeof project.root === 'string' ? { root: resolve(base, project.root) } : {}),
  }, overlay());
  return entries.map((entry) =>
    typeof entry === 'string' ? entry : typeof entry === 'function' ? async (env) => hooked(await entry(env)) : Promise.resolve(entry).then(hooked),
  );
};
`;
}

// The reporter refuses a project whose Vite server lacks the mutant loader, since its tests would run the original code.
function wrapperConfig(workDir: string, projectDir: string, projectConfig: string | undefined): string {
  const importBase = projectConfig
    ? `import base from ${JSON.stringify(relative(workDir, projectConfig).split(sep).join('/'))};`
    : 'const base = {};';
  return `// Generated by boardsmith-pipeline test-step-check or boardsmith verify; removed when the check ends.
import { writeFileSync } from 'node:fs';
import { relative } from 'node:path';
import { defineConfig, mergeConfig } from 'vitest/config';
import { hookProjects, mutant, overlay } from './${OVERLAY_NAME}';
${importBase}

const projectDir = ${JSON.stringify(projectDir)};
const writeReport = (report) => writeFileSync(${JSON.stringify(join(workDir, REPORT_NAME))}, JSON.stringify(report));
const TIME_OUT = ${VITEST_TIME_OUT};
// Vitest runs a project's files with that project's own maxWorkers (#955).
const budgetProblems = (ctx, configs) => {
  const budget = Number(process.env.BOARDSMITH_WORKERS);
  if (!budget) return undefined;
  const settings = configs.flatMap((config) => [
    ...(config.maxWorkers > budget ? ['maxWorkers'] : []),
    ...(config.typecheck?.enabled ? ['typecheck.enabled'] : []),
    ...(config.browser?.enabled ? ['browser.enabled'] : []),
  ]);
  const pools = new Set(ctx.projects.map((project) => project.config.pool));
  if (pools.size > 1) settings.push(\`a different pool per project (\${[...pools].join(', ')})\`);
  const custom = [...pools].filter((pool) => !['forks', 'threads', 'vmForks', 'vmThreads'].includes(pool));
  if (custom.length > 0) settings.push(\`the custom pool \${custom.join(', ')}\`);
  if (settings.length === 0) return undefined;
  return \`boardsmith.json "mutation" gives each Vitest run a budget of \${budget} test workers, but the project's Vitest config (or the environment variable VITEST_MAX_WORKERS) sets \${[...new Set(settings)].join(', ')}, \` +
    'which Vitest uses to run workers outside that budget. Remove those settings from the Vitest config and environment, or remove "mutation" from boardsmith.json to run mutants one at a time.';
};
const reported = (test) => {
  const titles = [];
  for (let parent = test.parent; parent.type === 'suite'; parent = parent.parent) titles.unshift(parent.name);
  const result = test.result();
  return {
    fullName: (test.name ? [...titles, test.name] : titles).join(' '),
    line: test.location?.line,
    status: result.state === 'passed' || result.state === 'failed' ? result.state : 'skipped',
    // What the mutation check needs of each error: its name, its first line, and whether vitest printed
    // an expected/actual diff for it, which it does only for an error that carried both values.
    errors: (result.errors ?? []).map((error) => ({ name: error.name, message: error.message?.split('\\n')[0], diff: error.diff !== undefined })),
  };
};
const reporter = {
  // By project and file: vitest replaces a queued module's object once it collects the file.
  modules: new Map(),
  keep(module) {
    this.modules.set(module.project.name + '\\0' + module.moduleId, module);
  },
  onInit(ctx) {
    const configs = [ctx.config, ...ctx.projects.map((project) => project.config)];
    if (process.env.BOARDSMITH_REACH && configs.some((config) => config.globalSetup?.length > 0)) {
      writeFileSync(process.env.BOARDSMITH_REACH + '/${GLOBAL_SETUP_MARK}', '');
    }
    const overBudget = budgetProblems(ctx, configs);
    if (overBudget) {
      this.refused = true;
      writeReport({ refused: overBudget });
      throw new Error(overBudget);
    }
    const unhooked = ctx.projects.filter((project) => !project.vite.config.plugins.some((p) => p.name === 'boardsmith-mutant'));
    if (unhooked.length === 0) return;
    const refused = unhooked.map((project) => {
      const { configFile, root } = project.vite.config;
      const where = './' + relative(projectDir, configFile || root).split('\\\\').join('/');
      return \`Vitest project "\${project.name}" (\${where.slice(2)}) does not load the mutation check's mutant, so its tests would run against the original code. \` +
        \`Name it in test.projects as an inline project, { \${configFile ? 'extends' : 'root'}: '\${where}' }, and run the check again.\`;
    }).join('\\n');
    this.refused = true;
    writeReport({ refused });
    throw new Error(refused);
  },
  onTestRunStart(specifications) {
    const projectsOf = new Map();
    for (const { moduleId, project } of specifications) projectsOf.set(moduleId, new Set([...(projectsOf.get(moduleId) ?? []), project.name]));
    const refused = [...projectsOf].filter(([, names]) => names.size > 1).map(([moduleId, names]) => {
      const quoted = [...names].map((name) => \`"\${name}"\`);
      return \`Vitest projects \${quoted.slice(0, -1).join(', ')} and \${quoted.at(-1)} both run \${relative(projectDir, moduleId).split('\\\\').join('/')}, \` +
        'and the mutation check tells tests apart by file and name only, so it would mix up their results. ' +
        "Run each test file in one project only (by the projects' include and exclude, or one entry in browser.instances), and run the check again.";
    }).join('\\n');
    if (!refused) return;
    this.refused = true;
    writeReport({ refused });
    throw new Error(refused);
  },
  onTestModuleQueued(module) {
    this.keep(module);
  },
  onTestModuleCollected(module) {
    this.keep(module);
  },
  // A test's result is final once retries, repeats and expected-failure inversion finish.
  // A time-out alone does not stop the run, since a later failure may still show the mutant caught.
  onTestCaseResult(test) {
    if (!mutant || !process.send || this.stopped) return;
    const { state, errors = [] } = test.result();
    if (state !== 'failed' || (errors.length > 0 && errors.every((error) => TIME_OUT.test(String(error.message))))) return;
    this.keep(test.module);
    this.onTestRunEnd([...this.modules.values()]);
    this.stopped = true;
    process.send({ type: 'boardsmith-mutant-failed' });
  },
  onTestRunEnd(modules = [], errors = []) {
    // Once stopped, the report is written and the run is being killed; a second write could leave it half-written.
    if (this.refused || this.stopped) return;
    const report = modules.map((module) => ({
      path: module.moduleId,
      failed: module.state() === 'failed',
      errors: module.errors().map((error) => String(error.message).split('\\n')[0]),
      tests: [...module.children.allTests()].map(reported),
    }));
    writeReport({ files: report, errors: errors.filter((error) => error?.message).map((error) => [error.name, String(error.message).split('\\n')[0]].filter(Boolean).join(': ')) });
  },
};

export default defineConfig(async (env) => {
  const config = mergeConfig(typeof base === 'function' ? await base(env) : base, overlay());
  // Inline projects are read relative to the root.
  if (Array.isArray(config.test.projects)) config.test.projects = hookProjects(config.test.projects, projectDir);
  config.test.reporters = [reporter];
  return config;
});
`;
}

interface ReportedError {
  name: string | undefined;
  message: string | undefined;
  diff: boolean;
}

// Only the test's own check counts: an error game code throws shows only that it ran. Game code must never throw an AssertionError.
export const isAssertionFailure = ({ name, diff }: Pick<ReportedError, 'name' | 'diff'>): boolean => name === 'AssertionError' || diff;

// A busy machine gives these to a run whose tests would otherwise pass, so a failure on one shows nothing caught.
const VITEST_TIME_OUT = /^(?:\w*Error: )?(?:(?:Test|Hook) timed out in \d+ms|\[(?:vitest-[\w-]+|birpc)\]:? [Tt]imeout (?:on )?calling ")/;

interface ReportedFile {
  path: string;
  failed: boolean;
  errors: string[];
  tests: Array<{ fullName: string; line?: number; status: Outcome['status']; errors: ReportedError[] }>;
}

interface Outcome {
  path: string;
  fullName: string;
  line: number | undefined;
  status: 'passed' | 'failed' | 'skipped';
  failedOnAssertion: boolean;
  reason?: string;
}

type RunResult =
  | {
      kind: 'ran';
      outcomes: Outcome[];
      filesRun: Set<string>;
      failedFiles: FailedFile[];
      unhandled: string[];
      onlyTimeOuts: boolean;
      exitCode: number | null;
      ms: number;
    }
  | { kind: 'timed-out' };

interface FailedFile {
  path: string;
  reason: string | undefined;
}

type RunScope = ReadonlyArray<Pick<ChunkTestFile, 'absPath'>> | { related: string[] };

interface Runner {
  workDir: string;
  stop(): Promise<void>;
  // A null timeoutMs sets no kill timer, as boardsmith test has none, so the run always reaches its end (#1512).
  run(scope: RunScope, mutant: null, timeoutMs: null, options?: RunOptions): Promise<RunResult & { kind: 'ran' }>;
  run(scope: RunScope, mutant: MutantSource | null, timeoutMs: number, options?: RunOptions): Promise<RunResult>;
}

type MutantSource = { absPath: string; source: string };
type RunOptions = { bail?: boolean; coverage?: string; reach?: string; workers?: number };

// Not runVitestRecorded: a mutant can loop forever, so this needs a timeout and a kill of the whole process group.
function runVitest(
  bin: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number | null; stopOnFailure: boolean },
): { finished: Promise<{ exitCode: number | null } | false>; stop: () => Promise<void> } {
  const isWin = process.platform === 'win32';
  const child = spawn(bin, args, {
    cwd: options.cwd, env: options.env, detached: !isWin,
    stdio: options.stopOnFailure ? ['ignore', 'ignore', 'ignore', 'ipc'] : 'ignore',
  });
  let killed = false;
  let groupKilled = false;
  let winKill: Promise<void> | undefined;
  const kill = () => {
    if (killed) return;
    killed = true;
    if (isWin) {
      if (child.exitCode !== null || child.signalCode !== null) return;
      if (child.pid !== undefined) {
        winKill = killTreeWindows(child.pid).then(() => {
          if (child.exitCode === null && child.signalCode === null) child.kill();
        });
      } else {
        child.kill();
      }
      return;
    }
    try {
      process.kill(-child.pid!, 'SIGKILL');
      groupKilled = true;
    } catch {
      child.kill('SIGKILL');
    }
  };
  const closed = new Promise<void>((done) => {
    child.once('close', () => done());
    child.once('error', () => done());
  });
  const reaped = closed.then(async () => {
    if (winKill) {
      await winKill;
      return;
    }
    if (!groupKilled) return;
    // The leader's close can precede the OS reaping its orphaned workers.
    for (;;) {
      try {
        process.kill(-child.pid!, 0);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ESRCH') return;
        if (code !== 'EPERM') {
          throw new Error(`Could not confirm that Vitest process group ${child.pid} stopped: ${String(error)}. Check the system process status before running mutation verification again.`);
        }
      }
      await delay(10);
    }
  });
  const finished = new Promise<{ exitCode: number | null } | false>((resolve, reject) => {
    let timedOut = false;
    const timer = options.timeoutMs === null ? undefined : setTimeout(() => {
      timedOut = true;
      kill();
    }, options.timeoutMs);
    child.on('message', (message) => {
      if (!options.stopOnFailure || (message as { type?: unknown })?.type !== 'boardsmith-mutant-failed') return;
      clearTimeout(timer);
      kill();
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`Could not run vitest in ${options.cwd}: ${err.message}`));
    });
    child.on('close', (exitCode) => {
      clearTimeout(timer);
      resolve(timedOut ? false : { exitCode });
    });
  });
  return {
    finished: finished.then(async (result) => { await reaped; return result; }),
    stop: async () => { kill(); await reaped; },
  };
}

async function reportOnFile(reportPath: string): Promise<{ files: ReportedFile[]; errors: string[] } | { refused: string }> {
  const text = await readIfExists(reportPath, (p) => fs.readFile(p, 'utf-8'));
  try {
    if (text !== undefined) return JSON.parse(text);
  } catch {
    // A report cut short reads the same as none: the run did not finish writing it.
  }
  throw new Error(
    'vitest exited without writing its report, so the test run could not be read.\n' +
      'Run `boardsmith test` in the project to see why the suite does not start, fix that, and run this check again.',
  );
}

function failedOnlyOnTimeOuts(report: { files: ReportedFile[]; errors: string[] }): boolean {
  // Every file, since a run stopped early reports a file still running with a failed test but not yet failed itself.
  const errors = [...report.errors, ...report.files.flatMap((file) => {
    const failedTests = file.tests.filter((t) => t.status === 'failed');
    const testErrors = failedTests.flatMap((t) => (t.errors.length > 0 ? t.errors.map((e) => e.message) : [undefined]));
    return [...file.errors, ...testErrors, ...(file.failed && file.errors.length + failedTests.length === 0 ? [undefined] : [])];
  })];
  return errors.length > 0 && errors.every((error) => error !== undefined && VITEST_TIME_OUT.test(error));
}

function outcomeOf(path: string, test: ReportedFile['tests'][number], strip: (text: string) => string): Outcome {
  return {
    path,
    fullName: test.fullName,
    line: test.line,
    status: test.status,
    failedOnAssertion: test.status === 'failed' && test.errors.some(isAssertionFailure),
    reason: test.errors[0]?.message === undefined ? undefined : strip(test.errors[0].message).replace(/\.$/, ''),
  };
}

async function readReport(
  reportPath: string,
  projectDir: string,
  pathOf: (realPath: string) => string | undefined,
): Promise<Omit<RunResult & { kind: 'ran' }, 'kind' | 'exitCode' | 'ms'>> {
  const report = await reportOnFile(reportPath);
  if ('refused' in report) throw new Error(report.refused);
  const posixProjectDir = projectDir.split(sep).join('/') + '/';
  const stripProjectDir = (text: string) => text.replaceAll(projectDir + sep, '').replaceAll(posixProjectDir, '');
  const outcomes: Outcome[] = [];
  const filesRun = new Set<string>();
  const failedFiles: FailedFile[] = [];
  for (const file of report.files) {
    const path = pathOf(realpathSync(file.path));
    if (path === undefined) continue;
    filesRun.add(path);
    if (file.failed && !file.tests.some((t) => t.status === 'failed')) {
      const reason = file.errors[0];
      failedFiles.push({ path, reason: reason === undefined ? undefined : stripProjectDir(reason).replace(/\.$/, '') });
    }
    outcomes.push(...file.tests.map((test) => outcomeOf(path, test, stripProjectDir)));
  }
  return {
    outcomes,
    filesRun,
    failedFiles,
    unhandled: report.errors.map(stripProjectDir),
    onlyTimeOuts: failedOnlyOnTimeOuts(report),
  };
}

export async function writeRunConfig(projectDir: string, workDir: string): Promise<string> {
  const configPath = join(workDir, 'vitest.config.mts');
  const projectConfig = VITEST_CONFIG_NAMES.map((n) => join(projectDir, n)).find((p) => existsSync(p));
  await fs.writeFile(configPath, wrapperConfig(workDir, projectDir, projectConfig));
  await fs.writeFile(join(workDir, OVERLAY_NAME), overlayModule(workDir));
  return configPath;
}

export interface VitestInstall {
  command: string;
  prefixArgs: string[];
}

type VitestManifest = { version?: unknown };

async function readVitestManifest(vitestDir: string): Promise<VitestManifest | undefined> {
  try {
    return JSON.parse(await fs.readFile(join(vitestDir, 'package.json'), 'utf-8')) as VitestManifest;
  } catch {
    // A missing or unparsable manifest gets the same answer as a bad version: reinstall.
    return undefined;
  }
}

function requireVitest5(version: unknown): void {
  const major = typeof version === 'string' ? /^(\d+)\./.exec(version)?.[1] : undefined;
  if (major === undefined) {
    throw new Error(
      'Could not read the installed Vitest version from node_modules/vitest/package.json, so the mutation check cannot tell how Vitest will read the project\'s config.\n'
      + "Reinstall the project's dependencies with: npm install",
    );
  }
  if (Number(major) < 5) {
    throw new Error(
      `The mutation check needs Vitest 5 or later, and this project has Vitest ${String(version)} installed.\n`
      + 'Upgrade it with: npm install -D vitest@5',
    );
  }
}

// Runs node_modules/vitest's JS entry with this node, as toolCommand does, since IPC needs a node child (#2074).
export async function resolveVitest(projectDir: string): Promise<VitestInstall> {
  const { command, commandArgs } = toolCommand('vitest', [], projectDir);
  requireVitest5((await readVitestManifest(join(projectDir, 'node_modules', 'vitest')))?.version);
  return { command, prefixArgs: commandArgs };
}

function limitWorkers(workers: number | undefined, env: NodeJS.ProcessEnv): string[] {
  if (!workers) return [];
  env.BOARDSMITH_WORKERS = String(workers);
  return [`--maxWorkers=${workers}`];
}

function realPaths(scope: RunScope): string[] | undefined {
  return 'related' in scope ? undefined : scope.map((f) => realpathSync(f.absPath));
}

function pathInRun(projectDir: string, byRealPath: ReadonlyMap<string, string>, scopePaths: string[] | undefined): (realPath: string) => string | undefined {
  const inScope = scopePaths && new Set(scopePaths);
  return (realPath) => byRealPath.get(realPath) ?? (inScope?.has(realPath) === false ? undefined : relative(projectDir, realPath).split(sep).join('/'));
}

async function createRunner(projectDir: string, testFiles: ChunkTestFile[], workDir: string): Promise<Runner> {
  // Resolved once, before any file is written: a project with no vitest of its own is refused here.
  const vitest = await resolveVitest(projectDir);
  const mutantPath = join(workDir, 'mutant.json');
  const reportPath = join(workDir, REPORT_NAME);
  const configPath = await writeRunConfig(projectDir, workDir);
  await fs.writeFile(join(workDir, COVERAGE_SETUP_NAME), COVERAGE_SETUP);
  await fs.writeFile(join(workDir, REACH_SETUP_NAME), REACH_SETUP);
  // A killed vitest never removes its per-run temp folder, so each run's temp goes here and is emptied after it (#2095).
  const tmpDir = join(workDir, 'tmp');
  await fs.mkdir(tmpDir);

  const byRealPath = new Map(testFiles.map((f) => [realpathSync(f.absPath), f.path]));
  let active: ReturnType<typeof runVitest> | undefined;
  let stopped = false;

  function run(scope: RunScope, mutant: null, timeoutMs: null, options?: RunOptions): Promise<RunResult & { kind: 'ran' }>;
  function run(scope: RunScope, mutant: MutantSource | null, timeoutMs: number, options?: RunOptions): Promise<RunResult>;
  async function run(scope: RunScope, mutant: MutantSource | null, timeoutMs: number | null, options: RunOptions = {}): Promise<RunResult> {
    const checkStopped = () => {
      if (stopped) throw new Error('Mutation verification was interrupted. Run it again to finish the check.');
    };
    checkStopped();
    await fs.rm(reportPath, { force: true });
    const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: tmpDir, TMP: tmpDir, TEMP: tmpDir };
    delete env.BOARDSMITH_MUTANT;
    delete env.BOARDSMITH_COVERAGE;
    delete env.BOARDSMITH_REACH;
    delete env.BOARDSMITH_WORKERS;
    const workerFlags = limitWorkers(options.workers, env);
    if (options.coverage) Object.assign(env, coverageEnv(options.coverage, projectDir));
    if (options.reach) Object.assign(env, reachEnv(options.reach, projectDir));
    if (mutant) {
      await fs.writeFile(mutantPath, JSON.stringify({ file: realpathSync(mutant.absPath), source: mutant.source }));
      env.BOARDSMITH_MUTANT = mutantPath;
    }
    const scopePaths = realPaths(scope);
    const args = [
      ...('related' in scope ? ['related', '--run', '--passWithNoTests', ...scope.related] : ['run']),
      '--root', projectDir,
      '--config', configPath,
      ...workerFlags,
      ...(scopePaths ?? []).map((path) => relative(projectDir, path).split(sep).join('/')),
    ];
    const started = Date.now();
    checkStopped();
    active = runVitest(vitest.command, [...vitest.prefixArgs, ...args], {
      cwd: projectDir, env, timeoutMs, stopOnFailure: mutant !== null && options.bail === true,
    });
    const finished = await active.finished;
    active = undefined;
    await fs.rm(tmpDir, { recursive: true, force: true });
    await fs.mkdir(tmpDir);
    checkStopped();
    if (!finished) return { kind: 'timed-out' };

    const read = await readReport(reportPath, projectDir, pathInRun(projectDir, byRealPath, scopePaths));
    return { kind: 'ran', ...read, exitCode: finished.exitCode, ms: Date.now() - started };
  }

  return {
    workDir,
    async stop() {
      stopped = true;
      await active?.stop();
    },
    run,
  };
}

export interface MutationSummary {
  files: number;
  mutants: number;
  killed: number;
  survived: number;
  timedOut: number;
}

interface MutationCheckInput {
  projectDir: string;
  testFiles: ChunkTestFile[];
  added: ReadonlyMap<string, ReadonlySet<number>>;
  claims: number[];
  log: (line: string) => void;
}

const testKey = (o: { path: string; fullName: string }) => `${o.path} > ${o.fullName}`;

// The tests a table runs share one place in the file, so the nth outcome there is the nth block there, in vitest's order.
function blocksAt(blocks: TestBlock[], line: number | undefined): TestBlock[] {
  const first = line === undefined ? undefined : blocks.find((b) => b.line <= line && line <= b.endLine);
  return first === undefined ? [] : blocks.filter((b) => b.line === first.line && b.endLine === first.endLine);
}

function baselineFindings(testFiles: ChunkTestFile[], baseline: RunResult & { kind: 'ran' }): TestStepFinding[] {
  const notRun = testFiles
    .filter((f) => !baseline.filesRun.has(f.path))
    .map((f) => ({
      kind: 'test-not-run' as const,
      subject: f.path,
      detail: `vitest did not run ${f.path}. Check that the project's vitest config includes it, then run this check again.`,
    }));
  const red = baseline.outcomes
    .filter((o) => o.status === 'failed')
    .map((o) => ({
      kind: 'suite-not-green' as const,
      subject: testKey(o),
      detail: `This test fails before anything is mutated${o.reason ? `: ${o.reason}` : ''}. Make the chunk's tests pass first; mutation only means something on a green suite.`,
    }));
  const failedFiles = baseline.failedFiles.map(({ path, reason }) => ({
    kind: 'suite-not-green' as const,
    subject: path,
    detail:
      `${path} failed as a whole, so none of its tests passed${reason ? `: ${reason}` : ''}. ` +
      'Something outside a test failed: a beforeAll or afterAll hook, an import, or a file with no test in it. ' +
      'Run `boardsmith test` to see the full error, fix it, and run this check again.',
  }));
  const unexplained = notRun.length + red.length + failedFiles.length === 0 ? redParts(baseline) : [];
  const errored = unexplained.map((reason) => ({
    kind: 'suite-not-green' as const,
    subject: 'vitest',
    detail: `${reason}. Fix it so the unmutated run passes cleanly, then run this check again; mutation only means something on a green suite.`,
  }));
  return [...notRun, ...red, ...failedFiles, ...errored];
}

type LocatedMutant = Mutant & { absPath: string };

const isPin = (file: ChunkTestFile) => file.pin === true;

const allLines = (source: string) => new Set(source.split('\n').map((_, i) => i + 1));

export async function collectMutants(projectDir: string, added: ReadonlyMap<string, ReadonlySet<number>>): Promise<LocatedMutant[]> {
  const mutants: LocatedMutant[] = [];
  for (const [file, lines] of added) {
    const absPath = join(projectDir, file);
    mutants.push(...generateMutants(file, await fs.readFile(absPath, 'utf-8'), lines).map((m) => ({ ...m, absPath })));
  }
  return mutants;
}

async function chunkMutants(
  projectDir: string,
  input: MutationCheckInput,
  unpinned: ReadonlySet<string>,
  files: Set<string>,
): Promise<{ all: LocatedMutant[]; sampled: Set<LocatedMutant> }> {
  if (unpinned.size === 0) return { all: [], sampled: new Set() };
  const all = await collectMutants(projectDir, input.added);
  const sampled = sampleChunkMutants(all);
  for (const mutant of sampled) files.add(mutant.file);
  return { all, sampled: new Set(sampled) };
}

type Judgement = { kind: 'judged'; survived: LocatedMutant[]; tried: number; breaks: number; recorded: boolean } | { kind: 'not-judged' } | { kind: 'runs-none' };

interface CodeRun<T = LocatedMutant> {
  mutant: T;
  rank: number;
}

function coveredTest(coverage: FileCoverage, o: Outcome): number {
  const index = coverage.tests.indexOf(testKeyOf(o.fullName, o.line));
  if (index < 0) {
    throw new Error(
      `The run that records which game code ${o.path} runs has no record of its test "${o.fullName}", so the ` +
        'mutation check cannot tell what that test runs. This is a BoardSmith bug: file an issue with the test file attached.',
    );
  }
  return index;
}

// Undefined for a test whose file has no record of what it runs; a lower rank is code fewer tests run, and code the test reaches only through load ranks Infinity (#1942).
async function codeRunByTests(
  dirs: { reach: string; coverage: string },
  projectDir: string,
  testFiles: ChunkTestFile[],
  tests: Outcome[],
  all: LocatedMutant[],
): Promise<Map<string, CodeRun[] | undefined>> {
  const { unrecorded } = await readReach(dirs.reach, projectDir, new Set(tests.map((o) => o.path)));
  const coverage = new Map<string, FileCoverage>();
  for (const file of testFiles.filter((f) => tests.some((o) => o.path === f.path) && !unrecorded.includes(f.path))) {
    coverage.set(file.path, await readCoverage(dirs.coverage, projectDir, file.absPath, file.path));
  }
  return new Map(tests.map((o): [string, CodeRun[] | undefined] => {
    const fileCoverage = coverage.get(o.path);
    if (!fileCoverage) return [testKey(o), undefined];
    const index = coveredTest(fileCoverage, o);
    return [testKey(o), all.flatMap((mutant) => {
      const { loaded, tests: by } = fileCoverage.runs(mutant.file, mutant.line, mutant.column);
      if (!loaded && !by.includes(index)) return [];
      return [{ mutant, rank: by.includes(index) ? by.length : Infinity }];
    })];
  }));
}

export async function tryInTurn<T>(
  queues: ReadonlyMap<string, readonly T[]>,
  budget: { total: number } | { perQueue: number },
  killed: ReadonlySet<string>,
  attempt: (item: T, tried: number) => Promise<void>,
): Promise<Set<T>> {
  const total = 'total' in budget ? budget.total : Infinity;
  const perQueue = 'perQueue' in budget ? budget.perQueue : Infinity;
  const tried = new Set<T>();
  for (let ranThisRound = true; ranThisRound; ) {
    ranThisRound = false;
    for (const [key, queue] of queues) {
      if (tried.size >= total) return tried;
      if (killed.has(key)) continue;
      const next = queue.slice(0, perQueue).find((item) => !tried.has(item));
      if (!next) continue;
      tried.add(next);
      ranThisRound = true;
      await attempt(next, tried.size);
    }
  }
  return tried;
}

// The cap cuts this order short, so no line or rank may use it up before the code the test asserts is reached (#2202).
export function orderFollowUps<T extends { file: string; line: number }>(code: ReadonlyArray<CodeRun<T>>, sampled: ReadonlySet<T>): T[] {
  return groupsInOrder(code, (r) => (r.rank === Infinity ? 1 : 0)).flatMap((tier) => {
    const triedOnLine = new Map<string, number>();
    const nextOnLine = ({ file, line }: T) => {
      const nth = triedOnLine.get(`${file}:${line}`) ?? 0;
      triedOnLine.set(`${file}:${line}`, nth + 1);
      return nth;
    };
    tier.filter((r) => sampled.has(r.mutant)).forEach((r) => nextOnLine(r.mutant));
    const leastSharedFirst = groupsInOrder(tier.filter((r) => !sampled.has(r.mutant)), (r) => r.rank).flat();
    const rounds = groupsInOrder(leastSharedFirst.map((r) => ({ ...r, nth: nextOnLine(r.mutant) })), (r) => r.nth);
    return rounds.flatMap((round) => {
      const ranks = groupsInOrder(round, (r) => r.rank).map((runs) => spread(runs.map((r) => r.mutant)));
      return [...new Set(takeTurns([ranks.flat(), takeTurns([...ranks].reverse())]))];
    });
  });
}

async function killFollowUps(
  run: ApartRunner,
  input: MutationCheckInput,
  survivors: Outcome[],
  runs: ReadonlyMap<string, CodeRun[] | undefined>,
  sampled: ReadonlySet<LocatedMutant>,
  killed: Set<string>,
  timedOut: Set<LocatedMutant>,
  summary: MutationSummary,
): Promise<Set<LocatedMutant>> {
  const queues = new Map(survivors.flatMap((o) => {
    const code = runs.get(testKey(o));
    if (!code?.some((r) => sampled.has(r.mutant))) return [];
    return [[testKey(o), orderFollowUps(code, sampled)] as const];
  }));
  const limit = new Set([...queues.values()].flatMap((queue) => queue.slice(0, FOLLOW_UP_MUTANTS_PER_TEST))).size;
  const pathOf = new Map(survivors.map((o) => [testKey(o), o.path]));
  return tryInTurn(queues, { perQueue: FOLLOW_UP_MUTANTS_PER_TEST }, killed, async (mutant, tried) => {
    const paths = new Set([...queues].filter(([key, queue]) => !killed.has(key) && queue.includes(mutant)).map(([key]) => pathOf.get(key)));
    input.log(`follow-up mutant ${tried} of at most ${limit}: ${mutant.file}:${mutant.line} ${mutant.description}`);
    const failed = await runCounted(run, input.testFiles.filter((f) => paths.has(f.path)), mutant, summary, (o) => o.status === 'failed');
    if (failed === 'timed-out') timedOut.add(mutant);
    else failed.forEach((o) => killed.add(testKey(o)));
  });
}

// A mutant that timed out, or a follow-up for a test no sampled mutant reached, shows nothing about that test (#2202).
function judgeTests(
  tests: Outcome[],
  runs: ReadonlyMap<string, CodeRun[] | undefined>,
  { all, sampled }: { all: readonly LocatedMutant[]; sampled: ReadonlySet<LocatedMutant> },
  followedUp: ReadonlySet<LocatedMutant>,
  timedOut: ReadonlySet<LocatedMutant>,
): Map<string, Judgement> {
  return new Map(tests.map((o): [string, Judgement] => {
    const code = runs.get(testKey(o));
    if (code?.length === 0) return [testKey(o), { kind: 'runs-none' }];
    const breaks = code?.map((r) => r.mutant) ?? all;
    if (!breaks.some((m) => sampled.has(m))) return [testKey(o), { kind: 'not-judged' }];
    const tried = breaks.filter((m) => sampled.has(m) || (code && followedUp.has(m)));
    const survived = tried.filter((m) => !timedOut.has(m));
    return [testKey(o), survived.length > 0 ? { kind: 'judged', survived, tried: tried.length, breaks: breaks.length, recorded: code !== undefined } : { kind: 'not-judged' }];
  }));
}

const isGameModule = (path: string) =>
  path.startsWith('src/') && /\.(ts|mts|cts|js|mjs|vue)$/.test(path) && !/\.(test|spec|d)\.[a-z]+$/.test(path);

interface PinSite {
  path: string;
  text: string;
  site: MutantSite;
  loaded: boolean;
  tests: number[];
}

interface PinPlan {
  perTest: Map<string, { runnable: number; tried: number }>;
  unreadable: Array<{ path: string; reason: string }>;
}

// Mocks need no rule: coverage holds only what ran, so an automocked module's functions never appear here.
async function pinSites(
  projectDir: string,
  coverage: FileCoverage,
  added: ReadonlyMap<string, ReadonlySet<number>>,
): Promise<{ sites: PinSite[]; unreadable: PinPlan['unreadable'] }> {
  const unreadable: PinPlan['unreadable'] = [];
  const modules: Array<PinModule<PinSite>> = [];
  for (const path of coverage.modules.filter(isGameModule)) {
    const text = await fs.readFile(join(projectDir, path), 'utf-8');
    let sites: MutantSite[];
    try {
      sites = mutationSites(path, text, allLines(text));
    } catch (error) {
      if (!(error instanceof UnreadableSourceError)) throw error;
      unreadable.push({ path, reason: error.reason });
      continue;
    }
    const byRank = rankPinSites(path, text, sites, coverage, added.get(path) ?? new Set<number>());
    for (const [rank, mutants] of byRank) modules.push({ path, rank, mutants });
  }
  return { sites: orderPinSites(modules), unreadable };
}

function rankPinSites(
  path: string,
  text: string,
  sites: MutantSite[],
  coverage: FileCoverage,
  changed: ReadonlySet<number>,
): Map<number, PinSite[]> {
  const byRank = new Map<number, PinSite[]>();
  for (const site of sites) {
    const runs = coverage.runs(path, site.line, site.column);
    if (!runs.ran) continue;
    const rank = changed.has(site.line) ? 0 : runs.loaded ? coverage.tests.length + 1 : runs.tests.length;
    const ranked = byRank.get(rank) ?? [];
    ranked.push({ path, text, site, loaded: runs.loaded, tests: runs.tests });
    byRank.set(rank, ranked);
  }
  return byRank;
}

function pinQueues(
  pin: ChunkTestFile,
  tracked: Outcome[],
  coverage: FileCoverage,
  sites: PinSite[],
): Map<string, PinSite[]> {
  return new Map(
    tracked
      .filter((o) => o.path === pin.path)
      .map((o) => {
        const index = coveredTest(coverage, o);
        return [testKey(o), sites.filter((s) => s.loaded || s.tests.includes(index))] as const;
      }),
  );
}

async function runCounted(
  run: ApartRunner,
  scope: ChunkTestFile[],
  mutant: { absPath: string; source: string },
  summary: MutationSummary,
  credit: (outcome: Outcome) => boolean,
): Promise<Outcome[] | 'timed-out'> {
  const red = await redApart(run, scope.map((f) => f.absPath));
  if (red.length > 0) {
    throw apartError(
      `The chunk test files ${scope.map((f) => f.path).join(', ')} fail when run without the chunk's other test files, though together they pass`,
      red,
      '`npx --no-install boardsmith-pipeline test-step-check <slug>`',
    );
  }
  const result = await run.runner.run(scope, mutant, run.timeoutMs);
  summary.mutants++;
  if (result.kind === 'timed-out') {
    summary.timedOut++;
    return 'timed-out';
  }
  const credited = result.outcomes.filter(credit);
  summary[credited.length > 0 ? 'killed' : 'survived']++;
  return credited;
}

// A test failed only by the game throwing is not credited, since every pin runs setup.
async function killPinTests(
  run: ApartRunner,
  input: MutationCheckInput,
  pin: ChunkTestFile,
  tracked: Outcome[],
  coverage: FileCoverage,
  summary: MutationSummary,
  files: Set<string>,
): Promise<{ killed: Set<string>; plan: PinPlan }> {
  const { sites, unreadable } = await pinSites(realpathSync(input.projectDir), coverage, input.added);
  const queues = pinQueues(pin, tracked, coverage, sites);
  const plan: PinPlan = {
    perTest: new Map([...queues].map(([key, queue]) => [key, { runnable: queue.length, tried: 0 }])),
    unreadable,
  };
  const killed = new Set<string>();
  const limit = Math.min(PIN_MUTANT_CAP, sites.length);
  const tried = await tryInTurn(queues, { total: limit }, killed, async (next, count) => {
    const mutant = { ...mutantAt(next.path, next.text, next.site), absPath: join(realpathSync(input.projectDir), next.path) };
    files.add(next.path);
    input.log(`mutant ${count}/${limit}: ${mutant.file}:${mutant.line} ${mutant.description}`);
    const credited = await runCounted(run, [pin], mutant, summary, (o) => o.failedOnAssertion);
    if (credited !== 'timed-out') credited.forEach((o) => killed.add(testKey(o)));
  });
  for (const [key, queue] of queues) plan.perTest.get(key)!.tried = queue.filter((s) => tried.has(s)).length;
  return { killed, plan };
}

async function killTests(
  run: ApartRunner,
  input: MutationCheckInput,
  tracked: Outcome[],
  sampled: ReadonlySet<LocatedMutant>,
  timedOut: Set<LocatedMutant>,
  summary: MutationSummary,
): Promise<Set<string>> {
  const killed = new Set<string>();
  for (const [i, mutant] of [...sampled].entries()) {
    const remaining = tracked.filter((o) => !killed.has(testKey(o)));
    if (remaining.length === 0) break;
    const files = input.testFiles.filter((f) => remaining.some((o) => o.path === f.path));
    input.log(`mutant ${i + 1}/${sampled.size}: ${mutant.file}:${mutant.line} ${mutant.description}`);
    const failed = await runCounted(run, files, mutant, summary, (o) => o.status === 'failed');
    if (failed === 'timed-out') timedOut.add(mutant);
    else failed.forEach((o) => killed.add(testKey(o)));
  }
  return killed;
}

function survivorFindings(
  input: MutationCheckInput,
  tracked: Outcome[],
  killed: ReadonlySet<string>,
  mutantCount: number,
  plans: ReadonlyMap<string, PinPlan>,
  judgements: ReadonlyMap<string, Judgement>,
): TestStepFinding[] {
  const notJudged = (o: Outcome) => judgements.get(testKey(o))?.kind === 'not-judged';
  const blocksByPath = new Map(input.testFiles.map((f) => [f.path, findTestBlocks(f.source, f.path)]));
  const claimTests = new Map<number, Outcome[]>();
  const seen = new Map<TestBlock, number>();
  for (const o of tracked) {
    const at = blocksAt(blocksByPath.get(o.path) ?? [], o.line);
    if (at.length === 0) continue;
    const ordinal = seen.get(at[0]) ?? 0;
    seen.set(at[0], ordinal + 1);
    for (const c of at[ordinal % at.length].claims) {
      claimTests.set(c, [...(claimTests.get(c) ?? []), o]);
    }
  }
  const claimFindings = input.claims
    .filter((claim) => !claimTests.get(claim)?.some((o) => killed.has(testKey(o))))
    .filter((claim) => !claimTests.get(claim)?.every(notJudged))
    .map((claim) => ({
      kind: 'claim-survives-mutation' as const,
      subject: `claim ${claim}`,
      detail: !claimTests.has(claim)
        ? `No test citing claim ${claim} ran and passed, so nothing shows the claim is tested. ` +
          'Check for a skipped test or a stray .only, and that a test names the claim.'
        : mutantCount === 0
          ? `This chunk added no implementation line that could be changed, so nothing shows the tests for claim ${claim} can fail. A claim needs code that implements it.`
          : `None of the ${claimTests.get(claim)!.length} test(s) citing claim ${claim} failed under any of ${mutantCount} small breaks ` +
            "of this chunk's code. They do not pin the claim: assert on the outcome the claim describes, reached through the game.",
    }));
  const pins = new Map(input.testFiles.filter(isPin).map((f) => [f.path, f]));
  const testFindings = tracked.flatMap((o) => {
    const judgement = judgements.get(testKey(o));
    if (killed.has(testKey(o)) || judgement?.kind === 'not-judged') return [];
    return [{
      kind: 'test-survives-mutation' as const,
      subject: testKey(o),
      detail: pins.has(o.path) ? pinSurvivorDetail(pins.get(o.path)!, plans.get(o.path)!, testKey(o)) : chunkSurvivorDetail(judgement!),
    }];
  });
  return [...claimFindings, ...testFindings];
}

function pinSurvivorDetail(file: ChunkTestFile, plan: PinPlan, key: string): string {
  const fix = 'assert the outcome the pinned behaviour produces, reached by running the game, not a value the test set up itself, a mock or a constant.';
  const skipped = plan.unreadable.map(({ path, reason }) => `${path} (${reason})`);
  const left = skipped.length > 0 ? ` Not mutated: ${skipped.join(', ')}.` : '';
  const { runnable, tried } = plan.perTest.get(key)!;
  if (runnable === 0) {
    return (
      `${file.path} pins earlier behaviour (its row is none (regression)), but this test runs no game code under src/ ` +
      `that a mutant can change, so nothing shows it can fail.${left} Import the game module whose behaviour it ` +
      `pins, run it, and ${fix}`
    );
  }
  const sample =
    tried === runnable
      ? `all ${tried} places in the game code it runs that a mutant can change`
      : `${tried} of the ${runnable} places in the game code it runs that a mutant can change (the other ` +
        `${runnable - tried} were not tried: the check runs at most ${PIN_MUTANT_CAP} mutants per file, shared ` +
        "between the tests still passing, each test's most specific code first)";
  return `With each of ${sample} broken in turn, this test never failed on an assertion of its own: it passed, or ` +
    'failed only because the broken code threw, which shows the code ran, not that the test checks what it does. ' +
    `(An expect, assert, toThrow or snapshot failure counts; an error thrown from the game or its setup does not.)${left} ` +
    `It pins earlier behaviour: ${fix}`;
}

const LISTED_MUTANTS = 10;

function listMutants(mutants: LocatedMutant[]): string {
  const listed = mutants.slice(0, LISTED_MUTANTS).map((m) => `${m.file}:${m.line} ${m.description}`).join('; ');
  return mutants.length > LISTED_MUTANTS ? `${listed}; and ${mutants.length - LISTED_MUTANTS} more` : listed;
}

function untriedDetail({ tried, breaks, recorded }: Extract<Judgement, { kind: 'judged' }>): string {
  if (tried === breaks) return '';
  const why = recorded ? `it tries at most ${FOLLOW_UP_MUTANTS_PER_TEST} more per test after its sample` : 'it could not record which of it this test runs';
  return `The check tried ${tried} of the ${breaks} breaks in that code, since ${why}. `;
}

function chunkSurvivorDetail(judgement: Exclude<Judgement, { kind: 'not-judged' }>): string {
  const what =
    judgement.kind === 'runs-none'
      ? "This test runs none of the code this chunk changed that a mutant can change, so no break of the chunk's code can fail it. "
      : `This test passed under ${judgement.survived.length === 1 ? 'the one small break' : `all ${judgement.survived.length} small breaks`} the check tried in this chunk's code${judgement.recorded ? ' that it runs' : ''}: ${listMutants(judgement.survived)}. ` +
        untriedDetail(judgement) +
        'A break that changes no outcome any input can show (a constant moved without carrying any case across a boundary, say) ' +
        'cannot fail any test, so check each one: where a break changes what the game does, assert that outcome, reached through the game. ';
  return what +
    'If the test asserts something the chunk does not control (a value it set up itself, a mock, a constant), rewrite it ' +
    'to assert what the game does, or delete it if another test already pins that. A test that scans source ' +
    'as text (the a11y floor\'s colour-literal or asset scan) is a guard: move it to tests/guards/ and take it ' +
    'out of the Spec Manifest (build/spec.md "Tests That Can Fail").';
}

export async function runMutationCheck(
  input: MutationCheckInput,
): Promise<{ findings: TestStepFinding[]; summary: MutationSummary }> {
  const projectDir = realpathSync(input.projectDir);
  const summary: MutationSummary = { files: 0, mutants: 0, killed: 0, survived: 0, timedOut: 0 };
  let runner: Runner | undefined;
  return withCommandBuildDir(projectDir, 'test-step-check', async (workDir) => {
    runner = await createRunner(projectDir, input.testFiles, workDir);
    const reachDir = join(workDir, 'reach');
    const coverageDir = join(workDir, 'coverage');
    await fs.mkdir(reachDir);
    await fs.mkdir(coverageDir);
    const baseline = await runner.run(input.testFiles, null, null, { reach: reachDir, coverage: coverageDir });
    const notGreen = baselineFindings(input.testFiles, baseline);
    if (notGreen.length > 0) return { findings: notGreen, summary };

    const tracked = baseline.outcomes.filter((o) => o.status === 'passed');
    const run: ApartRunner = {
      runner,
      projectDir: input.projectDir,
      timeoutMs: Math.max(30_000, baseline.ms * 10),
      suiteSize: input.testFiles.length,
      apart: new Map(),
    };
    const files = new Set<string>();
    const unpinned = new Set(input.testFiles.filter((f) => !isPin(f)).map((f) => f.path));
    const chunk = await chunkMutants(projectDir, input, unpinned, files);
    const tests = tracked.filter((o) => unpinned.has(o.path));
    const timedOut = new Set<LocatedMutant>();
    const killed = await killTests(run, input, tests, chunk.sampled, timedOut, summary);
    const survivors = tests.filter((o) => !killed.has(testKey(o)));
    const runs = await codeRunByTests({ reach: reachDir, coverage: coverageDir }, projectDir, input.testFiles, survivors, chunk.all);
    const followedUp = await killFollowUps(run, input, survivors, runs, chunk.sampled, killed, timedOut, summary);
    followedUp.forEach((mutant) => files.add(mutant.file));
    const judgements = judgeTests(survivors.filter((o) => !killed.has(testKey(o))), runs, chunk, followedUp, timedOut);
    const notJudged = [...judgements].filter(([, judgement]) => judgement.kind === 'not-judged').map(([key]) => key);
    if (notJudged.length > 0) input.log(`Not judged, as no sampled mutant was in code they run, or each one that was timed out: ${notJudged.join(', ')}`);
    const plans = new Map<string, PinPlan>();
    for (const pin of input.testFiles.filter(isPin)) {
      const coverage = await readCoverage(coverageDir, projectDir, pin.absPath, pin.path);
      const result = await killPinTests(run, input, pin, tracked, coverage, summary, files);
      result.killed.forEach((key) => killed.add(key));
      plans.set(pin.path, result.plan);
    }
    summary.files = files.size;
    return { findings: survivorFindings(input, tracked, killed, chunk.sampled.size, plans, judgements), summary };
  }, () => runner?.stop());
}

interface SurvivingMutant {
  file: string;
  line: number;
  description: string;
}

interface EquivalentMutant extends SurvivingMutant {
  column: number;
  name: string;
  markLine: number;
  reason: string;
}

const EQUIVALENT_MARK = /^\s*boardsmith-mutate-equivalent:(.*)$/;
const MARK_FORM = '`// boardsmith-mutate-equivalent: <mutant> -- <why no test can tell it from the code>`';

// Throws on a mark that names no mutant or could name several, so a mark cannot outlive its code or hide more than it says.
function equivalentMarks(file: string, source: string): Array<Omit<EquivalentMutant, 'file'>> {
  const marks = codeRegions(file, source).flatMap((region) =>
    parseSource(region.text, file).comments.flatMap((comment) => {
      const text = comment.type === 'Line' ? EQUIVALENT_MARK.exec(comment.value)?.[1] : undefined;
      return text === undefined ? [] : [{ markLine: region.firstLine + comment.loc.start.line - 1, text }];
    }),
  );
  const markLines = new Set(marks.map((m) => m.markLine));
  const lineBelow = (markLine: number) => {
    let line = markLine + 1;
    while (markLines.has(line)) line++;
    return line;
  };
  const sites = mutationSites(file, source, new Set(marks.map((m) => lineBelow(m.markLine))));
  return marks.map(({ markLine, text }) => {
    const line = lineBelow(markLine);
    const split = text.indexOf(' -- ');
    const name = (split === -1 ? text : text.slice(0, split)).trim();
    const reason = split === -1 ? '' : text.slice(split + 4).trim();
    if (!reason) throw new Error(`${file}:${markLine} marks a mutant equivalent without a reason. Write it as ${MARK_FORM}, or remove it.`);
    const [, description, nth] = /^(.*?)(?: #(\d+))?$/.exec(name)!;
    const onLine = sites.filter((site) => site.line === line);
    const same = onLine.filter((site) => site.description === description);
    const site = nth === undefined ? (same.length === 1 ? same[0] : undefined) : same[Number(nth) - 1];
    if (!site) {
      const has = same.length > 1
        ? `${same.length} such mutants; name one as ${same.map((_, i) => `\`${description} #${i + 1}\``).join(', ')}, counting left to right`
        : `no such mutant (${onLine.length > 0 ? `its mutants are ${onLine.map((d) => `\`${d.description}\``).join(', ')}` : 'it has none'})`;
      throw new Error(
        `${file}:${markLine} marks \`${name}\` equivalent, but line ${line} has ${has}. ` +
          `A mark names one mutant of the code line below it as \`boardsmith mutate\` prints it, in the form ${MARK_FORM}: fix the mark or remove it.`,
      );
    }
    return { line, column: site.column, description, name, markLine, reason };
  });
}

interface DiffMutationInput {
  projectDir: string;
  added: ReadonlyMap<string, ReadonlySet<number>>;
  log: (line: string) => void;
  budget?: MutationBudget;
  // Every mutant instead of the merge-time sample, for code whose every line must be tested, such as a scaffold.
  every?: true;
}

interface DiffMutationResult {
  summary: MutationSummary & { unreached: number };
  survivors: SurvivingMutant[];
  unreached: SurvivingMutant[];
  timedOut: SurvivingMutant[];
  equivalent: EquivalentMutant[];
  notGreen?: string[];
}

function suiteNoticed(result: RunResult & { kind: 'ran' }): boolean {
  return result.exitCode !== 0 || result.unhandled.length > 0 || result.failedFiles.length > 0 || result.outcomes.some((o) => o.status === 'failed');
}

function redParts(result: RunResult & { kind: 'ran' }): string[] {
  const named = (name: string, reason: string | undefined) => (reason ? `${name}: ${reason}` : name);
  const red = [...result.outcomes.filter((o) => o.status === 'failed').map((o) => named(testKey(o), o.reason)), ...result.failedFiles.map((f) => named(f.path, f.reason))];
  if (red.length === 0 && (result.exitCode !== 0 || result.unhandled.length > 0)) {
    red.push(result.unhandled.length > 0
      ? `vitest exited with code ${result.exitCode} with no failing test, on an unhandled error: ${result.unhandled.join('; ')}`
      : `vitest exited with code ${result.exitCode} with no failing test: look for "Unhandled Errors" in \`boardsmith test\``);
  }
  return red;
}

type DiffOutcome = 'killed' | 'survived' | 'timed-out' | 'unreached';

const COUNTED: Readonly<Record<DiffOutcome, 'killed' | 'survived' | 'timedOut' | 'unreached'>> = Object.freeze({
  killed: 'killed',
  survived: 'survived',
  'timed-out': 'timedOut',
  unreached: 'unreached',
});

interface ApartRunner {
  runner: Runner;
  projectDir: string;
  timeoutMs: number;
  suiteSize: number;
  apart: Map<string, Promise<string[]>>;
}

interface GreenRunner {
  runner: Runner;
  scope: RunScope;
  timeoutMs: number;
  workers?: number;
  testsLoading(file: string): string[];
}

// Only these test files: the whole suite was most of the time a few mutants took, and a mutant proves nothing on a red run.
async function greenRunner(runner: Runner, projectDir: string, mutants: LocatedMutant[], trials: number, log: (line: string) => void, budget?: MutationBudget): Promise<GreenRunner | { notGreen: string[] }> {
  const reachDir = join(runner.workDir, 'reach');
  await fs.mkdir(reachDir);
  const scope = { related: [...new Set(mutants.map((m) => m.file))] };
  const baseline = await runner.run(scope, null, null, { reach: reachDir, workers: budget?.workers });
  if (suiteNoticed(baseline)) return { notGreen: redParts(baseline) };
  const { testsLoading, unrecorded } = await readReach(reachDir, projectDir, baseline.filesRun);
  if (unrecorded.length > 0) {
    log(`${unrecorded.length} of ${baseline.filesRun.size} test files count as loading every file, since what they load could not be told apart: ${unrecorded.join(', ')}`);
  }
  const workers = budget && Math.floor(budget.workers / trials);
  return { runner, scope, timeoutMs: Math.max(30_000, baseline.ms * 10 * trials), workers, testsLoading };
}

async function runMutant(run: GreenRunner, mutant: LocatedMutant): Promise<DiffOutcome> {
  if (run.testsLoading(mutant.file).length === 0) return 'unreached';
  const result = await run.runner.run(run.scope, mutant, run.timeoutMs, { bail: true, workers: run.workers });
  if (result.kind === 'timed-out' || result.onlyTimeOuts) return 'timed-out';
  return suiteNoticed(result) ? 'killed' : 'survived';
}

// A subset's failure under a mutant is trusted only when those files pass unmutated on their own (#1329, #1340).
function redApart(run: ApartRunner, tests: string[]): Promise<string[]> {
  if (tests.length === run.suiteSize) return Promise.resolve([]);
  const key = [...tests].sort().join('\0');
  const known = run.apart.get(key);
  if (known) return known;
  const red = run.runner.run(tests.map((absPath) => ({ absPath })), null, run.timeoutMs, { bail: true }).then((result) => {
    if (result.kind === 'timed-out') {
      const names = tests.map((path) => relative(run.projectDir, path).split(sep).join('/')).join(', ');
      throw new Error(`The unmutated run of ${names} did not finish within ${Math.round(run.timeoutMs / 1000)} seconds, though the whole suite did. Run \`boardsmith test\` on those files to see why.`);
    }
    return suiteNoticed(result) ? redParts(result) : [];
  });
  run.apart.set(key, red);
  return red;
}

function apartError(what: string, red: string[], rerun: string): Error {
  return new Error(
    `${what}: ${red.join('; ')}. ` +
      'A test there depends on what another test file leaves behind (shared state under isolate: false, or the order files run in), ' +
      'so the mutation check cannot tell a failure the mutant caused from one it did not. ' +
      `Make each of those test files set up what it needs itself, then run ${rerun} again.`,
  );
}

// Unreached includes a file a test reaches only by a runtime path, which vitest related cannot follow (#1499).
export async function runDiffMutationCheck(
  input: DiffMutationInput,
): Promise<DiffMutationResult> {
  const projectDir = realpathSync(input.projectDir);
  const summary = { files: 0, mutants: 0, killed: 0, survived: 0, timedOut: 0, unreached: 0 };
  const all: LocatedMutant[] = [];
  const equivalent: EquivalentMutant[] = [];
  for (const [file, lines] of input.added) {
    const absPath = join(projectDir, file);
    const source = await fs.readFile(absPath, 'utf-8');
    const marks = equivalentMarks(file, source);
    for (const mutant of generateMutants(file, source, lines)) {
      const mark = marks.find((m) => m.line === mutant.line && m.column === mutant.column && m.description === mutant.description);
      if (mark) equivalent.push({ file, ...mark });
      else all.push({ ...mutant, absPath });
    }
  }
  const mutants = input.every ? all : sampleMutants(all, mutantSeed(all), MUTATE_SAMPLE_SIZE);
  summary.files = new Set(mutants.map((m) => m.file)).size;
  if (mutants.length === 0) return { summary, survivors: [], unreached: [], timedOut: [], equivalent };

  const runners: Runner[] = [];
  return withCommandBuildDir(projectDir, 'mutate', async (workDir) => {
    runners.push(await createRunner(projectDir, [], workDir));
    const trials = Math.min(input.budget?.trials ?? mutants.length, mutants.length);
    for (let trial = 2; trial <= trials; trial++) {
      const trialDir = join(workDir, `trial-${trial}`);
      await fs.mkdir(trialDir);
      runners.push(await createRunner(projectDir, [], trialDir));
    }
    const started = await greenRunner(runners[0], projectDir, mutants, trials, input.log, input.budget);
    if ('notGreen' in started) return { summary, survivors: [], unreached: [], timedOut: [], equivalent, notGreen: started.notGreen };
    const share = started.workers === undefined ? '' : `, each with ${started.workers} test worker${started.workers === 1 ? '' : 's'}, of a budget of ${input.budget!.workers}`;
    input.log(`Running ${trials} mutant${trials === 1 ? '' : 's'} at a time${share}.`);
    return { ...tallyMutants(mutants, await outcomesOf(input, mutants, runners.map((runner) => ({ ...started, runner }))), summary), equivalent };
  }, () => stopAll(runners));
}

function tallyMutants(mutants: LocatedMutant[], outcomes: DiffOutcome[], summary: DiffMutationResult['summary']): Omit<DiffMutationResult, 'equivalent'> {
  const result: Omit<DiffMutationResult, 'equivalent'> = { summary, survivors: [], unreached: [], timedOut: [] };
  for (const [i, mutant] of mutants.entries()) {
    summary.mutants++;
    summary[COUNTED[outcomes[i]]]++;
    const where = { file: mutant.file, line: mutant.line, description: mutant.description };
    if (outcomes[i] === 'survived') result.survivors.push(where);
    if (outcomes[i] === 'unreached') result.unreached.push(where);
    if (outcomes[i] === 'timed-out') result.timedOut.push(where);
  }
  return result;
}

async function stopAll(runners: Runner[]): Promise<void> {
  await Promise.all(runners.map((runner) => runner.stop()));
}

// The first failure stops every run and is thrown; a failure to stop is only logged, so it never hides the first.
async function outcomesOf(input: DiffMutationInput, mutants: LocatedMutant[], runs: GreenRunner[]): Promise<DiffOutcome[]> {
  const outcomes: DiffOutcome[] = [];
  let next = 0;
  let failure: { error: unknown } | undefined;
  const work = async (run: GreenRunner) => {
    while (!failure && next < mutants.length) {
      const i = next++;
      const mutant = mutants[i];
      input.log(`mutant ${i + 1}/${mutants.length}: ${mutant.file}:${mutant.line} ${mutant.description}`);
      outcomes[i] = await runMutant(run, mutant);
    }
  };
  await Promise.all(runs.map((run) => work(run).catch(async (error: unknown) => {
    if (failure) return;
    failure = { error };
    await stopAll(runs.map((r) => r.runner)).catch((stopError: unknown) => input.log((stopError as Error).message));
  })));
  if (failure) throw failure.error;
  return outcomes;
}
