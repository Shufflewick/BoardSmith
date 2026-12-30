import { Command } from 'commander';
import { readBoardsmithVersion } from './lib/boardsmith-version.js';
import { initCommand, type InitOptions } from './commands/init.js';
import { devCommand } from './commands/dev.js';
import { buildCommand } from './commands/build.js';
import { testCommand } from './commands/test.js';
import { typecheckCommand } from './commands/typecheck.js';
import { validateCommand } from './commands/validate.js';
import { publishCommand } from './commands/publish.js';
import { lintCommand } from './commands/lint.js';
import { contractCommand } from './commands/contract.js';
import { type SkillsTarget, userHomeTarget } from './commands/role-agent-files.js';
import { installSkillsCommand, uninstallSkillsCommand } from './commands/skills-command.js';
import { verifyCommand } from './commands/verify.js';
import { mutateCommand } from './commands/mutate.js';
import { installBrowserCommand, smokeCommand } from './commands/smoke.js';
import { packCommand } from './commands/pack.js';
import { releaseCommand } from './commands/release.js';
import { deploySiteCommand, serveSiteCommand } from './commands/site.js';
import { catalogueCommand } from './commands/catalogue.js';

function skillsTarget(options: { local?: boolean }): SkillsTarget {
  return options.local ? { kind: 'project', dir: process.cwd() } : userHomeTarget();
}

export function createProgram(): Command {
  const program = new Command();

  program
    .name('boardsmith')
    .description('BoardSmith CLI - Build and run board games')
    .version(readBoardsmithVersion())
    // Options stop at a subcommand, so a subcommand can reuse a parent's option name and still receive it (#348).
    .enablePositionalOptions()
    // A stray word is an error, so a hint naming a command that does not exist cannot pass as another one (#1870).
    .allowExcessArguments(false);

  program
    .command('init <name>')
    .description('Create a new BoardSmith game project: a table game written with @boardsmith/engine/stepped, one rules file played with dev, test and publish')
    .option('--rulebook <path>', 'Archive this source rulebook into the new project and write rulebook/INDEX.md provenance')
    .option('--edition <edition>', 'Edition string as stated in the rulebook (used with --rulebook)')
    .option('--additional-source <paths...>', 'Also archive these documents the rules incorporate (a companion reference, a card list), each with its own hash (used with --rulebook)')
    .option('--without-rulebook', 'Explicitly declare no rulebook exists (the interview path supplies rulebook/ content)')
    .option('--into-existing', 'Scaffold into the git repository you run this from instead of creating <name>/ (refuses to overwrite any file)')
    .option('--realtime', 'Scaffold a real-time game (a step function every browser runs, keyboard and touch controls) instead of a table game')
    .action((name: string, options: InitOptions) => initCommand(name, process.cwd(), options));

  program
    .command('dev')
    .description('Start local development server')
    .option('-p, --port <port>', 'Dev host server port', '5173')
    .option('--host <host>', 'Host to bind the server to (default: 127.0.0.1, local-only; pass 0.0.0.0 or --lan to serve to your whole network; cannot be combined with --lan)')
    .option('--lan', 'Shorthand for --host 0.0.0.0 -- serves to your whole network (cannot be combined with --host)')
    .option('--players <count>', 'Initial number of players (default: the fewest the game takes)')
    .option('--lobby', 'A real-time game only: wait for the host to start a match after players check in')
    .option('--bot <players...>', 'Seats the game\'s bot plays (e.g., --bot 1 or --bot 2 4)')
    .option('--tutorial', "Open the game's tutorial page alone, at the fewest seats the game takes")
    .option('--no-open', 'Do not auto-launch a browser tab (use when driving the dev host from a script/CI, so an uncontrolled tab does not claim seat 1)')
    .option('--no-watch', 'Do not watch the project\'s files: an edit reaches neither the page nor the rules until a restart (boardsmith smoke serves its copy this way)')
    .option('--reset', 'Forget what a campaign carried from one sitting to the next, so the next sitting is its first. Never happens on shutdown.')
    .action(devCommand);

  program
    .command('test [patterns...]')
    .description('Run this workspace\'s tests (the game\'s, or BoardSmith\'s own after a type check)')
    .option('-w, --watch', 'Watch mode - re-run tests on changes')
    .option('--coverage', 'Generate coverage report')
    .option('--browser', "BoardSmith's own repository only: run the browser regressions (scripts/*-browser.mjs) in Chromium instead of the default suite, without the type check the default run does first")
    .option('--sims', "Run only this game's sims (*.sim.test.ts: random-game sims, whole matches, bot games, pace and budget runs), which every other run leaves out")
    .option('--changed <base>', 'Run only the unit tests related to what changed since the merge base with <base>, never sims; a change with none fails if it edited a file under src/ that is not a sim, and otherwise passes saying why each file needs no test')
    .action(testCommand);

  program
    .command('typecheck')
    .description("Type-check this workspace's tsconfig.json with vue-tsc (BoardSmith's own tests run it first)")
    .action(typecheckCommand);

  program
    .command('build')
    .description('Build this workspace for distribution (a game bundle, or BoardSmith\'s CLI)')
    .option('-o, --out-dir <dir>', 'Output directory, emptied before each build', 'dist')
    .action(buildCommand);

  program
    .command('pack')
    .description('Create a tarball of the BoardSmith package for local installation')
    .option('-o, --out-dir <dir>', 'Output directory for tarballs', '.boardsmith/tarballs')
    .action(packCommand);

  program
    .command('release')
    .description("BoardSmith's own repository only: build this version of the package and, with the release key its owner pastes, release it on boardsmith.dev for good")
    .option('--to <folder>', 'Release to this folder instead, for a private copy of the site (no key needed)')
    .action(releaseCommand);

  const siteCmd = program
    .command('site')
    .description("BoardSmith's own repository only: boardsmith.dev, which is its home page, the docs and the npm registry");

  siteCmd
    .command('serve')
    .description('Build the site and serve a private copy of it on this machine')
    .option('-p, --port <port>', 'Port to serve it on', '4280')
    .option('--releases <folder>', 'The folder of releases its registry serves (from boardsmith release --to)', '.boardsmith/releases')
    .action(serveSiteCommand);

  siteCmd
    .command('deploy')
    .description('Make the site public, once its owner has typed its name at a terminal')
    .action(deploySiteCommand);

  program
    .command('validate')
    .description('Validate game before publishing')
    .action(validateCommand);

  program
    .command('verify')
    .description(
      'Run the full test suite, typecheck, build, validate and a check that every verb is ' +
        'dispatched through the engine by a test, side by side, and record the result for this commit, with the bundle build made for publish; --check says whether HEAD has a passing result',
    )
    .option('--base <git-ref>', 'Where the change started, so a failing test is named as in a file it changed or not: its merge base with HEAD is the base (default: the main branch)')
    .option(
      '--chunk <slug>',
      "Fast checks for a chunk: only the test files it added or changed since the commit before its first chunk-<slug>/ " +
        "commit, and typecheck; with --check, accept only that chunk's result",
    )
    .option('--check', 'Run nothing: exit 0 only when HEAD, on a clean tree, has a passing result')
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .action((options: { base?: string; chunk?: string; check?: boolean; project?: string }) => verifyCommand(options));

  program
    .command('mutate')
    .description(
      'Break 3 sampled code lines under src/ changed since the merge base with --base, one at a time, and run the unit ' +
        'tests that import the changed files against each: fail when no test notices one, or no test imports its file',
    )
    .requiredOption('--base <git-ref>', 'Where the change started: its merge base with HEAD is the base, e.g. main')
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .action((options: { base: string; project?: string }) => mutateCommand(options));

  program
    .command('smoke')
    .description(
      "Serve a real-time game with boardsmith dev from a fresh start and run tests/browser/smoke.spec.ts in Chromium: " +
        'press every control in two pages and fail unless both hold the same result',
    )
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .action(smokeCommand);

  program
    .command('install-browser')
    .description("Download the Chromium build this project's Playwright drives, for the smoke test (run it in the project's folder, once per Playwright version)")
    .action(installBrowserCommand);

  program
    .command('lint')
    .description('Run every lint check this workspace configures (ESLint, Stylelint, BoardSmith pitfalls)')
    .option('--fix', 'Auto-fix what the underlying linters can fix')
    .action(lintCommand);

  program
    .command('contract')
    .description("Check (or record) the engine contract: the engine revision, the real-time protocol, the page format and the rules wire")
    .option('--update', 'Record a new engine revision')
    .option('--summary <text>', 'One sentence for game authors (required with --update)')
    .option(
      '--record-realtime',
      "Record the real-time protocol's fingerprint under REALTIME_PROTOCOL_VERSION, after raising it for a change to what a real-time page and its relay exchange",
    )
    .option(
      '--record-page-format',
      "Record the page format's fingerprint under PAGE_FORMAT_VERSION, after raising it for a change to what a game page and its host send each other",
    )
    .option(
      '--record-rules-wire',
      'Record the next version of the wire a rules bundle exports, after adding a member to RulesWire (src/stepped/wire.ts)',
    )
    .option(
      '--since <commit>',
      'Also fail when a real-time protocol or page format fingerprint, or a rules wire version, recorded at <commit> was rewritten (a step of verify)',
    )
    .action(contractCommand);

  program
    .command('catalogue')
    .description("Validate each catalogue game's main, or its branch named as this checkout's branch, against this BoardSmith checkout")
    .option('--catalogue <folder>', 'The folder holding the game checkouts (default: ~/BoardSmithGames)')
    .option('--skip <game=reason...>', 'Leave a game out, with the reason (an issue) the report lists')
    .option('--time-limit <minutes>', "Stop and fail a game whose validate runs longer than this (default: 5)")
    .action(catalogueCommand);

  program
    .command('publish')
    .description('Publish game to shufflewick.pub')
    .option('--api-key <key>', 'API key (saved for future use)')
    .option('--publisher <slug>', 'Publisher slug that owns this game (required for a new game)')
    .option('--dry-run', 'Show what would be published without uploading')
    .option('--dev', 'Publish to the local dev platform (http://localhost:3006)')
    .option('--prod', 'Publish to the LIVE platform (shufflewick.pub) -- required, there is no default target')
    .action(publishCommand);

  const skillsCmd = program
    .command('skills')
    .description('Install or remove the BoardSmith bs- skills and role agents for Claude Code, Codex and Antigravity');

  skillsCmd
    .command('install')
    .description('Install the bs- skills and role agents')
    .option('--force', 'Overwrite existing skills')
    .option('--local', 'Install to current project instead of globally')
    .action((options: { force?: boolean; local?: boolean }) => installSkillsCommand(skillsTarget(options), { force: options.force }));

  skillsCmd
    .command('uninstall')
    .description('Remove the bs- skills and role agents')
    .option('--local', 'Uninstall from current project instead of globally')
    .action((options: { local?: boolean }) => uninstallSkillsCommand(skillsTarget(options)));

  return program;
}

// parseAsync awaits async actions, so a thrown error is printed here as one line instead of a stack trace with internal paths.
export async function runCli(): Promise<void> {
  try {
    await createProgram().parseAsync();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
