import { Command, Option } from 'commander';
import { readBoardsmithVersion } from './lib/boardsmith-version.js';
import { initCommand } from './commands/init.js';
import { addUiCommand } from './commands/add-ui.js';
import { devCommand } from './commands/dev.js';
import { buildCommand } from './commands/build.js';
import { testCommand } from './commands/test.js';
import { typecheckCommand } from './commands/typecheck.js';
import { validateCommand } from './commands/validate.js';
import { publishCommand } from './commands/publish.js';
import { lintCommand } from './commands/lint.js';
import { auditCommand } from './commands/audit.js';
import { contractCommand } from './commands/contract.js';
import { simulateCommand } from './commands/simulate.js';
import { installClaudeCommand, uninstallClaudeCommand } from './commands/install-claude-command.js';
import { verifyCommand } from './commands/verify.js';
import { mutateCommand } from './commands/mutate.js';
import { installBrowserCommand, smokeCommand } from './commands/smoke.js';
import { evolveBotWeightsCommand } from './commands/evolve-bot-weights.js';
import { botStrengthCommand } from './commands/bot-strength.js';
import { packCommand } from './commands/pack.js';
import { catalogueCommand } from './commands/catalogue.js';
import { runOpCommand } from './commands/run-op.js';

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
    .description('Create a new BoardSmith game project')
    .option('--rulebook <path>', 'Archive this source rulebook into the new project and write rulebook/INDEX.md provenance')
    .option('--edition <edition>', 'Edition string as stated in the rulebook (used with --rulebook)')
    .option('--additional-source <paths...>', 'Also archive these documents the rules incorporate (a companion reference, a card list), each with its own hash (used with --rulebook)')
    .option('--without-rulebook', 'Explicitly declare no rulebook exists (the interview path supplies rulebook/ content)')
    .option('--world', 'Scaffold a persistent world (named partitions, a clock, no turn order) instead of a table game')
    .option('--into-existing', 'Scaffold into the git repository you run this from instead of creating <name>/ (refuses to overwrite any file)')
    .option('--sim', 'Scaffold a table game with no UI yet, to balance with `boardsmith simulate` first; `boardsmith add-ui` adds the UI later')
    .option('--realtime', 'Scaffold a real-time game (a step function every browser runs, keyboard and touch controls) instead of a table game')
    .option('--next', 'Scaffold a table game written with boardsmith/next: one rules file, played with dev, test and publish')
    .action(initCommand);

  program
    .command('add-ui')
    .description('Add the UI to a game started with `boardsmith init --sim` (refuses if any UI file already exists)')
    .action(addUiCommand);

  program
    .command('dev')
    .description('Start local development server')
    .option('-p, --port <port>', 'Dev host server port', '5173')
    .option('--host <host>', 'Host to bind the server to (default: 127.0.0.1, local-only; pass 0.0.0.0 or --lan to serve to your whole network; cannot be combined with --lan)')
    .option('--lan', 'Shorthand for --host 0.0.0.0 -- serves to your whole network (cannot be combined with --host)')
    .option('--players <count>', 'Initial number of players (default: the game\'s minPlayers, or seats.min for a real-time game)')
    .option('--lobby', 'Wait for the host to start a multiplayer table after players check in')
    .option('--bot <players...>', 'Player positions to be bot (e.g., --bot 1 or --bot 2 4)')
    .option('--bot-level <level>', 'Bot difficulty: easy, medium, hard, or an explicit iteration count (default: medium, or the level a --preset gives a seat)')
    .option('--game-option <kv...>', 'Select a declared game option as key=value (repeatable, e.g. --game-option difficulty=hard rounds=5)')
    .option('--preset <name>', 'Apply a declared preset: its game option values and, if it declares players, each seat\'s colour, bot and player options')
    .option('--debug', 'Keep the Debug panel and debug tools on with several people seated (they can read every seat\'s moves, rewind and edit decks). Without it, debugging is on only while one person holds every human seat.')
    .option('--lock-teaching', 'Disable the bot-vs-bot demo and tutorial (action help stays enabled)')
    .option('--tutorial [lesson]', 'Create every game in tutorial mode: the game\'s tutorial (or, for a course of lessons, the lesson named) runs for its learner seat, the game\'s bot plays every other seat, and the game ends with the tutorial. For a game written with boardsmith/next, opens the tutorial page alone, which takes no lesson')
    .option('--seed <file>', 'Seed the initial game state from a recorded GameStateSnapshot JSON file instead of a fresh start (FEAT-01)')
    .option('--no-open', 'Do not auto-launch a browser tab (use when driving the dev host from a script/CI, so an uncontrolled tab does not claim seat 1)')
    .option('--no-watch', 'Do not watch the project\'s files: an edit reaches neither the page nor the rules until a restart (boardsmith smoke serves its copy this way)')
    .option('--reset', 'Delete this persistent world\'s local store (partitions, schedule and roster) and start it again from genesis, or, for a boardsmith/next campaign, forget what its sittings carried. Never happens on shutdown -- a world is only erased by asking.')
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
    .command('run-op <request>')
    .description("Rerun one table op request the platform sent (saved as JSON) against a rules bundle, and report how long restoring, applying and serializing took")
    .option('--rules <file>', 'The table rules bundle to run it on', 'dist/rules/rules.js')
    .action(runOpCommand);

  program
    .command('pack')
    .description('Create a tarball of the boardsmith package for local installation')
    .option('-o, --out-dir <dir>', 'Output directory for tarballs', '.boardsmith/tarballs')
    .action(packCommand);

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
      "Serve the game with boardsmith dev from a fresh start and run tests/browser/smoke.spec.ts in Chromium: seat a " +
        'player, take every offered action, press every board control, and fail on any error',
    )
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--seed <seeds...>', "Deal from these seeds instead of the spec's, to walk a deal again (a table only)")
    .option('--players <count>', "How many players sit at each --seed deal (default: the game's minPlayers)")
    .option('--game-option <kv...>', 'Deal each --seed deal with a declared game option as key=value (repeatable, e.g. --game-option tower=tar)')
    .option('--steps <count>', "How many steps the walk takes on each --seed deal (default: the spec's steps)")
    .action(smokeCommand);

  program
    .command('install-browser')
    .description("Download the Chromium build this BoardSmith's Playwright drives, for the smoke test (one time per machine)")
    .action(installBrowserCommand);

  program
    .command('lint')
    .description('Run every lint check this workspace configures (ESLint, Stylelint, BoardSmith pitfalls)')
    .option('--fix', 'Auto-fix what the underlying linters can fix')
    .action(lintCommand);

  program
    .command('audit')
    .description("Audit what this branch changed (fallow), plus duplication and baseline drift")
    .option('--changes', 'Run only the changed-files audit (fallow, baseline-aware)')
    .option('--duplication', 'Run only the Vue template and style duplication check (jscpd, against .jscpd-accepted.json)')
    .option('--health-baseline', 'Run only the health-baseline drift check')
    .option(
      '--dupes-baseline',
      'Run only the duplication-baseline check — content, then addresses, re-addressing what matches',
    )
    .option('--since <ref>', "Diff against this git ref instead of fallow's detected base branch")
    .option('--backlog', "Report the whole repository's dead code instead — informational, never a gate")
    .option(
      '--sweep',
      "Sweep the whole repository for duplicate exports no baseline accepts — files tickets, never gates",
    )
    .option('--file-issue', 'Open a GitHub issue for each finding --sweep reports, one per finding, once')
    .option(
      '--rekey-dupes',
      "Record this tree's duplication from scratch, or drop accepted entries whose duplication is gone, in both duplication records — refuses on any unaccepted duplication",
    )
    .action(auditCommand);

  program
    .command('contract')
    .description("Check (or record) the engine contract: a world's stored format, the platform protocol, the real-time protocol and the rules wire")
    .option('--update', 'Record a new engine revision, with the current world storage format')
    .option('--summary <text>', 'One sentence for game authors, or for the platform team with --bump-protocol (required with --update and --bump-protocol)')
    .option(
      '--regenerate-format',
      'Rewrite the committed world-format corpus — a deliberate format break that strands every world holding the old bytes on the bundle it has',
    )
    .option(
      '--bump-protocol',
      'Record a new platform protocol version after a change to what crosses the wire between a game bundle and the platform (needs --summary)',
    )
    .option(
      '--record-realtime',
      "Record the real-time protocol's fingerprint under REALTIME_PROTOCOL_VERSION, after raising it for a change to what a real-time page and its relay exchange",
    )
    .option(
      '--record-rules-wire',
      'Record the next version of the wire a new-model rules bundle exports, after adding a member to RulesWire (src/next/wire.ts)',
    )
    .option(
      '--since <commit>',
      'Also fail when a platform protocol version, a real-time protocol fingerprint or a rules wire version recorded at <commit> was rewritten (a step of verify)',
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
    .command('simulate')
    .description("Play seeded headless games and report, per player count, win share, ties, game length, scores and the game's own metrics")
    .option('--games <count>', 'Games per player count', '10')
    .option('--seed <seed>', 'Base seed (per-game seeds derived and recorded in output)')
    .addOption(
      new Option('--replay <game seed>', "Play one game again by its own seed, as a failing game's Replay line prints it")
        .conflicts(['games', 'seed', 'jobs']),
    )
    .option('--players <counts>', 'Player counts, comma-separated (e.g. 2,4,6); every count the game declares when omitted')
    .option('--policy <spec...>', 'Who plays the seats: a name for every seat (e.g. --policy greedy) or seat=name for one (e.g. --policy 2=random). Names: random, mcts:<level> (easy, medium, hard or an iteration count), or a policy src/sim/index.ts exports. Default: random')
    .option('--game-option <kv...>', 'Select a declared game option as key=value (repeatable, e.g. --game-option difficulty=hard) so option-gated configurations are simulated too')
    .option('--compare <dimension=values...>', 'Play variants side by side on the same seeds: policy=random,greedy, a declared game option (e.g. hand=5,7), or a data file the rules import and the files to play in its place (e.g. src/rules/data/loot.csv=data/loot-75.csv,data/loot-85.csv). The first value is the base. Repeat for every combination, at most 12')
    .option('--jobs <n>', 'Worker threads to play games on (default: every core); 1 plays in this process')
    .addOption(new Option('--json', 'Output the run, the unfinished games and the report as JSON').conflicts('csv'))
    .option('--csv', 'Output the report as CSV, one statistic per row: variant,players,section,metric,key,stat,value')
    .action(simulateCommand);

  program
    .command('bot-strength')
    .description("Play the bot in each seat against weaker play on the same seeds, and fail unless it wins more than a seat of that play would")
    .option('--bot <policy>', 'The policy measured: mcts:<level> (easy, medium, hard or an iteration count) or a policy src/sim/index.ts exports (default: mcts:medium)')
    .option('--against <policy>', 'What every other seat plays: random, mcts:<level>, or a policy src/sim/index.ts exports (default: random)')
    .option('--games <count>', 'Games per seat at each player count (default: 20)')
    .option('--players <counts>', 'Player counts, comma-separated; every count the game declares when omitted')
    .option('--seed <seed>', 'Base seed, to run the same games again (default: a fresh seed each run)')
    .option('--jobs <n>', 'Worker threads to play games on (default: every core); 1 plays in this process')
    .action(botStrengthCommand);

  program
    .command('evolve-bot-weights')
    .description('Optimize bot weights through evolutionary self-play (requires existing bot.ts)')
    .option('--generations <count>', 'Evolution generations (default: 5)')
    .option('--population <count>', 'Population size per generation (default: 20)')
    .option('-m, --mcts <iterations>', 'MCTS iterations for benchmarking (default: 100)')
    .option('--workers <count>', 'Number of worker threads (default: CPU cores - 1)')
    .option('--seed <seed>', 'Seed for a reproducible run: the same seed and settings give the same weights on any worker count, and each search runs its full MCTS iterations with no time limit (default: a fresh seed each run)')
    .option('-v, --verbose', 'Show detailed progress')
    .action(evolveBotWeightsCommand);

  program
    .command('publish')
    .description('Publish game to shufflewick.pub')
    .option('--api-key <key>', 'API key (saved for future use)')
    .option('--publisher <slug>', 'Publisher slug that owns this game (required for a new game)')
    .option('--dry-run', 'Show what would be published without uploading')
    .option('--dev', 'Publish to the local dev platform (http://localhost:3006)')
    .option('--prod', 'Publish to the LIVE platform (shufflewick.pub) -- required, there is no default target')
    .action(publishCommand);

  // Positional options here too, or `claude uninstall --local` hands --local to `claude` and uninstalls globally (#348).
  const claudeCmd = program
    .command('claude')
    .description('Install BoardSmith bs- skills for Claude Code')
    .option('--force', 'Overwrite existing skills')
    .option('--local', 'Install to current project instead of globally')
    .enablePositionalOptions()
    .action(installClaudeCommand);

  claudeCmd
    .command('uninstall')
    .description('Remove BoardSmith bs- skills')
    .option('--local', 'Uninstall from current project instead of globally')
    .action(uninstallClaudeCommand);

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
