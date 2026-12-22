import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { styleText } from 'node:util';
import ora from 'ora';
import { generateAgentInstructions, generateScaffoldFiles, getRequiredDirectories, boardsmithDependencySpec, toDisplayName, type GeneratedFile, type ProjectConfig } from '../lib/project-scaffold.js';
import { realtimeScaffoldFiles } from '../lib/realtime-scaffold.js';
import { steppedScaffoldFiles } from '../lib/stepped-scaffold.js';
import { ingestArchiveCommand, rulebookArchivePaths } from './ingest-archive.js';
import { ingestHookAdvice, installIngestHook } from '../lib/ingest-hook.js';
import { assertGameName } from '../lib/user-name.js';
import { resolveUserPath } from '../lib/user-path.js';
import { gitOutput } from '../lib/git-output.js';
import { boardsmithInstallKind, boardsmithPackageRoot } from '../lib/boardsmith-version.js';
import { hasLocalInstall, installLocalSkills } from './skills-command.js';

export interface InitOptions {
  // A flag on init, not a separate step: sessions always run init but skipped every separate archive step tried.
  rulebook?: string;
  edition?: string;
  additionalSource?: string[];
  withoutRulebook?: boolean;
  intoExisting?: boolean;
  // A flag, not a prompt: init mostly runs from subagents and CI with no TTY, where a prompt hangs or needs a silent default.
  realtime?: boolean;
}

interface ProjectScaffold {
  config(name: string): ProjectConfig;
  sources(config: ProjectConfig): GeneratedFile[];
  printNextSteps(firstSteps: string[]): void;
}

// What a scaffold says first: the steps into the project, then boardsmith dev.
function devFirst(firstSteps: readonly string[]): string {
  return `\n${styleText('cyan', 'Next steps:')}\n\n${firstSteps.map((step) => `  ${step}`).join('\n')}\n  boardsmith dev\n`;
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

  sources: (config) => realtimeScaffoldFiles(config.displayName),

  printNextSteps: (firstSteps) => {
    console.log(`${devFirst(firstSteps)}
${styleText('dim', 'Open the address it prints in one browser tab per seat: each tab takes the lowest free seat.')}

${styleText('cyan', 'Everything else runs through the same CLI:')}

  ${styleText('dim', 'boardsmith test')}      ${styleText('dim', "- run your game's tests")}
  ${styleText('dim', 'boardsmith smoke')}     ${styleText('dim', '- press the controls in two browser pages and check both hold the result')}
  ${styleText('dim', 'boardsmith validate')}  ${styleText('dim', '- run pre-publish checks')}
  ${styleText('dim', 'boardsmith --help')}    ${styleText('dim', '- see every command')}
`);
  },
};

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

  printNextSteps: (firstSteps) => {
    console.log(`${devFirst(firstSteps)}
${styleText('dim', 'Open the address it prints: each browser tab picks its seat, and saving the rules replays the moves so far.')}

${styleText('cyan', 'The game is src/rules/index.ts. Three commands take it to players:')}

  ${styleText('dim', 'boardsmith dev')}       ${styleText('dim', '- play it, a seat per tab')}
  ${styleText('dim', 'boardsmith test')}      ${styleText('dim', "- run its tests and the engine's checks of every game")}
  ${styleText('dim', 'boardsmith publish')}   ${styleText('dim', '- publish it (after `boardsmith verify`)')}
`);
  },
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
    if (own !== undefined && !own.includes('@AGENTS.md')) await appendFile(claudeMd, `${own.endsWith('\n') ? '' : '\n'}\n@AGENTS.md\n`);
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

function assertRulebookDecision(name: string, options: InitOptions): void {
  // --without-rulebook, not --no-rulebook: Commander reads --no-X as negating --rulebook instead of its own field.
  if (!options.rulebook && !options.withoutRulebook) {
    throw new Error(
      'init requires an explicit rulebook decision.\n' +
        '\nPass one of:\n' +
        `  --rulebook <path>   archive that source rulebook into ${name}/ and write\n` +
        '                      rulebook/INDEX.md provenance (edition via --edition)\n' +
        '  --without-rulebook  no rulebook exists; the structured interview will supply\n' +
        '                      the rulebook/ content instead\n' +
        '\nExample:\n' +
        `  boardsmith init ${name} --rulebook ~/path/to/rules.pdf`,
    );
  }

  if (options.additionalSource?.length && !options.rulebook) {
    throw new Error(
      '--additional-source needs --rulebook: it records a document alongside the primary rulebook.\n' +
        `Pass the rulebook too, e.g. boardsmith init ${name} --rulebook ~/path/to/rules.md --additional-source ~/path/to/reference.md`,
    );
  }
}

export async function initCommand(name: string, cwd: string, options: InitOptions = {}): Promise<void> {
  // Before anything is created or interpolated: name is the directory, package, identifier and class prefix at once (#240).
  assertGameName(name);

  // The game links to the BoardSmith running init (#849), and npm clears its _npx cache (#1007).
  const boardsmithRoot = boardsmithPackageRoot();
  if (boardsmithInstallKind(boardsmithRoot) === 'npx-cache') {
    throw new Error(
      `This BoardSmith is running from npm's _npx cache (${boardsmithRoot}), which npm clears, and the new game would ` +
        'link to it. Install BoardSmith, or clone it and run `npm link` in the clone, then run `boardsmith init` again.',
    );
  }

  assertRulebookDecision(name, options);

  const scaffold = options.realtime ? REALTIME_SCAFFOLD : TABLE_SCAFFOLD;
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
  const files = [
    ...generateScaffoldFiles(config, projectPath),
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
