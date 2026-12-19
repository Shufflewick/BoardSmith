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
import { harnessIngestCommand } from './commands/harness-ingest.js';
import { ingestSliceSourceCommand } from './commands/rulebook-sources.js';
import { simulateCommand } from './commands/simulate.js';
import { installClaudeCommand, uninstallClaudeCommand } from './commands/install-claude-command.js';
import {
  ingestArchiveCommand,
  ingestGapsCommand,
} from './commands/ingest-archive.js';
import { ingestCheckCommand } from './commands/ingest-check.js';
import { chunkCheckCommand, chunkProvenanceStatusCommand } from './commands/chunk-provenance.js';
import { testStepCheckCommand } from './commands/test-step-check.js';
import { claimQuoteCheckCommand } from './commands/claim-quotes.js';
import { constraintCheckCommand } from './commands/constraint-check.js';
import { chunkReopenCommand, chunkSignoffCommand, chunkWaiverCommand } from './commands/chunk-signoff.js';
import { fixSignoffCommand } from './commands/fix-signoff.js';
import { chunkGateTransitionCommand } from './commands/chunk-gate-transition.js';
import { traceCheckCommand } from './commands/trace-check.js';
import { driftCheckCommand } from './commands/drift-check.js';
import { ledgerCheckCommand } from './commands/ledger-check.js';
import { parallelCheckCommand } from './commands/parallel-check.js';
import { nextChunkCommand } from './commands/next-chunk.js';
import { chunkMergeCommand } from './commands/chunk-merge.js';
import {
  verifyRunInitCommand,
  verifyRunRecordCommand,
  verifyRunStatusCommand,
} from './commands/verify-run.js';
import {
  verifyClassifyPairsCommand,
  verifyClassifyRecordCommand,
  verifyClassifyStatusCommand,
} from './commands/verify-classify.js';
import {
  verifyImpactGateCommand,
  verifyImpactAdjudicateCommand,
  verifyImpactApplyCommand,
  verifyImpactStatusCommand,
} from './commands/verify-impact.js';
import {
  verifyRulingRecheckCommand,
  verifyRulingRecordCommand,
} from './commands/verify-ruling-recheck.js';
import {
  verifyRepairCloseCommand,
  verifyRepairRoundCommand,
  verifyRepairStatusCommand,
} from './commands/verify-repair.js';
import {
  verifyDeriveCheckCommand,
  verifyDeriveRecordCommand,
} from './commands/verify-derive-check.js';
import {
  verifyExampleReplayCommand,
  verifyExampleRecordCommand,
  verifyExampleTranslateCommand,
} from './commands/verify-example-replay.js';
import { verifySourceFreeCheckCommand } from './commands/verify-source-free.js';
import { verifyCloseRecordCommand } from './commands/verify-close-record.js';
import { verifyCommand } from './commands/verify.js';
import { mutateCommand } from './commands/mutate.js';
import { installBrowserCommand, smokeCommand } from './commands/smoke.js';
import { reviewGateCommand } from './commands/review-gate.js';
import { agentCommand } from './commands/agent.js';
import { verifyExampleEmitCommand } from './commands/example-test-emit.js';
import { verifyExampleRunCommand } from './commands/example-test-run.js';
import { evolveBotWeightsCommand } from './commands/evolve-bot-weights.js';
import { botStrengthCommand } from './commands/bot-strength.js';
import { packCommand } from './commands/pack.js';
import { doctorCommand } from './commands/doctor.js';
import { catalogueCommand } from './commands/catalogue.js';
import { runOpCommand } from './commands/run-op.js';

function discardResult<A extends unknown[]>(command: (...args: A) => Promise<unknown>) {
  return async (...args: A): Promise<void> => {
    await command(...args);
  };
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
    .option('--reset', 'Delete this persistent world\'s local store (partitions, schedule and roster) and start it again from genesis. Never happens on shutdown -- a world is only erased by asking.')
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
    .command('review-gate <slug>')
    .description(
      "Refuse a model review of a chunk's work unless `boardsmith verify --chunk <slug>` passed for this commit; " +
        'when open, print the review level and the verify brief every review prompt carries',
    )
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .action((slug: string, options: { project?: string }) => reviewGateCommand(slug, options));

  program
    .command('agent <role>')
    .description(
      'Print the agent type to dispatch a role (mechanical, bounded, judgement, review, second-opinion) as: the one boardsmith.json "agents" maps it to, else bs-<role>',
    )
    .option('--escalate', 'The step failed twice at this role: print the next role up and its agent type, or say to ask the designer')
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .action((role: string, options: { escalate?: boolean; project?: string }) => agentCommand(role, options));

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

  program
    .command('ingest-archive <rulebook>')
    .description('Archive a source rulebook, hash it, and write rulebook/INDEX.md provenance header')
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--edition <edition>', 'Edition string as stated in the rulebook')
    .option('--additional-source <paths...>', 'Also archive these documents the rules incorporate (a companion reference, a card list), each with its own hash')
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(ingestArchiveCommand);

  program
    .command('ingest-gaps')
    .description('Relabel presentation-only Derived lines, then fill Open Rules Gaps from the slices')
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--json', 'Emit JSON instead of human-readable output')
    .option('--print-changed', 'Print only the paths of the files it changed, each followed by a NUL byte')
    .action(discardResult(ingestGapsCommand));

  program
    .command('ingest-check')
    .description('Repair ingest synthesis (gaps, Derived/Visual, worked examples whose slice line moved) and exit non-zero if it was stale')
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(ingestCheckCommand);

  program
    .command('ingest-slice-source <document> <slices...>')
    .description('Record in each slice which archived document it was transcribed from (a rulebook/source/ path INDEX.md records)')
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(async (document: string, slices: string[], options) => {
      await ingestSliceSourceCommand(document, slices, options);
    });

  program
    .command('chunk-check <slug>')
    .description("Record or repair a chunk's Verified Against provenance block, and exit non-zero if it was stale; refuse a CHUNK.md with a section written twice or a heading or checklist line inside a comment")
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(chunkCheckCommand);

  program
    .command('test-step-check <slug>')
    .description(
      "Check that a chunk's tests can fail: Spec Manifest claims have tests, new verbs are dispatched through the engine, and mutating the chunk's code breaks every test",
    )
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(testStepCheckCommand);

  program
    .command('claim-quote-check <slug>')
    .description("Refuse a chunk's Interpretation claims that carry no exact source quote, or whose quote is not at its cited location")
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--json', 'Emit JSON (the quotes and their sources, without the claim text) instead of human-readable output')
    .action(claimQuoteCheckCommand);

  program
    .command('constraint-check [slug]')
    .description(
      'Refuse uncapped growing state, hard constraints missing from design/CONSTRAINTS.md, and a failing measurement test; with a slug, also that chunk\'s constraints review',
    )
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(constraintCheckCommand);

  program
    .command('chunk-signoff <slug>')
    .description(
      "Record who signed a built chunk off, when, and on what basis, and derive its verified Status from it",
    )
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--by <designer>', "The designer's name (with --observed)")
    .option('--observed <items>', 'Every Verified Checklist item the designer confirmed, e.g. 1,2,3')
    .option('--waiver <id>', 'A designer waiver from design/WAIVERS.md that names this chunk, e.g. W2')
    .option('--automated <evidence>', 'For a chunk with no designer playtest: the test and sim pass that stands in')
    .action(chunkSignoffCommand);

  program
    .command('fix-signoff')
    .description("Run affected chunks' own tests and a type check, and record the committed fix without reopening those chunks")
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--base <git-ref>', 'Commit before the fix (defaults to the merge base with main or master)')
    .action(fixSignoffCommand);

  program
    .command('chunk-reopen <slug>')
    .description('Send a verified chunk back to built for rework, voiding its sign-off')
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .requiredOption('--reason <text>', 'Why the chunk goes back for rework')
    .action(chunkReopenCommand);

  program
    .command('chunk-waiver')
    .description('Record a designer waiver of playtesting for the named chunks, until it expires')
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .requiredOption('--chunks <slugs>', 'Comma-separated chunk slugs the waiver covers, each one by name')
    .requiredOption('--by <designer>', "The designer's name")
    .requiredOption('--expires <date>', 'YYYY-MM-DD; the waiver ends after this day')
    .requiredOption('--reason <text>', 'Why the designer waived these chunks')
    .action(chunkWaiverCommand);

  program
    .command('chunk-gate-transition')
    .description(
      'Once per project: record the chunks verified before sign-offs and claim quotes were required, so both gates accept them',
    )
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .requiredOption('--by <designer>', "The designer's name")
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(chunkGateTransitionCommand);

  program
    .command('chunk-provenance-status')
    .description('Report per-chunk verification provenance and drift (read-only)')
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(discardResult(chunkProvenanceStatusCommand));

  program
    .command('doctor')
    .description("Check a game project's layout (design/ artifacts, stray scratch files) and its ingest pre-commit hook, and optionally repair them; a pre-commit hook BoardSmith did not write is left alone with a note")
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--fix', 'Move misplaced files into place and install a missing or outdated ingest hook, instead of only reporting them')
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(discardResult(doctorCommand));

  program
    .command('trace-check')
    .description('Report traceability gaps between Interpretation claims, rulings, and tests (read-only)')
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(discardResult(traceCheckCommand));

  program
    .command('ledger-check')
    .description('Check the design ledgers and the run log for numbering, supersession, status and timestamp errors, and that every script or capture a ledger or verified chunk cites is committed')
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(ledgerCheckCommand);

  program
    .command('parallel-check <slugs...>')
    .description('Decide whether these chunks may be built at the same time: no dependency between them and no rulebook section both cite')
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(parallelCheckCommand);

  program
    .command('next-chunk')
    .description('Name the chunks a run may build now: not verified, not waiting on the designer in RUN.md, and with everything they depend on verified')
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(nextChunkCommand);

  program
    .command('chunk-merge <slug>')
    .description(
      "Merge a chunk's branch into the main line, one merge at a time: allocate ledger numbers, re-run every tree-wide check, then the chunk's tests and typecheck, on the combined tree, and record cross-chunk references for the audit",
    )
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(chunkMergeCommand);

  program
    .command('drift-check')
    .description('Report chunks whose Build Manifest files changed since their verified commit (read-only)')
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(discardResult(driftCheckCommand));

  program
    .command('verify-run-init')
    .description("Allocate (or resume) a verify pass's non-destructive staging tree and RUN.md resume ledger")
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--run-id <id>', 'Resume an existing run instead of minting a fresh one')
    .option(
      '--ranges <json>',
      'JSON object of page ranges keyed by archived document, covering every document rulebook/INDEX.md records, ' +
        'e.g. \'{"rulebook/source/rules.pdf":["1-8","9-16"]}\' (decided once at first init; ignored when resuming an existing run)',
    )
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(async (options) => {
      let ranges: Record<string, string[]> | undefined;
      if (options.ranges !== undefined) {
        const example = '--ranges \'{"rulebook/source/rules.pdf":["1-8","9-16"]}\'';
        let parsed: unknown;
        try {
          parsed = JSON.parse(options.ranges);
        } catch {
          throw new Error(`--ranges must be valid JSON, e.g. ${example}`);
        }
        const isRangeMap =
          typeof parsed === 'object' &&
          parsed !== null &&
          !Array.isArray(parsed) &&
          Object.values(parsed).every((v) => Array.isArray(v) && v.every((r) => typeof r === 'string'));
        if (!isRangeMap) {
          throw new Error(
            `--ranges must map each archived document to its page ranges, e.g. ${example}`,
          );
        }
        ranges = parsed as Record<string, string[]>;
      }
      await verifyRunInitCommand({ ...options, ranges });
    });

  program
    .command('verify-run-record')
    .description(
      "Record a completed slice-unit, or a range-level marker, in a verify run's RUN.md ledger " +
        '(idempotent). Exactly one of --unit (with --slice), --complete-range, or --reset-range.',
    )
    .requiredOption('--run-id <id>', 'The run to record against')
    .option('--unit <unit-id>', 'The slice-unit id being recorded')
    .option('--slice <path>', "Path to the written slice, relative to the run's staging dir")
    .option('--range <range-id>', 'Tag this unit record with the manifest range it belongs to')
    .option('--complete-range <range-id>', 'Mark a manifest range as fully recorded')
    .option(
      '--reset-range <range-id>',
      'Supersede a partially-recorded range\'s prior units before redispatching it fresh',
    )
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(discardResult(verifyRunRecordCommand));

  program
    .command('verify-run-status')
    .description('Report which slice-units are recorded for a verify run (read-only, machine-readable)')
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--run-id <id>', 'Report on a specific run instead of the most recent')
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(discardResult(verifyRunStatusCommand));

  program
    .command('verify-classify-pairs')
    .description(
      "Enumerate a verify run's live/staged slice pairs with provenance and rule-bearing line " +
        'counts (read-only, machine-readable)',
    )
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--run-id <id>', 'Report on a specific run instead of the most recent')
    .option('--live-slice <path>', 'Restrict the report to pairs containing this rulebook/ slice')
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(discardResult(verifyClassifyPairsCommand));

  program
    .command('verify-classify-record')
    .description(
      'Record one classification verdict for a pair, atomically appended to the run\'s ledger ' +
        '(stale and provenance are derived, never supplied)',
    )
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .requiredOption('--run-id <id>', 'The run to record against')
    .requiredOption('--pair-id <id>', 'The pair id to classify (see verify-classify-pairs)')
    .option(
      '--label <value>',
      'cosmetic | sharper | contradictory — missing or unrecognized records "unclassified"',
    )
    .option('--evidence <text>', 'Free-prose evidence — nothing parses this')
    .option(
      '--quoted-pass1 <text>',
      'Verbatim quote from the live (pass-1) slice — required for sharper/contradictory',
    )
    .option(
      '--quoted-pass2 <text>',
      'Verbatim quote from the staged (pass-2) slice — required for sharper/contradictory',
    )
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(discardResult(verifyClassifyRecordCommand));

  program
    .command('verify-classify-status')
    .description(
      'Report which pairs still need classifying, summary counts, and per-chunk staleness ' +
        'verdicts (read-only, machine-readable)',
    )
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--run-id <id>', 'Report on a specific run instead of the most recent')
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(discardResult(verifyClassifyStatusCommand));

  program
    .command('verify-impact-gate')
    .description(
      'Report every contradictory verdict awaiting human adjudication, with both readings ' +
        'quoted side by side (read-only, machine-readable)',
    )
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--run-id <id>', 'Report on a specific run instead of the most recent')
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(discardResult(verifyImpactGateCommand));

  program
    .command('verify-impact-adjudicate')
    .description(
      "Record the human's resolution of one contradictory finding: append a RULINGS.md entry, " +
        'or record it UNADJUDICATED',
    )
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--run-id <id>', 'Report on a specific run instead of the most recent')
    .requiredOption('--pair-id <id>', 'The contradictory pair id to adjudicate (see the pending-adjudication report)')
    .requiredOption('--outcome <resolved|UNADJUDICATED>', 'The recorded adjudication outcome')
    .option('--decision <text>', "The human's decision, required for --outcome resolved")
    .option('--citation <text>', 'Citation interpreted or overridden, required for --outcome resolved')
    .option('--rationale <text>', 'Rationale, required for --outcome resolved')
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(discardResult(verifyImpactAdjudicateCommand));

  program
    .command('verify-impact-apply')
    .description(
      "Write the rules-staleness marker into every affected chunk's CHUNK.md then SKETCH.md, and " +
        "record the run's impact map (refuses while any pair is unclassified or any contradiction is " +
        'un-adjudicated)',
    )
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--run-id <id>', 'Report on a specific run instead of the most recent')
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(discardResult(verifyImpactApplyCommand));

  program
    .command('verify-impact-status')
    .description(
      "Report the run's impact map: which chunks are rules-stale, each one's line-level " +
        "attributions, and whether repair re-opens its playtest gate (read-only, machine-readable)",
    )
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--run-id <id>', 'Report on a specific run instead of the most recent')
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(discardResult(verifyImpactStatusCommand));

  program
    .command('verify-ruling-recheck')
    .description(
      "Re-check every RULINGS.md entry against the fresh staged transcription, reporting one of " +
        'four verdicts (still-needed / resolved-by-source / contradicted / undetermined) per ' +
        'non-superseded ruling (read-only, machine-readable)',
    )
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--run-id <id>', 'Report against a specific verify run instead of the most recent')
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(discardResult(verifyRulingRecheckCommand));

  program
    .command('verify-ruling-record')
    .description(
      "Record one dispatched ruling's re-check verdict, atomically upsert-appended into the run's " +
        'RULING-VERDICTS ledger (the ONLY write surface for CHECK-01)',
    )
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .requiredOption('--run-id <id>', 'The verify run this verdict was judged against')
    .requiredOption('--number <n>', 'The RULINGS.md entry number this verdict is for')
    .requiredOption(
      '--verdict <v>',
      'still-needed | resolved-by-source | contradicted | undetermined',
    )
    .requiredOption(
      '--reasoning <text>',
      "The judgment's reasoning — the artifact this check exists to produce",
    )
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(discardResult(verifyRulingRecordCommand));

  program
    .command('verify-repair')
    .description(
      "Report each rules-stale chunk's fresh staged slice paths and its next audit " +
        'round plan (read-only, machine-readable) — dispatching the audit lenses and the repair ' +
        'loop itself is verify/repair-dispatch.md\'s job, never this command\'s',
    )
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--run-id <id>', 'Report against a specific verify run instead of the most recent')
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(discardResult(verifyRepairStatusCommand));

  program
    .command('verify-repair-round')
    .description(
      "Open a stale chunk's next audit round for a verify run by writing its ### Audit Round heading " +
        "into CHUNK.md's Findings Ledger (a round still empty is reported, not written again), or " +
        "report triage and write nothing once the run's 3-round budget is spent",
    )
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--run-id <id>', 'Open the round for a specific verify run instead of the most recent')
    .requiredOption('--chunk <slug>', 'The stale chunk to open a round for')
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(discardResult(verifyRepairRoundCommand));

  program
    .command('verify-repair-close')
    .description(
      "Close a stale chunk's repair once its verify run's rounds are done: re-derive the repair gate " +
        "from the post-repair code, clear the rules-staleness marker in CHUNK.md and SKETCH.md, and " +
        "reopen the playtest gate (Status: built) when the code changed. Refuses, writing nothing, " +
        "when the gate cannot close",
    )
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--run-id <id>', 'Close against a specific verify run instead of the most recent')
    .requiredOption('--chunk <slug>', 'The stale chunk to close')
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(discardResult(verifyRepairCloseCommand));

  program
    .command('verify-derive-check')
    .description(
      'Enumerate every rule-bearing Derived line project-wide, join each to its recorded ' +
        'dual-enumeration verdict, and hand back the exact enumerator dispatch payload for every ' +
        'slice still pending (read-only, project-level, source-free, machine-readable, exits 0 ' +
        'unconditionally)',
    )
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(discardResult(verifyDeriveCheckCommand));

  program
    .command('verify-derive-record')
    .description(
      "Read one slice's two enumerator returns and its reconciler return, classify every " +
        "Derived line into one of CHECK-04's eight dual-enumeration verdicts, and atomically " +
        'upsert-append every classification into the project-level ledger (the ONLY write ' +
        'surface for CHECK-04)',
    )
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .requiredOption('--slice-path <path>', 'The rulebook/ slice the Derived lines live in')
    .requiredOption('--enumerator-a <file>', "Enumerator A's structured JSON return (the judgement role)")
    .requiredOption(
      '--enumerator-b <file>',
      "Enumerator B's structured JSON return (the second-opinion role)",
    )
    .requiredOption(
      '--reconciler <file>',
      "The reconciler's structured JSON return (the judgement role)",
    )
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(discardResult(verifyDeriveRecordCommand));

  program
    .command('verify-example-replay')
    .description(
      'Enumerate every live rulebook slice project-wide, join each to its recorded worked-example ' +
        'replay verdicts, and hand back the extraction dispatch payload for every slice still ' +
        'pending (read-only, project-level, source-free, machine-readable, exits 0 unconditionally)',
    )
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--json', 'Emit JSON instead of human-readable output')
    .option('--chunk <slug>', 'Scope the report to exactly one chunk\'s cited slices')
    .option(
      '--recheck-unexecutable',
      'Mark slices with previously unexecutable examples pending again so they can be re-evaluated',
    )
    .action(discardResult(verifyExampleReplayCommand));

  program
    .command('verify-example-record')
    .description(
      "Read one slice's extractor and translator returns and record each worked example in the " +
        'project-level ledger: example-inconsistent, unexecutable, or not-run with its translated ' +
        'test (verify-example-run later observes agrees/disagrees)',
    )
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .requiredOption('--slice-path <path>', 'The rulebook/ slice the worked examples live in')
    .requiredOption('--extraction <file>', "The extractor's return, { \"examples\": [...] }, unchanged")
    .requiredOption(
      '--translations <file>',
      'One JSON object mapping each exampleId verify-example-translate printed to that ' +
        "example's translator return, unchanged",
    )
    .option(
      '--chunk <slug>',
      'Chunk slug these verdicts were evaluated for, so later chunks re-evaluate unexecutable examples',
    )
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(discardResult(verifyExampleRecordCommand));

  program
    .command('verify-example-translate')
    .description(
      "Read one slice's extractor structured JSON return, assign every surviving example's " +
        'identity itself, and emit its translation dispatch payload built from the generated ' +
        "project's real exported API surface (read-only, writes nothing, exits 0 unconditionally)",
    )
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .requiredOption('--slice-path <path>', 'The rulebook/ slice the worked examples live in')
    .requiredOption('--extraction <file>', "The extractor's return, { \"examples\": [...] }, unchanged")
    .option(
      '--chunk <slug>',
      'Chunk slug to include chunk scope, cited sections, and deferred later chunks in each translation payload',
    )
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(discardResult(verifyExampleTranslateCommand));

  // No scope-declaring flag, ever: one would let a project that has source claim a reduced pass and still look verified.
  program
    .command('verify-source-free-check')
    .description(
      "Report a project's verification mode (full or source-free), its reduced scope and reason " +
        'when reduced, and every designer-facing defect class that goes unchecked as a result ' +
        '(read-only, source-free by construction, machine-readable, exits 0 unconditionally)',
    )
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(discardResult(verifySourceFreeCheckCommand));

  program
    .command('verify-close-record')
    .description(
      "Durably record a verify pass's `## Verified Against` provenance for exactly the chunks it " +
        'evaluated, through the same fenced writer chunk-check uses (never a gate — exits 0 even ' +
        'when an individual chunk fails, reporting the failure loudly instead)',
    )
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .option(
      '--run <run-id>',
      "The staging run whose impact-record affected slugs to include (optional — absent in " +
        'source-free mode, where no run ledger exists)',
    )
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(discardResult(verifyCloseRecordCommand));

  program
    .command('verify-example-emit')
    .description(
      "Write the one generated example-test file for --chunk from the CHECK-06 ledger's " +
        'translated tests, scanned against the measured generated-test sandbox rule subset before ' +
        'it is ever written (idempotent, atomic, one file per chunk)',
    )
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .requiredOption('--chunk <slug>', "The chunk whose cited slices' worked examples to emit")
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(discardResult(verifyExampleEmitCommand));

  program
    .command('verify-example-run')
    .description(
      "Run --chunk's emitted example-test file with the project's vitest and record each " +
        'translated worked example as agrees (its test passed) or disagrees (it failed)',
    )
    .option('--project <dir>', 'Project directory (defaults to cwd)')
    .requiredOption('--chunk <slug>', "The chunk whose emitted example tests to run")
    .option('--json', 'Emit JSON instead of human-readable output')
    .action(discardResult(verifyExampleRunCommand));

  program
    .command('harness-ingest')
    .description('Drive the live-agent /bs-ingest-rules produced-artifact harness (BoardSmith repo only)')
    .argument('[args...]', 'Flags forwarded verbatim to the harness (pass --help for its options)')
    .allowUnknownOption()
    .helpOption(false)
    .action(harnessIngestCommand);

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
