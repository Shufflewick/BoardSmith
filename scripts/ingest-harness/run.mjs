#!/usr/bin/env node
// Never wired into any test run: a live agent session is not deterministic.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, readdirSync, statSync, copyFileSync, appendFileSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { checkIngestArtifacts } from './check.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const DEFAULT_MAX_TURNS = 25;
const PROJECT_NAME = 'Harness Proof';

function parseArgs(argv) {
  const opts = {
    workDir: undefined,
    source: undefined,
    expectHash: undefined,
    referenceRepo: undefined,
    model: undefined,
    json: false,
    subcommand: undefined,
    maxTurns: DEFAULT_MAX_TURNS,
    turnsOnly: false,
  };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--work-dir') opts.workDir = argv[++i];
    else if (a === '--source') opts.source = argv[++i];
    else if (a === '--expect-hash') opts.expectHash = argv[++i];
    else if (a === '--reference-repo') opts.referenceRepo = argv[++i];
    else if (a === '--model') opts.model = argv[++i];
    else if (a === '--max-turns') opts.maxTurns = Number(argv[++i]);
    else if (a === '--turns-only') opts.turnsOnly = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else rest.push(a);
  }
  opts.subcommand = rest[0];
  if (!Number.isInteger(opts.maxTurns) || opts.maxTurns < 1) {
    fail(`--max-turns must be a positive integer, got: ${opts.maxTurns}`);
  }
  for (const key of ['workDir', 'source', 'referenceRepo']) {
    if (opts[key] === undefined) continue;
    if (opts[key].startsWith('~')) {
      opts[key] = path.join(os.homedir(), opts[key].slice(1));
    }
    opts[key] = path.resolve(opts[key]);
  }
  return opts;
}

function printHelp() {
  console.log(`
scripts/ingest-harness/run.mjs — live-agent ingest harness driver

Usage:
  node scripts/ingest-harness/run.mjs [stage|drive|assert] [options]
  node scripts/ingest-harness/run.mjs [options]   (runs stage, drive, assert in order)

Subcommands:
  stage    Recreate the throwaway project dir, install this repo's current skill text into it
           project-locally, sandbox-copy the source rulebook in, and baseline the reference repo.
  drive    Spawn a real, MULTI-TURN headless claude session against the staged project: turn 1
           pins a session id and invokes /bs-ingest-rules, then each subsequent turn resumes that
           same session with a scripted designer answer, reproducing accumulated interactive
           context instead of one single-shot auto-answer instruction.
  assert   Report the ten produced-artifact checks plus gate items (g) and (h), print a summary and the
           turn-count diagnostic, exit 0 only if all twelve pass.

Options:
  --work-dir <dir>         Throwaway project root. 'stage' refuses an existing folder it did not
                           stage itself; without it, 'stage' creates a fresh folder under the
                           system temp dir and prints it. 'drive' and 'assert' require it.
  --source <path>          Rulebook PDF to ingest. 'stage' requires it.
  --expect-hash <sha256>   Expected SHA-256 of --source. 'stage' requires it.
  --reference-repo <dir>   Git repo containing --source, asserted clean before/after.
                           'stage' requires it; 'assert' reads the one 'stage' recorded.
  --model <model>          Model passed through to the driven claude session
  --max-turns <n>          Turn cap for 'drive' (default: ${DEFAULT_MAX_TURNS}). Hitting the cap
                           without seeing HARNESS-STEP3-COMPLETE is a reported FAILURE, never a
                           silent pass.
  --turns-only             Diagnostic mode: print only how many turns the most recent 'drive' run
                           took (and whether it hit the cap) and exit — skips the ten
                           produced-artifact checks entirely. Exit 1 unless the session completed
                           (a turn-cap hit or a non-zero session exit fails).
  --json                   Emit assert's result as a single JSON object on stdout
  --help                   Show this help
`);
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

// ingest-check --json's report, or undefined when it did not run far enough to print one.
function readIngestCheck(stdout) {
  try {
    const report = JSON.parse(stdout ?? '');
    return typeof report.repaired === 'boolean'
      ? { unattributedSlices: [], unrecordedSliceSources: [], unanchoredExamples: [], ...report }
      : undefined;
  } catch {
    return undefined;
  }
}

function fail(message) {
  console.error(`FATAL: ${message}`);
  process.exit(1);
}

function stateFilePath(workDir) {
  return path.join(workDir, '.harness-stage-state.json');
}

function readStageState(subcommand, workDir) {
  if (workDir === undefined) fail(`'${subcommand}' needs --work-dir <dir>: pass the folder 'stage' printed.`);
  const statePath = stateFilePath(workDir);
  if (!existsSync(statePath)) fail(`no stage state found at ${statePath} — run 'stage' first`);
  const state = JSON.parse(readFileSync(statePath, 'utf8'));
  if (!state.stagedAt) fail(`the last 'stage' into ${workDir} did not finish; run 'stage --work-dir ${workDir}' again`);
  return state;
}

function protectedFolderReason(real) {
  const home = realpathSync.native(os.homedir());
  const checkout = realpathSync.native(REPO_ROOT);
  // path.join keeps the root as '/' rather than '//'.
  const holds = (dir) => dir.startsWith(path.join(real, path.sep));
  if (real === home) return 'is your home folder';
  if (holds(home)) return 'holds your home folder';
  if (real === checkout) return 'is the BoardSmith checkout';
  if (holds(checkout)) return 'holds the BoardSmith checkout';
  if (existsSync(path.join(real, '.git'))) return 'has a .git at its top, so it is a repository, not a folder stage made';
  return undefined;
}

function stateFileReason(real) {
  if (!existsSync(stateFilePath(real))) return 'already exists and has no .harness-stage-state.json, so this harness did not stage it';
  let text;
  try {
    text = readFileSync(stateFilePath(real), 'utf8');
  } catch {
    return 'has a .harness-stage-state.json that could not be read, so this harness cannot tell it wrote it';
  }
  let state;
  try {
    state = JSON.parse(text);
  } catch {
    return 'has a .harness-stage-state.json that is not valid JSON, so this harness did not write it';
  }
  const stagedFor = state?.workDir;
  if (typeof stagedFor !== 'string') {
    return 'has a .harness-stage-state.json that does not name the folder it was written for, so this harness did not write it';
  }
  if (stagedFor !== real) return `has a .harness-stage-state.json that was written for ${stagedFor}, not this folder`;
  return undefined;
}

// Deletes nothing it cannot prove an earlier stage made: a state file alone can be copied (#1065).
function refuseUnlessStagedHere(workDir) {
  // .native gives the on-disk case, so a recased path on a case-insensitive disk still matches.
  const real = realpathSync.native(workDir);
  const why = protectedFolderReason(real) ?? stateFileReason(real);
  if (why) {
    fail(
      `--work-dir ${workDir} ${why}. Refusing to delete it. Pass a folder that does not exist yet, or leave ` +
        `out --work-dir to stage into a fresh temp folder.`,
    );
  }
}

function prepareWorkDir(workDir) {
  if (workDir === undefined) {
    const created = mkdtempSync(path.join(os.tmpdir(), 'bs-ingest-harness-'));
    console.log(`[stage] created throwaway dir: ${created}`);
    console.log(`[stage] pass --work-dir ${created} to 'drive' and 'assert'`);
    return created;
  }
  if (existsSync(workDir)) {
    refuseUnlessStagedHere(workDir);
    rmSync(workDir, { recursive: true, force: true });
  }
  mkdirSync(workDir, { recursive: true });
  console.log(`[stage] created throwaway dir: ${workDir}`);
  return workDir;
}

function stage(opts) {
  const { source, expectHash, referenceRepo } = opts;
  const missing = Object.entries({ '--source': source, '--expect-hash': expectHash, '--reference-repo': referenceRepo })
    .filter(([, value]) => value === undefined)
    .map(([flag]) => flag);
  if (missing.length > 0) fail(`'stage' needs ${missing.join(', ')}: name a rulebook PDF, its SHA-256, and the git repository that holds it.`);

  if (!existsSync(source)) fail(`--source does not exist: ${source}`);
  const sourceHash = sha256File(source);
  if (sourceHash.toLowerCase() !== String(expectHash).toLowerCase()) {
    fail(
      `--expect-hash mismatch: source ${source} hashes to ${sourceHash} but --expect-hash was ${expectHash} — ` +
        `the proof target has drifted; every downstream number would be invalidated`,
    );
  }
  console.log(`[stage] source hash verified: ${source} matches --expect-hash`);

  let refStatus;
  try {
    refStatus = execFileSync('git', ['-C', referenceRepo, 'status', '--porcelain'], { encoding: 'utf8' });
  } catch (err) {
    fail(`could not run git status in --reference-repo ${referenceRepo}: ${err.message}`);
  }
  if (refStatus.trim() !== '') {
    fail(
      `--reference-repo ${referenceRepo} has a dirty working tree:\n${refStatus}\n` +
        `A dirty reference repo means a prior run already violated the read-only invariant. Refusing to proceed.`,
    );
  }
  const refHead = execFileSync('git', ['-C', referenceRepo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  console.log(`[stage] reference repo ${referenceRepo} is clean at HEAD ${refHead}`);

  // Last of the refusals above, so a mistyped flag never costs the last run its folder.
  const workDir = prepareWorkDir(opts.workDir);
  // Marks the folder as ours at once, so a stage that fails partway can still be re-staged.
  writeFileSync(stateFilePath(workDir), JSON.stringify({ workDir: realpathSync.native(workDir) }));

  console.log(`[stage] installing current working tree's skill text into ${workDir} (--local --force)`);
  execFileSync('node', [path.join(REPO_ROOT, 'bin', 'boardsmith.js'), 'skills', 'install', '--local', '--force'], {
    cwd: workDir,
    stdio: 'inherit',
  });

  const skillProbe = path.join(workDir, '.claude', 'skills', 'bs-ingest-rules', 'SKILL.md');
  const sharedProbe = path.join(workDir, '.claude', 'skills', 'bs-shared', 'ingest', 'transcription-subagent.md');
  if (!existsSync(skillProbe)) fail(`install did not land: missing ${skillProbe}`);
  if (!existsSync(sharedProbe)) fail(`install did not land: missing ${sharedProbe}`);
  console.log(`[stage] install verified: ${skillProbe}`);
  console.log(`[stage] install verified: ${sharedProbe}`);

  const startTime = STAGE_START_TIME;
  const globalSkillsDir = path.join(os.homedir(), '.claude', 'skills');
  let globalUntouched = true;
  let newestGlobalMtime = null;
  if (existsSync(globalSkillsDir)) {
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        const st = statSync(full);
        if (newestGlobalMtime === null || st.mtimeMs > newestGlobalMtime) newestGlobalMtime = st.mtimeMs;
        if (st.mtimeMs > startTime) globalUntouched = false;
        if (entry.isDirectory()) walk(full);
      }
    };
    walk(globalSkillsDir);
  }
  console.log(
    `[stage] global skill tree assertion: ${globalUntouched ? 'PASS' : 'FAIL'} — ` +
      `${globalSkillsDir} newest mtime ${newestGlobalMtime ? new Date(newestGlobalMtime).toISOString() : '(empty/absent)'} ` +
      `vs process start ${new Date(startTime).toISOString()}`,
  );
  if (!globalUntouched) {
    fail(`global skill tree at ${globalSkillsDir} was modified during --local install — this must never happen`);
  }

  const sourceUnderTestDir = path.join(workDir, 'source-under-test');
  mkdirSync(sourceUnderTestDir, { recursive: true });
  const sourceFileName = path.basename(source);
  const stagedCopyPath = path.join(sourceUnderTestDir, sourceFileName);
  copyFileSync(source, stagedCopyPath);
  const copyHash = sha256File(stagedCopyPath);
  if (copyHash.toLowerCase() !== String(expectHash).toLowerCase()) {
    fail(`sandboxed copy ${stagedCopyPath} hash ${copyHash} does not match --expect-hash ${expectHash}`);
  }
  console.log(`[stage] sandboxed copy verified: ${stagedCopyPath} matches --expect-hash`);

  const state = {
    workDir: realpathSync.native(workDir),
    source,
    sourceFileName,
    stagedCopyPath,
    expectHash: expectHash.toLowerCase(),
    referenceRepo,
    refHead,
    stagedAt: new Date().toISOString(),
  };
  writeFileSync(stateFilePath(workDir), JSON.stringify(state, null, 2));
  console.log(`[stage] complete. state recorded at ${stateFilePath(workDir)}`);
  return state;
}

const STAGE_START_TIME = Date.now();

function buildInitialPrompt(state) {
  return [
    `/bs-ingest-rules ${state.stagedCopyPath}`,
    ``,
    `Project name: ${PROJECT_NAME}.`,
    ``,
    `A designer is present for this session and will answer interactively, one message at a`,
    `time, exactly as a real designer would. Follow your own per-section confirmation protocol`,
    `exactly as written: ask each question or present each per-section confirmation the way you`,
    `normally would, then STOP and wait for the designer's reply. Do not answer on the`,
    `designer's behalf, and do not proceed past any confirmation or approval gate until the`,
    `designer's next message explicitly confirms it.`,
    ``,
    `When — and only when — you have completed Step 3 (Synthesis), print exactly the line`,
    `HARNESS-STEP3-COMPLETE`,
    `as your final output before stopping. Do not proceed to Step 4 or beyond.`,
  ].join('\n');
}

const ANSWER_SEQUENCE = [
  `Yes, "${PROJECT_NAME}" is the right project name — go ahead with that.`,
  'Record the edition exactly as the rulebook prints it. If it prints none, treat it as "none stated."',
  'Yes, that section looks right — please continue to the next one.',
  'Yes, that section looks right — please continue to the next one.',
  'Yes, that section looks right — please continue to the next one.',
  'Yes, that section looks right — please continue to the next one.',
];
const DEFAULT_ANSWER = 'Yes, confirmed — please continue.';

function nextAnswer(answerIndex) {
  return answerIndex < ANSWER_SEQUENCE.length ? ANSWER_SEQUENCE[answerIndex] : DEFAULT_ANSWER;
}

// A whole-line match: a session often quotes the marker while refusing to emit it.
function outputEmitsCompletionMarker(out) {
  return out.split('\n').some((line) => line.trim() === 'HARNESS-STEP3-COMPLETE');
}

function findProjectDir(workDir) {
  const entries = readdirSync(workDir, { withFileTypes: true }).filter((e) => e.isDirectory());
  const candidates = entries.filter((e) => {
    const rb = path.join(workDir, e.name, 'rulebook');
    return existsSync(rb) && statSync(rb).isDirectory();
  });
  if (candidates.length !== 1) {
    fail(
      `expected exactly one immediate subdirectory of ${workDir} containing a rulebook/ directory, ` +
        `found ${candidates.length}: [${candidates.map((c) => c.name).join(', ')}]`,
    );
  }
  return path.join(workDir, candidates[0].name);
}

function turnDiagnosticLine(state) {
  const turnsTaken = state.turnsTaken ?? 'unknown (no drive state recorded)';
  const maxTurns = state.maxTurns ?? 'unknown';
  const stoppedReason = state.stoppedReason ?? 'unknown';
  const hitCap = state.hitTurnCap === true;
  let note = '';
  if (hitCap) note = ' — TURN CAP HIT: reported as a failure, not evaluated further as a pass.';
  else if (!sessionCompleted(state)) note = ' — SESSION DID NOT COMPLETE: reported as a failure, whatever the checks say.';
  return `Turns taken: ${turnsTaken} (cap: ${maxTurns}, stopped: ${stoppedReason})${note}`;
}

function sessionCompleted(state) {
  return state.stoppedReason === 'completed';
}

// Offline, so a project without the CLI fails at once rather than npm retrying the registry, which a sandbox refuses.
const INGEST_CHECK_ARGS = ['--offline', '--no-install', 'boardsmith-pipeline', 'ingest-check', '--json'];

// A non-zero exit is expected: ingest-check repairs, then fails so the next session re-reads.
function runIngestCheck(projectDir) {
  const options = { cwd: projectDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };
  let ingestOutput;
  try {
    // npx is npx.cmd on Windows, which Node starts only through a shell, handed one string so Node does not warn.
    const stdout = process.platform === 'win32'
      ? execFileSync(['npx', ...INGEST_CHECK_ARGS].join(' '), { ...options, shell: true })
      : execFileSync('npx', INGEST_CHECK_ARGS, options);
    ingestOutput = { stdout };
  } catch (error) {
    ingestOutput = { stdout: error.stdout, failure: error.stderr || error.message };
  }
  const ingestCheck = readIngestCheck(ingestOutput.stdout);
  if (!ingestCheck) {
    fail(
      `\`npx ${INGEST_CHECK_ARGS.join(' ')}\` did not run in ${projectDir}:\n` +
        `${ingestOutput.failure ?? ingestOutput.stdout}\nCheck the project has run \`npm install\` with this BoardSmith, then assert again.`,
    );
  }
  return {
    repaired: ingestCheck.repaired,
    leftUnrepaired: [
      ...ingestCheck.unattributedSlices.map((slice) => `${slice} (no source)`),
      ...ingestCheck.unrecordedSliceSources.map(({ slice, source }) => `${slice} (source ${source} not recorded)`),
      ...ingestCheck.unanchoredExamples.map((example) => `worked example ${JSON.stringify(example)}`),
    ],
  };
}

function referenceRepoCheck(referenceRepo, recordedHead) {
  const refStatusNow = execFileSync('git', ['-C', referenceRepo, 'status', '--porcelain'], { encoding: 'utf8' });
  const refHeadNow = execFileSync('git', ['-C', referenceRepo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const gClean = refStatusNow.trim() === '';
  const gHeadMatches = refHeadNow === recordedHead;
  const gPass = gClean && gHeadMatches;
  const gDetail = gPass
    ? `reference repo unchanged: clean, HEAD ${refHeadNow} matches recorded ${recordedHead}`
    : `reference repo CHANGED: clean=${gClean} (status: ${refStatusNow.trim() || '(none)'}), head-matches=${gHeadMatches} (now ${refHeadNow} vs recorded ${recordedHead})`;
  return { id: 'reference-repo-unmodified', letter: 'g', label: 'Reference repo unmodified', pass: gPass, detail: gDetail };
}

function assertCmd(opts) {
  const { workDir } = opts;
  const state = readStageState('assert', workDir);
  const referenceRepo = opts.referenceRepo ?? state.referenceRepo;

  if (opts.turnsOnly) {
    console.log('');
    console.log(turnDiagnosticLine(state));
    console.log('');
    console.log(
      '[assert] --turns-only: skipped the ten produced-artifact checks. A run that "completes"',
    );
    console.log('in 1-2 turns has not reproduced interactive session shape at all.');
    process.exit(sessionCompleted(state) ? 0 : 1);
  }

  const projectDir = findProjectDir(workDir);

  const asLeft = checkIngestArtifacts({
    projectDir,
    sourceFileName: state.sourceFileName,
    expectedSourceHash: state.expectHash,
  });
  // Gaps checks are asserted only here: after ingest-check the counts match by construction.
  const AS_LEFT_CHECK_IDS = ['gaps-machine-owned', 'gaps-reconciliation'];
  const asLeftChecks = AS_LEFT_CHECK_IDS.map((id) => asLeft.checks.find((c) => c.id === id));
  for (const c of asLeftChecks) {
    console.log(`[assert] as-left (pre-synthesis): ${c.id} ${c.pass ? 'PASS' : 'FAIL'} — ${c.detail}`);
  }

  if (!existsSync(path.join(projectDir, '.git'))) {
    fail(
      `the project ${projectDir} has no .git of its own, so a commit there would land in whatever repository ` +
        `encloses it. The driven session should have run git init in the project; refusing to commit.`,
    );
  }

  const { repaired: checkRepaired, leftUnrepaired } = runIngestCheck(projectDir);
  console.log(
    checkRepaired
      ? '[assert] `boardsmith-pipeline ingest-check` repaired stale synthesis (expected after ingest)'
      : '[assert] `boardsmith-pipeline ingest-check` found the synthesis already current',
  );

  try {
    execFileSync('git', ['-C', projectDir, 'add', '-A'], { stdio: 'ignore' });
    execFileSync(
      'git',
      [
        '-C', projectDir,
        '-c', 'user.email=harness@boardsmith.local',
        '-c', 'user.name=BoardSmith Harness',
        'commit', '-m', 'chore(harness): slices landed — fires the ingest synthesis hook',
      ],
      { stdio: 'ignore' },
    );
    console.log('[assert] committed produced slices (fires the init-installed pre-commit hook)');
  } catch {
    console.log('[assert] no commit made (nothing staged, or git unavailable) — hook may not have run');
  }

  const { checks } = checkIngestArtifacts({
    projectDir,
    sourceFileName: state.sourceFileName,
    expectedSourceHash: state.expectHash,
  });

  const gCheck = referenceRepoCheck(referenceRepo, state.refHead);
  const gPass = gCheck.pass;

  const checksGating = checks.map((c) => {
    const asLeftCheck = asLeftChecks.find((a) => a.id === c.id);
    return asLeftCheck
      ? { ...asLeftCheck, detail: `${asLeftCheck.detail} [asserted on the as-left tree]` }
      : c;
  });
  const ingestCheckClean = {
    id: 'ingest-check-left-nothing',
    letter: 'h',
    label: 'ingest-check left nothing unrepaired',
    pass: leftUnrepaired.length === 0,
    detail: leftUnrepaired.length === 0 ? 'nothing left unrepaired' : `left unrepaired: ${leftUnrepaired.join(', ')}`,
  };
  const allChecks = [...checksGating, gCheck, ingestCheckClean];
  const overallPass = checksGating.every((c) => c.pass) && gPass && ingestCheckClean.pass && sessionCompleted(state);
  const passCount = allChecks.filter((c) => c.pass).length;

  console.log('');
  console.log(`Project directory: ${projectDir}`);
  console.log(turnDiagnosticLine(state));
  console.log('');
  console.log('| # | id | letter | PASS/FAIL | detail |');
  console.log('|---|----|--------|-----------|--------|');
  allChecks.forEach((c, i) => {
    console.log(`| ${i + 1} | ${c.id} | ${c.letter} | ${c.pass ? 'PASS' : 'FAIL'} | ${c.detail} |`);
  });
  console.log('');
  console.log(
    `Synthesis at end of ingest: ${checkRepaired ? 'STALE — repaired by `boardsmith-pipeline ingest-check` (as /bs-build-chunk Step 0 does)' : 'already current'}`,
  );
  console.log(`SUMMARY: ${passCount}/${allChecks.length} checks passing.`);
  console.log(overallPass ? 'OVERALL: PASS' : 'OVERALL: FAIL');

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          projectDir,
          pass: overallPass,
          passCount,
          total: allChecks.length,
          checks: allChecks,
          turnsTaken: state.turnsTaken ?? null,
          maxTurns: state.maxTurns ?? null,
          stoppedReason: state.stoppedReason ?? null,
          hitTurnCap: state.hitTurnCap === true,
        },
        null,
        2,
      ),
    );
  }

  process.exit(overallPass ? 0 : 1);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || opts.subcommand === '--help') {
    printHelp();
    process.exit(0);
  }

  if (opts.subcommand === 'stage') {
    stage(opts);
    return;
  }
  if (opts.subcommand === 'drive') {
    await driveAsync(opts);
    return;
  }
  if (opts.subcommand === 'assert') {
    assertCmd(opts);
    return;
  }
  if (!opts.subcommand) {
    const { workDir } = stage(opts);
    await driveAsync({ ...opts, workDir });
    assertCmd({ ...opts, workDir });
    return;
  }
  fail(`unknown subcommand: ${opts.subcommand}. Use stage, drive, assert, or no subcommand to run all three.`);
}

async function driveAsync(opts) {
  const { workDir, model, maxTurns } = opts;
  const state = readStageState('drive', workDir);

  const initialPrompt = buildInitialPrompt(state);
  if (!initialPrompt.includes(state.stagedCopyPath)) fail('constructed prompt does not name the staged copy path');
  if (initialPrompt.includes(state.referenceRepo)) fail('constructed prompt leaks the reference repo path');

  const sessionId = randomUUID();
  console.log(`[drive] multi-turn session id: ${sessionId} (max ${maxTurns} turns, cwd=${workDir})`);
  console.log(`[drive] NOTE: no additional-directory access grant flag is passed. The session has no path outside ${workDir}.`);

  const logPath = path.join(workDir, 'harness-session.log');
  writeFileSync(
    logPath,
    `# harness session log\n# started: ${new Date().toISOString()}\n# cwd: ${workDir}\n` +
      `# session-id: ${sessionId}\n# max-turns: ${maxTurns}\n\n`,
  );

  const { spawnSync } = await import('node:child_process');
  const start = Date.now();

  let turn = 1;
  let message = initialPrompt;
  let stoppedReason = null;
  let lastCode = 0;

  for (;;) {
    const args = ['--print', '--dangerously-skip-permissions'];
    args.push(...(turn === 1 ? ['--session-id', sessionId] : ['--resume', sessionId]));
    if (model) args.push('--model', model);
    args.push(message);

    console.log(
      `[drive] turn ${turn}/${maxTurns}: spawning claude ${args.slice(0, -1).join(' ')} <message> (${
        turn === 1 ? 'new session' : 'resume'
      })`,
    );
    const res = spawnSync('claude', args, { cwd: workDir, encoding: 'utf8', maxBuffer: 1024 * 1024 * 64 });
    const out = res.stdout ?? '';
    const err = res.stderr ?? '';
    const code = res.status ?? 1;
    lastCode = code;

    appendFileSync(
      logPath,
      `\n=== TURN ${turn} (${turn === 1 ? 'new session --session-id' : 'resume --resume'} ${sessionId}) ===\n` +
        `MESSAGE SENT:\n${message}\n\nEXIT CODE: ${code}\n\nSTDOUT:\n${out}\n\nSTDERR:\n${err}\n`,
    );
    process.stdout.write(out);
    process.stderr.write(err);

    if (code !== 0) {
      stoppedReason = 'nonzero-exit';
      console.log(`[drive] turn ${turn} exited non-zero (${code}) — stopping the multi-turn loop.`);
      console.log(`[drive] non-zero exit is reported but does NOT skip 'assert' — a crashed session that still wrote artifacts is worth inspecting.`);
      break;
    }

    if (outputEmitsCompletionMarker(out)) {
      stoppedReason = 'completed';
      break;
    }

    if (turn >= maxTurns) {
      stoppedReason = 'turn-cap';
      console.log(
        `[drive] hit --max-turns (${maxTurns}) without seeing HARNESS-STEP3-COMPLETE — this is a` +
          ` REPORTED FAILURE, not a silent pass.`,
      );
      break;
    }

    message = nextAnswer(turn - 1);
    turn += 1;
  }

  const durationMs = Date.now() - start;
  console.log(
    `[drive] session stopped after ${turn} turn(s), reason=${stoppedReason}, exit code ${lastCode}, ` +
      `${(durationMs / 1000).toFixed(1)}s`,
  );

  const driveState = {
    ...state,
    sessionId,
    driveExitCode: lastCode,
    driveDurationMs: durationMs,
    turnsTaken: turn,
    maxTurns,
    stoppedReason,
    hitTurnCap: stoppedReason === 'turn-cap',
    drivenAt: new Date().toISOString(),
  };
  writeFileSync(stateFilePath(workDir), JSON.stringify(driveState, null, 2));

  if (opts.turnsOnly) {
    console.log(
      `[drive] --turns-only: turnsTaken=${turn} maxTurns=${maxTurns} stoppedReason=${stoppedReason} ` +
        `hitTurnCap=${driveState.hitTurnCap}`,
    );
  }

  return driveState;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
