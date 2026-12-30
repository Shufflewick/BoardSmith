import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { styleText } from 'node:util';
import ora from 'ora';
import { generateAgentInstructions, generateScaffoldFiles, getRequiredDirectories, boardsmithDependencySpec, NPMRC, REGISTRY_KEY, toDisplayName, type GeneratedFile, type ProjectConfig } from '../lib/project-scaffold.js';
import { realtimeScaffoldFiles } from '../lib/realtime-scaffold.js';
import { steppedScaffoldFiles, worldScaffoldFiles } from '../lib/stepped-scaffold.js';
import { ingestArchiveCommand, rulebookArchivePaths } from './ingest-archive.js';
import { ingestHookAdvice, installIngestHook } from '../lib/ingest-hook.js';
import { assertGameName } from '../lib/user-name.js';
import { REGISTRY } from '../lib/project-paths.js';
import { resolveUserPath } from '../lib/user-path.js';
import { gitOutput } from '../lib/git-output.js';
import { hasLocalInstall, installLocalSkills } from './skills-command.js';

export interface InitOptions {
  // A flag on init, not a separate step: sessions always run init but skipped every separate archive step tried.
  rulebook?: string;
  edition?: string;
  additionalSource?: string[];
  intoExisting?: boolean;
  // Flags, not a prompt: init often runs with no terminal, where a prompt hangs. The command line refuses both together.
  world?: boolean;
  realtime?: boolean;
}

interface ProjectScaffold {
  config(name: string): ProjectConfig;
  sources(config: ProjectConfig): GeneratedFile[];
  printNextSteps(firstSteps: string[]): void;
}

// What a scaffold says first: the steps into the project, then dev.
function devFirst(firstSteps: readonly string[]): string {
  return `\n${styleText('cyan', 'Next steps:')}\n\n${firstSteps.map((step) => `  ${step}`).join('\n')}\n  npx boardsmith dev\n`;
}

const REALTIME_SCAFFOLD: ProjectScaffold = {
  config: (name) => ({
    name,
    backend: 'realtime',
    displayName: toDisplayName(name),
    description: 'Move your pawn and paint the board before the others do.',
    audience: 'casual',
    tags: ['real-time'],
  }),

  sources: () => realtimeScaffoldFiles(),

  printNextSteps: (firstSteps) => {
    console.log(`${devFirst(firstSteps)}
${styleText('dim', 'Open the address it prints in one browser tab per seat: each tab takes the lowest free seat.')}

${styleText('cyan', 'Everything else runs through the same CLI:')}

  ${styleText('dim', 'npx boardsmith test')}      ${styleText('dim', "- run your game's tests")}
  ${styleText('dim', 'npx boardsmith smoke')}     ${styleText('dim', '- press the controls in two browser pages and check both hold the result')}
  ${styleText('dim', 'npx boardsmith validate')}  ${styleText('dim', '- run pre-publish checks')}
  ${styleText('dim', 'npx boardsmith --help')}    ${styleText('dim', '- see every command')}
`);
  },
};

function steppedNextSteps(kind: 'game' | 'world', seats: string): ProjectScaffold['printNextSteps'] {
  return (firstSteps) => {
    console.log(`${devFirst(firstSteps)}
${styleText('dim', `Open the address it prints: ${seats}, and saving the rules replays the moves so far.`)}

${styleText('cyan', `The ${kind} is src/rules/index.ts. Three commands take it to players:`)}

  ${styleText('dim', 'npx boardsmith dev')}       ${styleText('dim', '- play it')}
  ${styleText('dim', 'npx boardsmith test')}      ${styleText('dim', `- run its tests and the engine's checks of every ${kind}`)}
  ${styleText('dim', 'npx boardsmith publish')}   ${styleText('dim', '- publish it (after `npx boardsmith verify`)')}
`);
  };
}

const TABLE_SCAFFOLD: ProjectScaffold = {
  config: (name) => ({
    name,
    backend: 'table',
    displayName: toDisplayName(name),
    description: 'Take turns taking stones; whoever takes the last one wins.',
    audience: 'casual',
    tags: ['abstract'],
  }),

  sources: (config) => steppedScaffoldFiles(config.displayName),

  printNextSteps: steppedNextSteps('game', 'each browser tab picks its seat'),
};

const WORLD_SCAFFOLD: ProjectScaffold = {
  config: (name) => ({
    name,
    backend: 'world',
    displayName: toDisplayName(name),
    description: 'Walk a dark village together and keep its lamps lit.',
    audience: 'casual',
    tags: ['exploration'],
    cooperative: true,
  }),

  sources: (config) => worldScaffoldFiles(config.displayName),

  printNextSteps: steppedNextSteps('world', 'the menu at the left of the bar changes seat'),
};

async function initVersionControl(projectPath: string): Promise<void> {
  try {
    await gitOutput(projectPath, ['init']);
    // Forces main whatever git's default is; --initial-branch would need git 2.28.
    await gitOutput(projectPath, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
    await gitOutput(projectPath, ['add', '-A']);
  } catch {
    console.log(
      styleText('dim', '  (skipped git init — git not available; run `git init` manually if you want version control)')
    );
    return;
  }

  try {
    await gitOutput(projectPath, ['commit', '-m', 'chore: scaffold project via boardsmith init']);
  } catch {
    console.log(
      styleText('dim', '  (git repo created but initial commit skipped — set `git config user.name` / `user.email`, then run `git commit`)')
    );
  }
}

async function installHookAndReport(projectPath: string): Promise<void> {
  const hook = await installIngestHook(projectPath);
  if (hook.result === 'installed') console.log(styleText('dim', `  (installed the ingest pre-commit hook at ${hook.path})`));
  else console.log(styleText('yellow', `  ${ingestHookAdvice(hook.hook)}`));
}

function assertGitTopFolder(projectPath: string): void {
  // A linked worktree's or submodule's .git is a file, not a folder (#1321).
  if (existsSync(join(projectPath, '.git'))) return;
  throw new Error(
    '--into-existing scaffolds into the git repository you run it from, and this folder is ' +
      'not the top folder of a git repository (it has no .git).\n' +
      "Run init from the repository's top folder, or run `git init` here first.",
  );
}

async function appendLine(path: string, own: string, line: string): Promise<void> {
  await appendFile(path, `${own === '' || own.endsWith('\n') ? '' : '\n'}${line}\n`);
}

// Keeps a repository's own .npmrc, adding where to get BoardSmith unless it names a place itself.
function npmSettings(files: readonly GeneratedFile[], projectPath: string, intoExisting: boolean): { files: GeneratedFile[]; addRegistry: () => Promise<void> } {
  const path = join(projectPath, NPMRC);
  if (!intoExisting || !existsSync(path)) return { files: [...files], addRegistry: async () => {} };
  const own = readFileSync(path, 'utf-8');
  const named = own.split('\n').some((line) => line.split('=')[0]!.trim() === REGISTRY_KEY);
  return {
    files: files.filter((file) => file.path !== NPMRC),
    addRegistry: async () => {
      if (!named) await appendLine(path, own, `${REGISTRY_KEY}=${REGISTRY}`);
    },
  };
}

// Keeps a repository's own AGENTS.md and CLAUDE.md, adding the import Claude Code needs to read a new AGENTS.md.
function agentInstructions(
  config: ProjectConfig,
  projectPath: string,
  intoExisting: boolean,
): { files: GeneratedFile[]; addImport: () => Promise<void> } {
  const files = generateAgentInstructions(config).filter((file) => !intoExisting || !existsSync(join(projectPath, file.path)));
  const claudeMd = join(projectPath, 'CLAUDE.md');
  const own = files.some((file) => file.path === 'AGENTS.md') && existsSync(claudeMd) ? readFileSync(claudeMd, 'utf-8') : undefined;
  const addImport = async (): Promise<void> => {
    if (own !== undefined && !own.includes('@AGENTS.md')) await appendLine(claudeMd, own, '\n@AGENTS.md');
  };
  return { files, addImport };
}

function refuseConflicts(projectPath: string, name: string, paths: string[]): void {
  const conflicts = paths.filter((path) => existsSync(path)).map((path) => relative(projectPath, path));
  if (conflicts.length === 0) return;
  throw new Error(
    `Scaffolding "${name}" would overwrite files that already exist here, so nothing was changed:\n` +
      conflicts.map((path) => `  ${path}`).join('\n') +
      '\nMove or rename them, run init again, then merge anything you still need back in.',
  );
}

export async function initCommand(name: string, cwd: string, options: InitOptions = {}): Promise<void> {
  // Before anything is created or interpolated: name is the directory, package, identifier and class prefix at once (#240).
  assertGameName(name);

  if (options.edition !== undefined && !options.rulebook) {
    throw new Error(
      '--edition needs --rulebook: it says which edition that rulebook is.\n' +
        `Pass the rulebook too, e.g. boardsmith init ${name} --rulebook ~/path/to/rules.md --edition "${options.edition}"`,
    );
  }

  if (options.additionalSource?.length && !options.rulebook) {
    throw new Error(
      '--additional-source needs --rulebook: it records a document alongside the primary rulebook.\n' +
        `Pass the rulebook too, e.g. boardsmith init ${name} --rulebook ~/path/to/rules.md --additional-source ~/path/to/reference.md`,
    );
  }

  const scaffold = options.realtime ? REALTIME_SCAFFOLD : options.world ? WORLD_SCAFFOLD : TABLE_SCAFFOLD;
  const projectPath = options.intoExisting ? cwd : join(cwd, name);

  if (options.intoExisting) {
    assertGitTopFolder(projectPath);
  } else if (existsSync(projectPath)) {
    throw new Error(
      `Directory "${name}" already exists in the directory you ran init from.\n` +
        'Pass a different name, remove that directory first, or run init from inside it with ' +
        '--into-existing if it is a git repository the game should live in.',
    );
  }

  const config = scaffold.config(name);
  const { files: projectFiles, addRegistry } = npmSettings(generateScaffoldFiles(config, projectPath), projectPath, options.intoExisting === true);
  const files = [
    ...projectFiles,
    ...scaffold.sources(config),
    ...(options.intoExisting ? [] : [{ path: '.agent-policy.json', content: '{ "preset": "boardsmith-game" }\n' }]),
  ];
  const instructions = agentInstructions(config, projectPath, options.intoExisting === true);
  const rulebook = options.rulebook && resolveUserPath(cwd, options.rulebook);
  const additionalSource = options.additionalSource?.map((path) => resolveUserPath(cwd, path));
  const archive = rulebook ? { rulebook, ...rulebookArchivePaths(projectPath, rulebook, additionalSource) } : undefined;
  if (options.intoExisting) {
    refuseConflicts(projectPath, name, [
      ...files.map((file) => join(projectPath, file.path)),
      ...(archive ? [...archive.archivePaths, archive.indexPath] : []),
    ]);
  }

  const spinner = ora(`Creating ${name}...`).start();

  // Only paths this run created, so the cleanup below never removes the user's own directory or files (#242).
  const created: string[] = [];
  const makeDir = async (dir: string): Promise<void> => {
    const first = await mkdir(dir, { recursive: true });
    if (first !== undefined) created.push(first);
  };

  try {
    await makeDir(projectPath);
    for (const dir of getRequiredDirectories()) {
      await makeDir(join(projectPath, dir));
    }

    for (const file of [...files, ...instructions.files]) {
      const path = join(projectPath, file.path);
      await makeDir(dirname(path));
      created.push(path);
      await writeFile(path, file.content);
    }

    console.log(styleText('dim', `  boardsmith: ${boardsmithDependencySpec(projectPath)}`));

    if (archive) {
      // The spinner stops for the archive's own report and succeeds only after it, so a failed archive never prints success first (#242).
      spinner.stop();
      await makeDir(dirname(archive.archivePaths[0]));
      created.push(...archive.archivePaths, archive.indexPath);
      await ingestArchiveCommand(archive.rulebook, {
        project: projectPath,
        edition: options.edition,
        additionalSource,
        gameName: name,
      });
    }

    if (!options.intoExisting && hasLocalInstall(cwd)) {
      await installLocalSkills(projectPath);
      console.log(styleText('dim', "  (this folder has BoardSmith's skills and role agents, so the game got its own copy, left out of git)"));
    }

    if (!options.intoExisting) await initVersionControl(projectPath);

    await instructions.addImport();
    await addRegistry();

    // Last, so a failed init never leaves a hook behind in a repository it did not create.
    await installHookAndReport(projectPath);

    spinner.succeed(styleText('green', `Created ${name} successfully!`));

    if (options.intoExisting) {
      console.log(styleText('dim', '  The scaffold is not committed: review it beside your own files, then commit it.'));
    }
    scaffold.printNextSteps(options.intoExisting ? ['npm install'] : [`cd ${name}`, 'npm install']);
  } catch (error) {
    // Rethrown, not printed: printing the Error leaks stack frames and install paths; cli.ts renders it as one clean line (#240).
    spinner.fail(styleText('red', 'Failed to create project'));

    // A half-scaffolded tree also trips the existence check on retry, so everything this run created is removed (#242).
    for (const path of created.reverse()) rmSync(path, { recursive: true, force: true });

    throw new Error(
      `Could not create the project "${name}": ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
