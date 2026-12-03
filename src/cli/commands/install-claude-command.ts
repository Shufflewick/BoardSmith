import { promises as fs, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { homedir } from 'node:os';
import { execSync } from 'node:child_process';
import { styleText } from 'node:util';
import { ROLES, defaultAgentType } from '../lib/agent-roles.js';
import { boardsmithInstallKind, boardsmithPackageRoot } from '../lib/boardsmith-version.js';
import { filesContentHash } from '../lib/hash.js';
import { listFiles } from '../lib/source-files.js';
import { readIfExists } from '../lib/read-if-exists.js';

interface InstallOptions {
  force?: boolean;
  local?: boolean;
  skipLink?: boolean;
}

const SKILL_ENTRY_POINTS: Array<{ source: string; skillName: string }> = [
  { source: join('bs', 'create-game.md'), skillName: 'bs-create-game' },
  { source: join('bs', 'ingest-rules.md'), skillName: 'bs-ingest-rules' },
  { source: join('bs', 'build-game.md'), skillName: 'bs-build-game' },
  { source: join('bs', 'build-chunk.md'), skillName: 'bs-build-chunk' },
  { source: join('bs', 'check-status.md'), skillName: 'bs-check-status' },
  { source: join('bs', 'insert-chunk.md'), skillName: 'bs-insert-chunk' },
  { source: join('bs', 'build-bot.md'), skillName: 'bs-build-bot' },
  { source: join('bs', 'verify-game.md'), skillName: 'bs-verify-game' },
];

// fs.cp only merges, so a retired skill dir would stay offered beside its replacement unless install deletes it.
const RETIRED_SKILL_NAMES = ['bs-generate-bot'];

export const SKILL_NAMES: string[] = SKILL_ENTRY_POINTS.map(({ skillName }) => skillName);

// Everything shared lives under one bs- prefixed root, so clean and uninstall never touch a user's skill named templates or build.
const SHARED_ROOT = 'bs-shared';

const SHARED_DIRS = ['build', 'ingest', 'orchestrate', 'templates', 'aspects', 'verify'];

const SHARED_FILES = ['state-machine.md', 'reporting.md', 'routing.md', 'realtime.md'];

// Written last so a partial copy carries none; not the package version, which a checkout keeps across pulls.
const SOURCE_STAMP = join(SHARED_ROOT, 'SOURCE-HASH');

// Probes leaf files, not dirs: fs.cp creates the destination dir before filling it, so an interrupted copy leaves an empty one.
const SHARED_LEAF_PROBES = [
  ...SHARED_FILES.map((file) => join(SHARED_ROOT, file)),
  join(SHARED_ROOT, 'build', 'spec.md'),
  join(SHARED_ROOT, 'build', 'build.md'),
  join(SHARED_ROOT, 'ingest', 'transcription.md'),
  join(SHARED_ROOT, 'templates', 'SKETCH.template.md'),
  join(SHARED_ROOT, 'templates', 'RUN.template.md'),
  join(SHARED_ROOT, 'templates', 'QUESTIONS.template.md'),
  join(SHARED_ROOT, 'templates', 'FILINGS.template.md'),
  join(SHARED_ROOT, 'orchestrate', 'chunk-dispatch.md'),
  join(SHARED_ROOT, 'orchestrate', 'run-state.md'),
  join(SHARED_ROOT, 'orchestrate', 'questions.md'),
  join(SHARED_ROOT, 'orchestrate', 'filings.md'),
  join(SHARED_ROOT, 'aspects', 'index.md'),
  join(SHARED_ROOT, 'verify', 'source-resolution.md'),
  join(SHARED_ROOT, 'verify', 'source-free-mode.md'),
  join(SHARED_ROOT, 'verify', 'classification-subagent.md'),
  join(SHARED_ROOT, 'verify', 'adjudication-gate.md'),
  join(SHARED_ROOT, 'verify', 'ruling-recheck.md'),
  join(SHARED_ROOT, 'verify', 'repair-dispatch.md'),
  join(SHARED_ROOT, 'verify', 'enumerate-facts.md'),
  join(SHARED_ROOT, 'verify', 'reconcile-facts.md'),
  join(SHARED_ROOT, 'verify', 'extract-example.md'),
  join(SHARED_ROOT, 'verify', 'translate-example.md'),
];

const AGENT_FILES = ROLES.map((role) => `${defaultAgentType(role)}.md`);

function agentsDirFor(skillsDir: string): string {
  return join(dirname(skillsDir), 'agents');
}

function excludeTestFiles(src: string): boolean {
  return !src.endsWith('.test.ts');
}

function ownedPaths(targetDir: string): string[] {
  return [
    ...SKILL_ENTRY_POINTS.map(({ skillName }) => join(targetDir, skillName)),
    ...RETIRED_SKILL_NAMES.map((skillName) => join(targetDir, skillName)),
    join(targetDir, SHARED_ROOT),
    ...AGENT_FILES.map((file) => join(agentsDirFor(targetDir), file)),
  ];
}

function expectedInstallPaths(targetDir: string): string[] {
  return [
    ...SKILL_ENTRY_POINTS.map(({ skillName }) => join(targetDir, skillName, 'SKILL.md')),
    ...SHARED_LEAF_PROBES.map((leaf) => join(targetDir, leaf)),
    ...AGENT_FILES.map((file) => join(agentsDirFor(targetDir), file)),
  ];
}

async function isFullyInstalled(targetDir: string, sourceHash: string): Promise<boolean> {
  for (const path of expectedInstallPaths(targetDir)) {
    try {
      await fs.access(path);
    } catch {
      return false;
    }
  }
  try {
    const stamped = await fs.readFile(join(targetDir, SOURCE_STAMP), 'utf-8');
    if (stamped.trim() !== sourceHash) return false;
  } catch {
    return false;
  }
  for (const skillName of RETIRED_SKILL_NAMES) {
    // A retired skill still on disk, even a broken link, must fall through to the pre-copy clean that removes it.
    if ((await readIfExists(join(targetDir, skillName), fs.lstat)) !== undefined) return false;
  }
  return true;
}

function sharedDirSource(slashCommandDir: string, dirName: string): string {
  return dirName === 'aspects' ? join(slashCommandDir, 'aspects') : join(slashCommandDir, 'bs', dirName);
}

function skillSources(slashCommandDir: string): string[] {
  const bsDir = join(slashCommandDir, 'bs');
  return [
    ...SKILL_ENTRY_POINTS.map(({ source }) => join(slashCommandDir, source)),
    ...SHARED_DIRS.map((dirName) => sharedDirSource(slashCommandDir, dirName)),
    ...SHARED_FILES.map((file) => join(bsDir, file)),
    ...AGENT_FILES.map((file) => join(slashCommandDir, 'agents', file)),
  ];
}

export function skillSourceFiles(slashCommandDir: string): string[] {
  return skillSources(slashCommandDir).flatMap((path) =>
    statSync(path).isDirectory() ? listFiles(path, { sourceTree: false }).filter(excludeTestFiles) : [path],
  ).map((file) => relative(slashCommandDir, file));
}

async function assertSkillSourcesExist(slashCommandDir: string): Promise<void> {
  for (const path of skillSources(slashCommandDir)) {
    try {
      await fs.access(path);
    } catch {
      throw new Error(
        `The BoardSmith package is missing its skill sources (${path} not found), so nothing was installed or removed. ` +
          'Reinstall boardsmith, then run this command again.'
      );
    }
  }
}

async function copySkillTree(
  boardsmithRoot: string,
  targetDir: string,
  force: boolean
): Promise<boolean> {
  const slashCommandDir = join(boardsmithRoot, 'src', 'cli', 'slash-command');
  const bsDir = join(slashCommandDir, 'bs');

  await assertSkillSourcesExist(slashCommandDir);
  const sourceHash = filesContentHash(slashCommandDir, skillSourceFiles(slashCommandDir));
  if (!force && (await isFullyInstalled(targetDir, sourceHash))) {
    return false;
  }

  // fs.cp merges and never deletes orphans, so owned paths are removed first to match a fresh install.
  for (const path of ownedPaths(targetDir)) {
    await fs.rm(path, { recursive: true, force: true });
  }

  for (const { source, skillName } of SKILL_ENTRY_POINTS) {
    const sourcePath = join(slashCommandDir, source);
    const skillDir = join(targetDir, skillName);
    await fs.mkdir(skillDir, { recursive: true });
    const content = await fs.readFile(sourcePath, 'utf-8');
    await fs.writeFile(join(skillDir, 'SKILL.md'), content);
  }

  for (const dirName of SHARED_DIRS) {
    const destDir = join(targetDir, SHARED_ROOT, dirName);
    await fs.cp(sharedDirSource(slashCommandDir, dirName), destDir, { recursive: true, filter: excludeTestFiles });
  }

  await fs.mkdir(join(targetDir, SHARED_ROOT), { recursive: true });
  for (const file of SHARED_FILES) {
    await fs.copyFile(join(bsDir, file), join(targetDir, SHARED_ROOT, file));
  }

  const agentsDir = agentsDirFor(targetDir);
  await fs.mkdir(agentsDir, { recursive: true });
  for (const file of AGENT_FILES) {
    await fs.copyFile(join(slashCommandDir, 'agents', file), join(agentsDir, file));
  }

  await fs.writeFile(join(targetDir, SOURCE_STAMP), `${sourceHash}\n`);
  return true;
}

function linkGlobally(boardsmithRoot: string): void {
  if (boardsmithInstallKind(boardsmithRoot) !== 'checkout') {
    // Linking an installed copy would point the global command into one game's node_modules (#942).
    console.log(styleText('yellow', `Skipped linking BoardSmith globally: ${boardsmithRoot} is an installed copy, not a source checkout.`));
    console.log(styleText('gray', 'To run `boardsmith` from anywhere, install BoardSmith globally, or run `npm link` in a clone of BoardSmith.'));
    return;
  }
  console.log(styleText('gray', 'Linking BoardSmith globally...'));
  try {
    execSync('npm link --force', { cwd: boardsmithRoot, stdio: 'pipe' });
    console.log(styleText('green', '✓ BoardSmith linked globally'));
  } catch (err) {
    // npm ls -g never fetches; npx boardsmith --version would download and run whatever registry package has that name.
    try {
      execSync('npm ls -g --depth=0 boardsmith', { stdio: 'pipe' });
      console.log(styleText('green', '✓ BoardSmith already linked globally'));
    } catch {
      // npm ls -g also fails on unrelated global-tree problems, so a failure only means the link is unconfirmed.
      console.error(styleText('yellow', 'Warning: Could not confirm BoardSmith is linked globally.'));
      console.error(styleText('gray', 'If `npx boardsmith` is not found, run with sudo or fix npm permissions.'));
      console.error(styleText('gray', `Manual fix: cd ${boardsmithRoot} && npm link`));
    }
  }
}

export async function installClaudeCommand(options: InstallOptions = {}): Promise<void> {
  const boardsmithRoot = boardsmithPackageRoot();

  const targetDir = options.local
    ? join(process.cwd(), '.claude', 'skills')
    : join(homedir(), '.claude', 'skills');

  await fs.mkdir(targetDir, { recursive: true });

  const force = options.force ?? false;

  const installed = await copySkillTree(boardsmithRoot, targetDir, force);

  if (!installed) {
    console.log(styleText('yellow', 'BoardSmith skills already installed at:'));
    console.log(styleText('gray', `  ${targetDir}`));
    console.log('');
    console.log('Use --force to overwrite.');
    return;
  }

  if (!options.skipLink) linkGlobally(boardsmithRoot);

  console.log(styleText('green', '✓ Installed BoardSmith skills for Claude Code'));
  console.log('');
  console.log(styleText('gray', `  Location: ${targetDir}`));
  console.log(styleText('gray', `  BoardSmith: ${boardsmithRoot}`));
  console.log('');
  console.log('Skills:');
  console.log(styleText('cyan', '  bs-create-game') + styleText('gray', '   - Start a new game — from an idea or a rulebook (start here)'));
  console.log(styleText('cyan', '  bs-ingest-rules') + styleText('gray', '  - Ingest a rulebook and produce the initial sketch/chunk plan'));
  console.log(styleText('cyan', '  bs-build-game') + styleText('gray', '    - Build the whole game: chunk by chunk (independent ones side by side), resumable, questions filed'));
  console.log(styleText('cyan', '  bs-build-chunk') + styleText('gray', '   - Build, test, audit, and playtest one chunk at a time'));
  console.log(styleText('cyan', '  bs-check-status') + styleText('gray', '  - Report sketch/chunk progress and next steps'));
  console.log(styleText('cyan', '  bs-insert-chunk') + styleText('gray', '  - Insert a new chunk into an existing sketch'));
  console.log(styleText('cyan', '  bs-build-bot') + styleText('gray', '      - Generate a computer opponent for the finished game'));
  console.log(styleText('cyan', '  bs-verify-game') + styleText('gray', '   - Re-verify an existing game against its archived rulebook source'));
  console.log('');
  console.log(styleText('gray', 'Each skill reads from a shared reference tree (build/, ingest/,'));
  console.log(
    styleText('gray',
      'orchestrate/, templates/, aspects/, state-machine.md, reporting.md, routing.md, realtime.md) installed under bs-shared/.'
    )
  );
  console.log('');
  console.log('Role agents (the skills dispatch work by role, never by model):');
  console.log(styleText('cyan', '  bs-mechanical') + styleText('gray', '    - Bulk edits, searches and summaries'));
  console.log(styleText('cyan', '  bs-bounded') + styleText('gray', '       - Implementation where failing tests say what done is'));
  console.log(styleText('cyan', '  bs-judgement') + styleText('gray', '     - Spec, investigate, red team, fidelity, anything touching a ruling'));
  console.log(styleText('cyan', '  bs-review') + styleText('gray', '        - Review, once `boardsmith verify` has passed'));
  console.log(styleText('cyan', '  bs-second-opinion') + styleText('gray', ' - An independent second reading, on a different model from bs-judgement'));
  console.log(styleText('gray', `  Location: ${agentsDirFor(targetDir)}`));
  console.log(styleText('gray', '  To use other agents, map roles in boardsmith.json, e.g. "agents": { "judgement": "senior" }.'));
  console.log(styleText('gray', 'Projects built with an older BoardSmith skill are auto-detected'));
  console.log(styleText('gray', 'and offered a one-time conversion by bs-ingest-rules.'));
  console.log('');
  console.log(styleText('bold', 'Next step: ') + 'open Claude Code and type ' + styleText(['bold', 'cyan'], '/bs-create-game'));
  console.log(styleText('gray', 'to start designing your first game. (Restart Claude Code first if it'));
  console.log(styleText('gray', "was already running, so it picks up the newly installed skills.)"));
  console.log('');

  if (options.local) {
    console.log(styleText('yellow', 'Note: Installed locally to this project.'));
    console.log('Run without --local to install globally.');
  }
}

export async function uninstallClaudeCommand(options: { local?: boolean } = {}): Promise<void> {
  const targetDir = options.local
    ? join(process.cwd(), '.claude', 'skills')
    : join(homedir(), '.claude', 'skills');

  let removedAny = false;

  for (const itemPath of ownedPaths(targetDir)) {
    if ((await readIfExists(itemPath, fs.lstat)) === undefined) continue;
    await fs.rm(itemPath, { recursive: true, force: true });
    console.log(styleText('gray', `  Removed: ${itemPath}`));
    removedAny = true;
  }

  if (removedAny) {
    console.log(styleText('green', '✓ Uninstalled BoardSmith skills'));
  } else {
    console.log(styleText('yellow', 'No BoardSmith skills found.'));
  }
}
