#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkout } from '../bench-bot/run.mjs';
import { parseArgs } from './args.mjs';
import { formatSpeedReport } from './report.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');
const CLI = join(REPO, 'bin', 'boardsmith.js');
const POLICIES = ['random', 'greedy'];
const PLAYER_COUNTS = [2, 4, 6];

function cli(cwd, args) {
  const ran = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (ran.status !== 0) {
    throw new Error(`boardsmith ${args.join(' ')} failed:\n${ran.stdout}${ran.stderr}`);
  }
  return ran.stdout;
}

async function exampleProject(parent) {
  await import('tsx');
  const { applyFileStep, balanceSimulatorSteps } = await import('../../docs/balance-simulator-steps.ts');
  cli(parent, ['init', 'bazaar', '--sim', '--without-rulebook']);
  const dir = join(parent, 'bazaar');
  mkdirSync(join(dir, 'node_modules'));
  symlinkSync(REPO, join(dir, 'node_modules', 'boardsmith'), 'dir');
  for (const step of balanceSimulatorSteps()) {
    if (step.kind !== 'run') applyFileStep(dir, step);
  }
  return dir;
}

function timeRun(dir, policy, players, games) {
  const started = process.hrtime.bigint();
  const output = JSON.parse(cli(dir, [
    'simulate', '--games', String(games), '--players', players, '--policy', policy, '--seed', 'bench', '--json',
  ]));
  const seconds = Number(process.hrtime.bigint() - started) / 1e9;
  if (output.games.length > 0 || output.report === null) {
    throw new Error(`${policy} at ${players} players left ${output.games.length} game(s) unfinished.`);
  }
  return { policy, players, games: games * players.split(',').length, seconds };
}

async function main() {
  const { games, out } = parseArgs(process.argv.slice(2));
  const parent = mkdtempSync(join(tmpdir(), 'bench-sim-'));
  try {
    const dir = await exampleProject(parent);
    const loadBefore = loadavg();
    const rows = [];
    for (const policy of POLICIES) {
      for (const players of PLAYER_COUNTS) {
        process.stderr.write(`bench-sim: ${policy} at ${players} players\n`);
        rows.push(timeRun(dir, policy, String(players), games));
      }
      process.stderr.write(`bench-sim: ${policy} at ${PLAYER_COUNTS.join(',')} players\n`);
      rows.push(timeRun(dir, policy, PLAYER_COUNTS.join(','), games));
    }
    const report = formatSpeedReport(
      {
        date: new Date().toISOString(),
        ...checkout(REPO),
        node: process.version,
        cpus: cpus().length,
        cpuModel: cpus()[0]?.model ?? 'unknown CPU',
        loadBefore,
        loadAfter: loadavg(),
        games,
      },
      rows,
    );
    if (out) writeFileSync(out, report);
    process.stdout.write(report);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}

try {
  await main();
} catch (error) {
  process.stderr.write(`bench-sim: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
