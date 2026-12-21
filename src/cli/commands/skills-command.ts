import { existsSync, promises as fs, realpathSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { homedir } from 'node:os';
import { execSync } from 'node:child_process';
import { styleText } from 'node:util';
import { ROLES } from '../lib/agent-roles.js';
import { boardsmithInstallKind, boardsmithPackageRoot } from '../lib/boardsmith-version.js';
import { filesContentHash, sha256Hex } from '../lib/hash.js';
import { listFiles } from '../lib/source-files.js';
import { readIfExists } from '../lib/read-if-exists.js';
import { toPosix } from '../lib/posix-path.js';
import { SHARED_ROOT, SOURCE_STAMP, skillRootsUnder } from '../lib/skills-tree-hash.js';
import { type Harness, ROLE_AGENT_FILES, renderRoleAgent, roleAgentDirs, roleAgentFileName, roleAgentPromptSource } from './role-agent-files.js';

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

// Install rewrites each file, so a retired skill dir would stay offered beside its replacement unless install deletes it.
const RETIRED_SKILL_NAMES = ['bs-generate-bot'];

export const SKILL_NAMES: string[] = SKILL_ENTRY_POINTS.map(({ skillName }) => skillName);

const SHARED_DIRS = ['build', 'ingest', 'orchestrate', 'templates', 'aspects', 'verify'];

const SHARED_FILES = ['state-machine.md', 'reporting.md', 'routing.md', 'realtime.md'];

// Probes leaf files, not dirs: an interrupted copy can leave a dir it made but never filled.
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

const SKILL_DIR_PREFIX = '${CLAUDE_SKILL_DIR}/../';

interface InstallLayout {
  skillRoots: string[];
  agentDirs: Record<Harness, string>;
}

function installLayout(base: string, local: boolean): InstallLayout {
  return { skillRoots: skillRootsUnder(base), agentDirs: roleAgentDirs(base, local) };
}

function commandLayout(local: boolean | undefined): InstallLayout {
  return local ? installLayout(process.cwd(), true) : installLayout(homedir(), false);
}

function agentFiles(layout: InstallLayout): Array<{ path: string; harness: Harness; role: (typeof ROLES)[number] }> {
  return ROLE_AGENT_FILES.map(({ harness, role }) => ({ harness, role, path: join(layout.agentDirs[harness], roleAgentFileName(harness, role)) }));
}

function excludeTestFiles(src: string): boolean {
  return !src.endsWith('.test.ts');
}

function ownedPaths(layout: InstallLayout): string[] {
  return [
    ...layout.skillRoots.flatMap((root) => [
      ...SKILL_ENTRY_POINTS.map(({ skillName }) => join(root, skillName)),
      ...RETIRED_SKILL_NAMES.map((skillName) => join(root, skillName)),
      join(root, SHARED_ROOT),
    ]),
    ...agentFiles(layout).map(({ path }) => path),
  ];
}

function expectedInstallPaths(layout: InstallLayout): string[] {
  return [
    ...layout.skillRoots.flatMap((root) => [
      ...SKILL_ENTRY_POINTS.map(({ skillName }) => join(root, skillName, 'SKILL.md')),
      ...SHARED_LEAF_PROBES.map((leaf) => join(root, leaf)),
    ]),
    ...agentFiles(layout).map(({ path }) => path),
  ];
}

async function isFullyInstalled(layout: InstallLayout, sourceHash: string): Promise<boolean> {
  for (const path of expectedInstallPaths(layout)) {
    try {
      await fs.access(path);
    } catch {
      return false;
    }
  }
  for (const root of layout.skillRoots) {
    const stamped = await readIfExists(join(root, SOURCE_STAMP), (p) => fs.readFile(p, 'utf-8'));
    if (stamped !== stampText(sourceHash, root)) return false;
    for (const skillName of RETIRED_SKILL_NAMES) {
      // A retired skill still on disk, even a broken link, must fall through to the pre-copy clean that removes it.
      if ((await readIfExists(join(root, skillName), fs.lstat)) !== undefined) return false;
    }
  }
  return true;
}

// The root is stamped too, since every installed path names it: a moved install must be rewritten.
function stampText(sourceHash: string, root: string): string {
  return `${sourceHash}\n${root}\n`;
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
    ...ROLES.map((role) => roleAgentPromptSource(slashCommandDir, role)),
  ];
}

export function skillSourceFiles(slashCommandDir: string): string[] {
  return skillSources(slashCommandDir).flatMap((path) =>
    statSync(path).isDirectory() ? listFiles(path, { sourceTree: false }).filter(excludeTestFiles) : [path],
  ).map((file) => relative(slashCommandDir, file));
}

// Each source file and the path under a skills root it is installed at.
function skillTreeFiles(slashCommandDir: string): Array<{ source: string; target: string }> {
  return [
    ...SKILL_ENTRY_POINTS.map(({ source, skillName }) => ({ source: join(slashCommandDir, source), target: join(skillName, 'SKILL.md') })),
    ...SHARED_DIRS.flatMap((dirName) => {
      const dir = sharedDirSource(slashCommandDir, dirName);
      return listFiles(dir, { sourceTree: false })
        .filter(excludeTestFiles)
        .map((source) => ({ source, target: join(SHARED_ROOT, dirName, relative(dir, source)) }));
    }),
    ...SHARED_FILES.map((file) => ({ source: join(slashCommandDir, 'bs', file), target: join(SHARED_ROOT, file) })),
  ];
}

// Only Claude Code expands ${CLAUDE_SKILL_DIR}, so install writes the absolute path every harness can read.
function withAbsolutePaths(text: string, source: string, root: string): string {
  const rewritten = text.replaceAll(SKILL_DIR_PREFIX, () => `${root}/`);
  if (rewritten.includes('${CLAUDE_SKILL_DIR}')) {
    throw new Error(
      `${source} names \${CLAUDE_SKILL_DIR} other than as ${SKILL_DIR_PREFIX}<skill>/..., so install cannot make that path absolute. ` +
        `Write it as ${SKILL_DIR_PREFIX}<skill folder>/<file>.`,
    );
  }
  return rewritten;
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

async function copySkillTree(boardsmithRoot: string, layout: InstallLayout, force: boolean): Promise<boolean> {
  const slashCommandDir = join(boardsmithRoot, 'src', 'cli', 'slash-command');

  await assertSkillSourcesExist(slashCommandDir);
  const agents = await Promise.all(
    agentFiles(layout).map(async (file) => ({
      path: file.path,
      text: renderRoleAgent(file.harness, file.role, await fs.readFile(roleAgentPromptSource(slashCommandDir, file.role), 'utf-8')),
    })),
  );
  // The rendered agents are hashed too, so a change to the role table or a model map reinstalls them.
  const sourceHash = sha256Hex([filesContentHash(slashCommandDir, skillSourceFiles(slashCommandDir)), ...agents.map(({ text }) => text)].join('\0'));
  if (!force && (await isFullyInstalled(layout, sourceHash))) {
    return false;
  }

  // Writing never deletes orphans, so owned paths are removed first to match a fresh install.
  for (const path of ownedPaths(layout)) {
    await fs.rm(path, { recursive: true, force: true });
  }

  const files = await Promise.all(
    skillTreeFiles(slashCommandDir).map(async ({ source, target }) => ({ source, target, text: await fs.readFile(source, 'utf-8') })),
  );
  for (const root of layout.skillRoots) {
    for (const { source, target, text } of files) {
      await fs.mkdir(dirname(join(root, target)), { recursive: true });
      await fs.writeFile(join(root, target), withAbsolutePaths(text, source, root));
    }
  }

  for (const { path, text } of agents) {
    await fs.mkdir(dirname(path), { recursive: true });
    await fs.writeFile(path, text);
  }

  // Written last so a partial copy carries none; not the package version, which a checkout keeps across pulls.
  for (const root of layout.skillRoots) {
    await fs.writeFile(join(root, SOURCE_STAMP), stampText(sourceHash, root));
  }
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

// Every file a local install writes is a bs- entry of one of these folders, and each names this machine's absolute paths.
export function localInstallIgnores(): string[] {
  const { skillRoots, agentDirs } = installLayout('', true);
  return [...skillRoots, ...Object.values(agentDirs)].map((dir) => `${toPosix(dir)}/bs-*`);
}

// The home folder's install is loaded by every session, so only another folder's own install needs copying.
export function hasLocalInstall(dir: string): boolean {
  if (realpathSync(dir) === realpathSync(homedir())) return false;
  const layout = installLayout(dir, true);
  return layout.skillRoots.some((root) => existsSync(join(root, SOURCE_STAMP))) || agentFiles(layout).some(({ path }) => existsSync(path));
}

// A harness loads skills and agents only from the folder a session starts in, so a game made below a local install needs its own.
export async function installLocalSkills(projectDir: string): Promise<void> {
  await copySkillTree(boardsmithPackageRoot(), installLayout(projectDir, true), false);
}

export async function installSkillsCommand(options: InstallOptions = {}): Promise<void> {
  const boardsmithRoot = boardsmithPackageRoot();
  const layout = commandLayout(options.local);

  const installed = await copySkillTree(boardsmithRoot, layout, options.force ?? false);

  if (!installed) {
    console.log(styleText('yellow', 'BoardSmith skills already installed at:'));
    for (const root of layout.skillRoots) console.log(styleText('gray', `  ${root}`));
    console.log('');
    console.log('Use --force to overwrite.');
    return;
  }

  if (!options.skipLink) linkGlobally(boardsmithRoot);

  console.log(styleText('green', '✓ Installed BoardSmith skills for Claude Code, Codex and Antigravity'));
  console.log('');
  console.log(styleText('gray', `  Claude Code: ${layout.skillRoots[0]}`));
  console.log(styleText('gray', `  Codex and Antigravity: ${layout.skillRoots[1]}`));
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
  for (const [harness, dir] of Object.entries(layout.agentDirs)) console.log(styleText('gray', `  ${harness}: ${dir}`));
  console.log(styleText('gray', '  To use other agents, map roles in boardsmith.json, e.g. "agents": { "judgement": "senior" }.'));
  console.log(styleText('gray', 'Projects built with an older BoardSmith skill are auto-detected'));
  console.log(styleText('gray', 'and offered a one-time conversion by bs-ingest-rules.'));
  console.log('');
  console.log(styleText('bold', 'Next step: ') + 'start a fresh session in Claude Code, Codex or Antigravity and ask it to run ' + styleText(['bold', 'cyan'], 'bs-create-game'));
  console.log(styleText('gray', 'to start designing your first game. A session that was already open does not see the newly installed skills.'));
  console.log('');

  if (options.local) {
    console.log(styleText('yellow', 'Note: Installed locally to this project.'));
    console.log('Run without --local to install globally.');
  }
}

export async function uninstallSkillsCommand(options: { local?: boolean } = {}): Promise<void> {
  let removedAny = false;

  for (const itemPath of ownedPaths(commandLayout(options.local))) {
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
