import { describe, it, expect } from 'vitest';
import { spawnSync, execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureSandbox } from '../../src/testing/fixture-sandbox.test-helper.ts';
import { CONFORMING_DIR, CONFORMING_SOURCE_HASH } from './conforming-fixture.test-helper.mjs';

const RUN = path.join(path.dirname(fileURLToPath(import.meta.url)), 'run.mjs');
// Stands in for ingest-check reporting a repair, the outcome a freshly ingested project gives.
const REPAIRING_INGEST_CHECK = '{ "repaired": true }';

// Stubs the bin npm installs, which prints the report and fails as ingest-check does; on Windows npx finds the script and runs the .cmd shim beside it.
function writePipelineBin(project, report) {
  const bin = path.join(project, 'node_modules', '.bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, 'boardsmith-pipeline'), `#!/bin/sh\necho '${report}'\nexit 1\n`, { mode: 0o755 });
  if (process.platform === 'win32') writeFileSync(path.join(bin, 'boardsmith-pipeline.cmd'), `@echo ${report}\r\n@exit /b 1\r\n`);
}

function runHarness(sandbox, args) {
  // The driver shells out to git, node and npx; any node it starts inherits the same write limit.
  const env = { ...sandbox.env, NODE_OPTIONS: `${sandbox.env.NODE_OPTIONS} --allow-child-process` };
  return spawnSync(process.execPath, [RUN, ...args], { cwd: sandbox.root, env, encoding: 'utf8' });
}

function writeStageMarker(workDir, stagedFor = workDir) {
  writeFileSync(path.join(workDir, '.harness-stage-state.json'), JSON.stringify({ workDir: realpathSync(stagedFor) }));
}

function git(sandbox, args) {
  return execFileSync('git', args, { env: sandbox.env, encoding: 'utf8' });
}

// A stage command with a clean repository holding the rulebook it names.
function stageArgs(sandbox, ...workDir) {
  const reference = path.join(sandbox.root, 'reference');
  const rulebook = path.join(reference, 'rules.pdf');
  git(sandbox, ['init', '-q', reference]);
  writeFileSync(rulebook, 'a rulebook');
  git(sandbox, ['-C', reference, 'add', 'rules.pdf']);
  git(sandbox, ['-C', reference, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'rulebook']);
  const hash = createHash('sha256').update('a rulebook').digest('hex');
  return ['stage', ...workDir, '--source', rulebook, '--expect-hash', hash, '--reference-repo', reference];
}

describe('ingest harness work dir', () => {
  it.each([
    ['--source and --reference-repo are missing', (args) => args.filter((_, i) => ![3, 4, 7, 8].includes(i)), "'stage' needs --source, --reference-repo:"],
    ['--source names no file', (args) => args.with(4, `${args[4]}x`), '--source does not exist'],
    ['--expect-hash is not the hash of --source', (args) => args.with(6, '0'.repeat(64)), '--expect-hash mismatch'],
    ['--reference-repo is not a repository', (args) => args.with(8, `${args[8]}x`), 'could not run git status'],
  ])('refuses to stage when %s, and leaves the last run untouched', (_label, spoil, reason) => {
    const sandbox = fixtureSandbox('bs-harness-badflag-', { tools: ['git'] });
    const workDir = path.join(sandbox.root, 'run');
    mkdirSync(workDir);
    writeStageMarker(workDir);
    writeFileSync(path.join(workDir, 'keep.txt'), 'from the last run');

    const res = runHarness(sandbox, spoil(stageArgs(sandbox, '--work-dir', workDir)));

    expect(existsSync(path.join(workDir, 'keep.txt'))).toBe(true);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain(reason);
  });

  it('refuses an existing --work-dir it did not stage, and leaves it untouched', () => {
    const sandbox = fixtureSandbox('bs-harness-refuse-', { tools: ['git'] });
    const victim = path.join(sandbox.root, 'victim');
    mkdirSync(victim);
    writeFileSync(path.join(victim, 'keep.txt'), 'mine');

    const res = runHarness(sandbox, stageArgs(sandbox, '--work-dir', victim));

    expect(existsSync(path.join(victim, 'keep.txt'))).toBe(true);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('.harness-stage-state.json');
  });

  it('recreates an existing --work-dir that an earlier stage made', () => {
    const sandbox = fixtureSandbox('bs-harness-restage-', { tools: ['git'] });
    const workDir = path.join(sandbox.root, 'run');
    mkdirSync(workDir);
    writeStageMarker(workDir);
    writeFileSync(path.join(workDir, 'old.txt'), 'from the last run');

    const res = runHarness(sandbox, stageArgs(sandbox, '--work-dir', workDir));

    expect(existsSync(path.join(workDir, 'old.txt'))).toBe(false);
    expect(res.stdout).toContain(`[stage] created throwaway dir: ${workDir}`);
  });

  it('refuses a folder whose state file was copied from another staged folder, and leaves it untouched', () => {
    const sandbox = fixtureSandbox('bs-harness-copied-', { tools: ['git'] });
    const staged = path.join(sandbox.root, 'staged');
    const victim = path.join(sandbox.root, 'victim');
    mkdirSync(staged);
    mkdirSync(victim);
    writeStageMarker(victim, staged);
    writeFileSync(path.join(victim, 'keep.txt'), 'mine');

    const res = runHarness(sandbox, stageArgs(sandbox, '--work-dir', victim));

    expect(existsSync(path.join(victim, 'keep.txt'))).toBe(true);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain(`was written for ${realpathSync(staged)}`);
  });

  it('refuses the home folder even when it holds a state file naming itself', () => {
    const sandbox = fixtureSandbox('bs-harness-home-', { tools: ['git'] });
    const home = sandbox.env.HOME;
    writeStageMarker(home);
    writeFileSync(path.join(home, 'keep.txt'), 'mine');

    const res = runHarness(sandbox, stageArgs(sandbox, '--work-dir', home));

    expect(existsSync(path.join(home, 'keep.txt'))).toBe(true);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('is your home folder');
  });

  it('refuses the home folder named with its case changed on a case-insensitive disk', (ctx) => {
    const sandbox = fixtureSandbox('bs-harness-homecase-', { tools: ['git'] });
    const home = sandbox.env.HOME;
    const recased = home.toUpperCase();
    if (!existsSync(recased)) ctx.skip();
    writeStageMarker(recased);
    writeFileSync(path.join(home, 'keep.txt'), 'mine');

    const res = runHarness(sandbox, stageArgs(sandbox, '--work-dir', recased));

    expect(existsSync(path.join(home, 'keep.txt'))).toBe(true);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('is your home folder');
  });

  it('refuses a folder that holds the home folder, even with a state file naming itself', () => {
    const sandbox = fixtureSandbox('bs-harness-homeparent-', { tools: ['git'] });
    const parent = path.dirname(sandbox.env.HOME);
    writeStageMarker(parent);
    writeFileSync(path.join(sandbox.env.HOME, 'keep.txt'), 'mine');

    const res = runHarness(sandbox, stageArgs(sandbox, '--work-dir', parent));

    expect(existsSync(path.join(sandbox.env.HOME, 'keep.txt'))).toBe(true);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('holds your home folder');
  });

  it('refuses a folder that holds the BoardSmith checkout', () => {
    const sandbox = fixtureSandbox('bs-harness-repoparent-', { tools: ['git'] });
    const repoParent = path.resolve(path.dirname(RUN), '..', '..', '..');
    // On Windows the temp folder, and so the sandbox home, sits inside the user folder that holds the checkout.
    const home = path.parse(repoParent).root;

    const res = runHarness({ ...sandbox, env: { ...sandbox.env, HOME: home, USERPROFILE: home } }, stageArgs(sandbox, '--work-dir', repoParent));

    expect(res.status).toBe(1);
    expect(res.stderr).toContain('holds the BoardSmith checkout');
  });

  it('refuses the root folder, since it holds the home folder', () => {
    const sandbox = fixtureSandbox('bs-harness-root-', { tools: ['git'] });

    const res = runHarness(sandbox, stageArgs(sandbox, '--work-dir', '/'));

    expect(res.status).toBe(1);
    expect(res.stderr).toContain('holds your home folder');
  });

  it.each([
    ['an early marker with no folder', '{}', 'does not name the folder it was written for'],
    ['JSON null', 'null', 'does not name the folder it was written for'],
    ['invalid JSON', '{not json', 'is not valid JSON'],
  ])('refuses a folder whose state file is %s, and leaves it untouched', (_label, contents, reason) => {
    const sandbox = fixtureSandbox('bs-harness-badstate-', { tools: ['git'] });
    const victim = path.join(sandbox.root, 'victim');
    mkdirSync(victim);
    writeFileSync(path.join(victim, '.harness-stage-state.json'), contents);
    writeFileSync(path.join(victim, 'keep.txt'), 'mine');

    const res = runHarness(sandbox, stageArgs(sandbox, '--work-dir', victim));

    expect(existsSync(path.join(victim, 'keep.txt'))).toBe(true);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain(reason);
  });

  it('refuses a folder whose state file cannot be read, and leaves it untouched', () => {
    const sandbox = fixtureSandbox('bs-harness-unreadable-', { tools: ['git'] });
    const victim = path.join(sandbox.root, 'victim');
    mkdirSync(path.join(victim, '.harness-stage-state.json'), { recursive: true });
    writeFileSync(path.join(victim, 'keep.txt'), 'mine');

    const res = runHarness(sandbox, stageArgs(sandbox, '--work-dir', victim));

    expect(existsSync(path.join(victim, 'keep.txt'))).toBe(true);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('has a .harness-stage-state.json that could not be read');
  });

  it('refuses a folder with a .git at its top even when it holds a state file naming itself', () => {
    const sandbox = fixtureSandbox('bs-harness-checkout-', { tools: ['git'] });
    const checkout = path.join(sandbox.root, 'checkout');
    mkdirSync(path.join(checkout, '.git'), { recursive: true });
    writeStageMarker(checkout);

    const res = runHarness(sandbox, stageArgs(sandbox, '--work-dir', checkout));

    expect(existsSync(path.join(checkout, '.git'))).toBe(true);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('has a .git at its top');
  });

  it('refuses the BoardSmith checkout it runs from', () => {
    const sandbox = fixtureSandbox('bs-harness-repo-', { tools: ['git'] });
    const repoRoot = path.resolve(path.dirname(RUN), '..', '..');

    const res = runHarness(sandbox, stageArgs(sandbox, '--work-dir', repoRoot));

    expect(res.status).toBe(1);
    expect(res.stderr).toContain('is the BoardSmith checkout');
  });

  it('re-stages a --work-dir whose earlier stage failed partway, and drive says that stage did not finish', () => {
    const sandbox = fixtureSandbox('bs-harness-failed-', { tools: ['git'] });
    const workDir = path.join(sandbox.root, 'run');
    const args = stageArgs(sandbox, '--work-dir', workDir);

    // The sandbox forbids the worker threads the skill install starts, so stage fails after it makes its folder.
    const first = runHarness(sandbox, args);
    expect(first.status).toBe(1);
    const drive = runHarness(sandbox, ['drive', '--work-dir', workDir]);
    expect(drive.status).toBe(1);
    expect(drive.stderr).toContain('did not finish');

    const second = runHarness(sandbox, args);
    expect(second.stderr).not.toContain('did not stage it');
    expect(second.stdout).toContain(`[stage] created throwaway dir: ${workDir}`);
  });

  it('stages into a fresh folder under the temp directory when no --work-dir is given', () => {
    const sandbox = fixtureSandbox('bs-harness-default-', { tools: ['git'] });

    const res = runHarness(sandbox, stageArgs(sandbox));

    const created = /\[stage\] created throwaway dir: (\S+)/.exec(res.stdout)?.[1];
    expect(created, res.stdout + res.stderr).toBeDefined();
    expect(path.dirname(created)).toBe(sandbox.env.TMPDIR);
    expect(path.basename(created)).toMatch(/^bs-ingest-harness-/);
  });

  it('refuses drive and assert without --work-dir, since the default folder is new each stage', () => {
    const sandbox = fixtureSandbox('bs-harness-nodir-');
    for (const sub of ['drive', 'assert']) {
      const res = runHarness(sandbox, [sub]);
      expect(res.status).toBe(1);
      expect(res.stderr).toContain('--work-dir');
    }
  });

  it('refuses to commit when the project has no .git of its own', () => {
    const sandbox = fixtureSandbox('bs-harness-git-', { tools: ['git'] });
    const outer = path.join(sandbox.root, 'outer');
    const workDir = path.join(outer, 'run');
    const reference = path.join(sandbox.root, 'reference');
    mkdirSync(path.join(workDir, 'proof', 'rulebook'), { recursive: true });
    mkdirSync(reference);
    git(sandbox, ['init', '-q', outer]);
    git(sandbox, ['init', '-q', reference]);
    writeFileSync(
      path.join(workDir, '.harness-stage-state.json'),
      JSON.stringify({ sourceFileName: 'rules.pdf', expectHash: 'x', refHead: 'x', stagedAt: 'x' }),
    );

    const res = runHarness(sandbox, ['assert', '--work-dir', workDir, '--reference-repo', reference]);

    const outerCommits = spawnSync('git', ['-C', outer, 'rev-list', '--all'], { env: sandbox.env, encoding: 'utf8' });
    expect(outerCommits.stdout.trim()).toBe('');
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('has no .git of its own');
  });
});

function assertAfterDrive(drive, extraArgs = [], { ingestCheckReport = REPAIRING_INGEST_CHECK } = {}) {
  const sandbox = fixtureSandbox('bs-harness-verdict-', { tools: ['git', 'npx'] });
  const workDir = path.join(sandbox.root, 'run');
  const project = path.join(workDir, 'proof');
  const reference = path.join(sandbox.root, 'reference');
  cpSync(CONFORMING_DIR, project, { recursive: true });
  if (ingestCheckReport) writePipelineBin(project, ingestCheckReport);
  git(sandbox, ['init', '-q', project]);
  git(sandbox, ['init', '-q', reference]);
  git(sandbox, ['-C', reference, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'ref']);
  const refHead = git(sandbox, ['-C', reference, 'rev-parse', 'HEAD']).trim();
  writeFileSync(
    path.join(workDir, '.harness-stage-state.json'),
    JSON.stringify({ sourceFileName: 'rules.pdf', expectHash: CONFORMING_SOURCE_HASH, referenceRepo: reference, refHead, stagedAt: 'x', ...drive }),
  );
  return runHarness(sandbox, ['assert', '--work-dir', workDir, ...extraArgs]);
}

// Each test runs the harness, git and ingest-check through npx and cmd.exe, which under full-suite load on Windows passes Vitest's default. A hang guard, not a budget.
describe('ingest harness overall verdict (#918)', { timeout: 30_000 }, () => {
  it('passes when every check passes and the session completed', () => {
    const res = assertAfterDrive({ turnsTaken: 6, maxTurns: 12, stoppedReason: 'completed', hitTurnCap: false });
    expect(res.stdout, res.stderr).toContain('OVERALL: PASS');
    expect(res.status).toBe(0);
  });

  it('fails when ingest-check could not run, rather than counting that as a repair (#2059)', () => {
    const res = assertAfterDrive({ turnsTaken: 6, maxTurns: 12, stoppedReason: 'completed', hitTurnCap: false }, [], { ingestCheckReport: null });
    expect(res.stdout).not.toContain('repaired stale synthesis');
    expect(res.stderr).toContain('ingest-check');
    expect(res.status).toBe(1);
  });

  it('reports what ingest-check left unrepaired in its check table, and fails (#2059)', () => {
    const leftUnrepaired = '{ "repaired": true, "unattributedSlices": ["rulebook/01-setup.md"], "unrecordedSliceSources": [{ "slice": "02-play.md", "source": "rules.pdf" }], "unanchoredExamples": [] }';
    const res = assertAfterDrive({ turnsTaken: 6, maxTurns: 12, stoppedReason: 'completed', hitTurnCap: false }, [], { ingestCheckReport: leftUnrepaired });
    expect(res.stdout).toMatch(/ingest-check-left-nothing[^\n]*FAIL[^\n]*rulebook\/01-setup\.md \(no source\), 02-play\.md \(source rules\.pdf not recorded\)/);
    expect(res.stdout).toContain('OVERALL: FAIL');
    expect(res.status).toBe(1);
  });

  it('fails when the session hit the turn cap, even with every check passing', () => {
    const res = assertAfterDrive({ turnsTaken: 12, maxTurns: 12, stoppedReason: 'turn-cap', hitTurnCap: true });
    expect(res.stdout, res.stderr).toContain('SUMMARY: 12/12 checks passing.');
    expect(res.stdout).toContain('OVERALL: FAIL');
    expect(res.status).toBe(1);
  });

  it('fails when the session exited non-zero, even with every check passing', () => {
    const res = assertAfterDrive({ turnsTaken: 3, maxTurns: 12, stoppedReason: 'nonzero-exit', hitTurnCap: false });
    expect(res.stdout, res.stderr).toContain('SUMMARY: 12/12 checks passing.');
    expect(res.stdout).toContain('SESSION DID NOT COMPLETE');
    expect(res.stdout).toContain('OVERALL: FAIL');
    expect(res.status).toBe(1);
  });

  it('fails when no drive was recorded, and says the session did not complete', () => {
    const res = assertAfterDrive({});
    expect(res.stdout, res.stderr).toContain('SUMMARY: 12/12 checks passing.');
    expect(res.stdout).toContain('SESSION DID NOT COMPLETE');
    expect(res.stdout).toContain('OVERALL: FAIL');
    expect(res.status).toBe(1);
  });

  it('--turns-only fails a session that exited non-zero', () => {
    const res = assertAfterDrive({ turnsTaken: 3, maxTurns: 12, stoppedReason: 'nonzero-exit', hitTurnCap: false }, ['--turns-only']);
    expect(res.stdout, res.stderr).toContain('SESSION DID NOT COMPLETE');
    expect(res.status).toBe(1);
  });

  it('--turns-only passes a session that completed', () => {
    const res = assertAfterDrive({ turnsTaken: 6, maxTurns: 12, stoppedReason: 'completed', hitTurnCap: false }, ['--turns-only']);
    expect(res.status, res.stdout + res.stderr).toBe(0);
  });
});
