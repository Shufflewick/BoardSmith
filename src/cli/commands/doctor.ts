import { constants as fsConstants, promises as fs } from 'node:fs';
import { projectGitSucceeds } from '../lib/git-output.js';
import { readIfExists } from '../lib/read-if-exists.js';
import { ingestHookAdvice, ingestHookState, installIngestHook } from '../lib/ingest-hook.js';
import { join, relative, resolve } from 'node:path';
import { styleText } from 'node:util';
import {
  CHUNKS_DIR,
  DESIGN_DIR,
  DESIGN_LEDGERS,
  INSTALLED_BOARDSMITH_DIR,
  PACKAGE_NAME,
  RULEBOOK_DIR,
  SCRATCH_DIR,
} from '../lib/project-paths.js';
import {
  GAME_VITE_CONFIG,
  GAME_VITE_CONFIG_FILE,
  buildsWithGameConfig,
  existingConfigs,
  settingNotShipped,
  testRunScopeProblem,
} from '../lib/test-run-scope.js';
import { projectDirOption } from '../lib/user-path.js';

export type DoctorFindingKind =
  | 'design-artifact-in-root'
  | 'scratch-in-root'
  | 'scratch-dir-not-ignored'
  | 'test-config-missing'
  | 'test-run-collects-worktrees'
  | 'test-config-needs-edit'
  | 'ingest-hook-not-current'
  | 'ingest-hook-not-executable'
  | 'pipeline-not-linked'
  | 'move-conflict';

export interface DoctorFinding {
  kind: DoctorFindingKind;
  from: string;
  to: string;
  fixed: boolean;
  detail?: string;
}

export interface DoctorResult {
  projectDir: string;
  findings: DoctorFinding[];
  counts: { moved: number; pending: number; conflicts: number };
  notes: string[];
  healthy: boolean;
}

// Deliberately narrow, a leading underscore only: a broader heuristic would one day move someone's real file.
const SCRATCH_FILE_RE = /^_.*\.(mjs|cjs|js|ts)$/;

const NEEDS_A_PERSON: ReadonlySet<DoctorFindingKind> = new Set(['move-conflict', 'test-config-needs-edit', 'pipeline-not-linked']);

const DESIGN_ENTRIES: readonly string[] = [...DESIGN_LEDGERS, RULEBOOK_DIR, CHUNKS_DIR];

const GITIGNORE_EQUIVALENTS: ReadonlySet<string> = new Set(['.boardsmith/', '.boardsmith', '/.boardsmith/', '/.boardsmith']);

async function gitignoreCovers(projectDir: string): Promise<boolean> {
  const text = await readIfExists(join(projectDir, '.gitignore'), (p) => fs.readFile(p, 'utf-8'));
  return text !== undefined && text.split('\n').some((line) => GITIGNORE_EQUIVALENTS.has(line.trim()));
}

export async function appendGitignoreEntry(projectDir: string): Promise<void> {
  const path = join(projectDir, '.gitignore');
  const existing = (await readIfExists(path, (p) => fs.readFile(p, 'utf-8'))) ?? '';
  const prefix = existing === '' || existing.endsWith('\n') ? existing : `${existing}\n`;
  await fs.writeFile(
    path,
    `${prefix}\n# Dev-host build output and agent scratch — never committed.\n${GITIGNORE_ENTRY}\n`,
  );
}

// lstat, so a dangling link counts as present: a move never lands on one, and a stranded one is moved like any file.
async function exists(path: string): Promise<boolean> {
  try {
    await fs.lstat(path);
    return true;
  } catch {
    return false;
  }
}

const GITIGNORE_ENTRY = '.boardsmith/';

// git mv keeps git log --follow history for design docs; any git failure falls back to a rename so a migration is never blocked.
async function move(projectDir: string, from: string, to: string): Promise<void> {
  const absFrom = join(projectDir, from);
  const absTo = join(projectDir, to);
  await fs.mkdir(resolve(absTo, '..'), { recursive: true });

  const tracked = await gitTracks(projectDir, from);
  if (tracked && (await gitMv(projectDir, from, to))) return;

  await fs.rename(absFrom, absTo);
}

// .gitignore does not untrack an already-tracked file, so moved scratch is untracked with git rm --cached, leaving its bytes on disk.
async function untrack(projectDir: string, path: string): Promise<void> {
  if (!(await gitTracks(projectDir, path))) return;
  await projectGitSucceeds(projectDir, ['rm', '--cached', '--quiet', '--', path]);
}

function gitTracks(projectDir: string, path: string): Promise<boolean> {
  return projectGitSucceeds(projectDir, ['ls-files', '--error-unmatch', '--', path]);
}

function gitMv(projectDir: string, from: string, to: string): Promise<boolean> {
  return projectGitSucceeds(projectDir, ['mv', '--', from, to]);
}

async function strandedDesignFindings(projectDir: string): Promise<DoctorFinding[]> {
  const findings: DoctorFinding[] = [];
  for (const entry of DESIGN_ENTRIES) {
    const from = entry;
    const to = join(DESIGN_DIR, entry);
    if (!(await exists(join(projectDir, from)))) continue;

    if (await exists(join(projectDir, to))) {
      findings.push({
        kind: 'move-conflict',
        from,
        to,
        fixed: false,
        detail:
          `both ${from} and ${to} exist — doctor will not choose between them. ` +
          `Merge them by hand, delete the stale one, then re-run.`,
      });
      continue;
    }
    findings.push({ kind: 'design-artifact-in-root', from, to, fixed: false });
  }
  return findings;
}

async function strandedScratchFindings(projectDir: string): Promise<DoctorFinding[]> {
  let rootEntries: Array<{ name: string; isFile(): boolean }> = [];
  try {
    rootEntries = await fs.readdir(projectDir, { withFileTypes: true });
  } catch {
    rootEntries = [];
  }
  const findings: DoctorFinding[] = [];
  for (const entry of rootEntries.filter((e) => e.isFile() && SCRATCH_FILE_RE.test(e.name))) {
    const to = join(SCRATCH_DIR, entry.name);
    if (await exists(join(projectDir, to))) {
      findings.push({
        kind: 'move-conflict',
        from: entry.name,
        to,
        fixed: false,
        detail: `${to} already exists — rename or delete it, then re-run.`,
      });
      continue;
    }
    findings.push({ kind: 'scratch-in-root', from: entry.name, to, fixed: false });
  }
  return findings;
}

async function gitignoreFindings(projectDir: string): Promise<DoctorFinding[]> {
  if (await gitignoreCovers(projectDir)) return [];
  return [
    {
      kind: 'scratch-dir-not-ignored',
      from: '.gitignore',
      to: '.gitignore',
      fixed: false,
      detail: `.gitignore does not list ${GITIGNORE_ENTRY} — scratch written there would be committed.`,
    },
  ];
}

async function testScopeFindings(projectDir: string): Promise<DoctorFinding[]> {
  const problem = await testRunScopeProblem(projectDir);
  if (problem === undefined) return [];
  const { built, outdated } = await sortConfigs(projectDir);
  const to = built ?? GAME_VITE_CONFIG_FILE;
  if (outdated.length === 0) return [{ kind: 'test-config-missing', from: to, to, fixed: false, detail: problem }];
  const own = await ownSettingFinding(projectDir, outdated, built, problem);
  if (own !== undefined) return [own];
  const detail = built === undefined
    ? problem
    : `vitest reads ${outdated[0]} in place of ${built}, which is already built with defineGameViteConfig. ` +
      `Delete ${outdated.join(' and ')} (--fix does), then run this again.`;
  return [{ kind: 'test-run-collects-worktrees', from: outdated[0], to, fixed: false, detail }];
}

async function ownSettingFinding(
  projectDir: string,
  outdated: string[],
  built: string | undefined,
  problem: string,
): Promise<DoctorFinding | undefined> {
  for (const config of outdated) {
    const setting = settingNotShipped(await fs.readFile(join(projectDir, config), 'utf-8'));
    if (setting === undefined) continue;
    const found = `${config} sets more than defineGameViteConfig() does (${setting}), so --fix leaves it to you`;
    const detail = built === undefined
      ? `${found}. ${problem}`
      : `${found}: vitest reads it in place of ${built}, which is already built with defineGameViteConfig. ` +
        `If the game needs it, pass it to defineGameViteConfig in ${built}, then delete ${config}.`;
    return { kind: 'test-config-needs-edit', from: config, to: built ?? GAME_VITE_CONFIG_FILE, fixed: false, detail };
  }
  return undefined;
}

async function sortConfigs(projectDir: string): Promise<{ built: string | undefined; outdated: string[] }> {
  let built: string | undefined;
  const outdated: string[] = [];
  for (const config of await existingConfigs(projectDir)) {
    if (built === undefined && buildsWithGameConfig(await fs.readFile(join(projectDir, config), 'utf-8'))) built = config;
    else outdated.push(config);
  }
  return { built, outdated };
}

const PIPELINE_LINK = 'node_modules/.bin/boardsmith-pipeline';

const REBUILD = `npm rebuild ${PACKAGE_NAME}`;

// Followed, as npx follows it: a link to a file that is gone is no command.
async function runnable(path: string): Promise<boolean> {
  return fs.access(path, fsConstants.X_OK).then(() => true, () => false);
}

async function pipelineLinkFindings(projectDir: string): Promise<DoctorFinding[]> {
  const installed = await fs.stat(join(projectDir, INSTALLED_BOARDSMITH_DIR)).then(() => true, () => false);
  if (!installed || (await runnable(join(projectDir, PIPELINE_LINK)))) return [];
  const detail =
    'node_modules/.bin has no working boardsmith-pipeline command, as in a project installed before BoardSmith had one, ' +
    `so every npx --no-install boardsmith-pipeline command fails. Run ${REBUILD} to link it; unlike npm install, it leaves package-lock.json alone.`;
  return [{ kind: 'pipeline-not-linked', from: PIPELINE_LINK, to: PIPELINE_LINK, fixed: false, detail }];
}

async function ingestHookCheck(projectDir: string): Promise<{ findings: DoctorFinding[]; notes: string[] }> {
  const hook = await ingestHookState(projectDir);
  if (hook.state === 'no-git' || hook.state === 'current') return { findings: [], notes: [] };
  if (hook.state === 'missing' || hook.state === 'not-executable' || hook.state === 'stale') {
    const { path } = hook;
    const kind = hook.state === 'not-executable' ? 'ingest-hook-not-executable' : 'ingest-hook-not-current';
    return { findings: [{ kind, from: path, to: path, fixed: false, detail: HOOK_DETAIL[hook.state] }], notes: [] };
  }
  return { findings: [], notes: [ingestHookAdvice(hook)] };
}

const HOOK_DETAIL = {
  missing: 'no ingest pre-commit hook is installed, so commits do not run the ingest synthesis.',
  'not-executable': 'the ingest pre-commit hook is not executable, so git skips it.',
  stale: 'the ingest pre-commit hook is an older version than this BoardSmith writes.',
};

async function fixAll(projectDir: string, findings: DoctorFinding[]): Promise<void> {
  for (const f of findings) {
    if (NEEDS_A_PERSON.has(f.kind)) continue;
    await fix(projectDir, f);
    f.fixed = true;
  }
}

async function fixIngestHook(projectDir: string): Promise<void> {
  const installed = await installIngestHook(projectDir);
  if (installed.result === 'skipped') throw new Error(ingestHookAdvice(installed.hook));
}

async function fix(projectDir: string, f: DoctorFinding): Promise<void> {
  if (f.kind === 'ingest-hook-not-current' || f.kind === 'ingest-hook-not-executable') return fixIngestHook(projectDir);
  if (f.kind === 'test-config-missing' || f.kind === 'test-run-collects-worktrees') {
    const { built, outdated } = await sortConfigs(projectDir);
    for (const config of outdated) await fs.rm(join(projectDir, config));
    if (built === undefined) await fs.writeFile(join(projectDir, GAME_VITE_CONFIG_FILE), GAME_VITE_CONFIG);
    return;
  }
  if (f.kind === 'scratch-dir-not-ignored') {
    await appendGitignoreEntry(projectDir);
    return;
  }
  await move(projectDir, f.from, f.to);
  if (f.kind === 'scratch-in-root') await untrack(projectDir, f.to);
}

export async function doctorCommand(
  options: { project?: string; fix?: boolean; json?: boolean } = {},
): Promise<DoctorResult> {
  const projectDir = projectDirOption(options.project);

  if (!(await exists(join(projectDir, 'boardsmith.json')))) {
    throw new Error(
      `No boardsmith.json in ${projectDir}.\n` +
        `npx --no-install boardsmith-pipeline doctor checks a game project's layout — run it from inside a project\n` +
        `created by "boardsmith init", or pass --project <dir>.`,
    );
  }

  const hook = await ingestHookCheck(projectDir);
  const findings: DoctorFinding[] = [
    ...(await strandedDesignFindings(projectDir)),
    ...(await strandedScratchFindings(projectDir)),
    ...(await gitignoreFindings(projectDir)),
    ...(await testScopeFindings(projectDir)),
    ...(await pipelineLinkFindings(projectDir)),
    ...hook.findings,
  ];

  if (options.fix) await fixAll(projectDir, findings);

  const result = summarize(projectDir, findings, hook.notes);
  const { pending, conflicts } = result.counts;

  if (pending > 0 || conflicts > 0) process.exitCode = 1;

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return result;
  }
  printReport(result, options.fix === true);
  return result;
}

function summarize(projectDir: string, findings: DoctorFinding[], notes: string[]): DoctorResult {
  const moved = findings.filter((f) => f.fixed).length;
  const conflicts = findings.filter((f) => NEEDS_A_PERSON.has(f.kind)).length;
  const pending = findings.length - moved - conflicts;
  return { projectDir, findings, counts: { moved, pending, conflicts }, notes, healthy: findings.length === 0 };
}

function configLine(f: DoctorFinding, rel: (p: string) => string): string {
  const where = `${rel(f.from)} ${styleText('dim', '->')} ${rel(f.to)} built with defineGameViteConfig`;
  if (f.fixed) return `${styleText('green', 'fixed   ')} ${where}`;
  return `${styleText('yellow', f.kind === 'test-config-missing' ? 'missing ' : 'outdated')} ${where}\n          ${f.detail}`;
}

function hookLine(f: DoctorFinding): string {
  if (f.fixed && f.kind === 'ingest-hook-not-executable') {
    return `${styleText('green', 'fixed   ')} ${f.from} ${styleText('dim', '->')} the current ingest hook, now executable`;
  }
  if (f.fixed) return `${styleText('green', 'installed')} ${f.from} ${styleText('dim', '->')} the current ingest hook`;
  return `${styleText('yellow', 'hook    ')} ${f.from}\n          ${f.detail}`;
}

const LINE_OF: Partial<Record<DoctorFindingKind, (f: DoctorFinding, rel: (p: string) => string) => string>> = {
  'test-config-missing': configLine,
  'test-run-collects-worktrees': configLine,
  'ingest-hook-not-current': hookLine,
  'ingest-hook-not-executable': hookLine,
};

function reportLine(f: DoctorFinding, rel: (p: string) => string): string {
  const line = LINE_OF[f.kind];
  if (line) return line(f, rel);
  switch (f.kind) {
    case 'move-conflict':
      return `${styleText('red', 'conflict')} ${rel(f.from)}\n          ${f.detail}`;
    case 'test-config-needs-edit':
      return `${styleText('red', 'edit    ')} ${rel(f.from)}\n          ${f.detail}`;
    case 'pipeline-not-linked':
      return `${styleText('red', 'unlinked')} ${rel(f.from)}\n          ${f.detail}`;
    case 'scratch-dir-not-ignored':
      return `${f.fixed ? styleText('green', 'ignored ') : styleText('yellow', 'untracked')} ${rel(f.from)} ${styleText('dim', '->')} adds ${GITIGNORE_ENTRY}`;
    default:
      return `${f.fixed ? styleText('green', 'moved   ') : styleText('yellow', 'misplaced')} ${rel(f.from)} ${styleText('dim', '->')} ${rel(f.to)}`;
  }
}

function printReport(result: DoctorResult, fixed: boolean): void {
  const rel = (p: string) => relative(process.cwd(), join(result.projectDir, p)) || p;

  for (const note of result.notes) console.log(`${styleText('dim', 'note    ')} ${note}`);
  if (result.healthy) {
    console.log(styleText('green', `✓ layout is current — ${DESIGN_DIR}/ holds every design artifact`));
    return;
  }

  for (const f of result.findings) console.log(reportLine(f, rel));

  const { moved, pending, conflicts } = result.counts;
  console.log('');
  if (fixed) {
    console.log(`${moved} fixed, ${conflicts} conflict(s) left for you.`);
  } else {
    console.log(closingAdvice(pending, conflicts, result.findings.some((f) => f.kind === 'pipeline-not-linked')));
  }
}

function closingAdvice(pending: number, conflicts: number, unlinked: boolean): string {
  const doctorFix = 'npx --no-install boardsmith-pipeline doctor --fix';
  const fixCommand = styleText('cyan', unlinked ? `${REBUILD}, then ${doctorFix},` : doctorFix);
  const handEdit = '--fix cannot resolve them. Follow the instructions printed under each one above.';
  if (conflicts === 0) return `${pending} to fix.\nRun ${fixCommand} to put them right.`;
  if (pending === 0) return `${conflicts} conflict(s) need a hand edit; ${handEdit}`;
  return (
    `${pending} to fix, ${conflicts} conflict(s).\n` +
    `Run ${fixCommand} to put the ${pending} fixable finding(s) right. The conflict(s) need a hand edit; ${handEdit}`
  );
}
