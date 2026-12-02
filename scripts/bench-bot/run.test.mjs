// Its own Node process: the test runner sets import.meta.env, so it is always in development mode.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { devProject } from '../../src/cli/commands/dev-project.test-helper.ts';

const RUN = join(dirname(fileURLToPath(import.meta.url)), 'run.mjs');
const game = await devProject(false);

const configPath = join(game, 'boardsmith.json');
const config = JSON.parse(readFileSync(configPath, 'utf8'));
writeFileSync(configPath, JSON.stringify({ ...config, gameOptions: [{ id: 'rounds', type: 'number', label: 'Rounds', default: 3 }] }));
const gamePath = join(game, 'src', 'rules', 'game.ts');
const scaffolded = readFileSync(gamePath, 'utf8');
const guarded = scaffolded.replace(
  '    super(options);\n',
  "    super(options);\n    if ((options as { rounds?: number }).rounds !== 3) throw new Error('The declared default of rounds was not filled.');\n",
);
if (guarded === scaffolded) throw new Error('The scaffolded game.ts no longer has a `super(options);` line to guard; update this test.');
writeFileSync(gamePath, guarded);

function bench() {
  const { NODE_ENV: _unset, ...env } = process.env;
  // A hang guard, not a budget: a bench that never ends fails this file instead of holding it open.
  const ran = spawnSync(process.execPath, [RUN, game], { encoding: 'utf8', env, timeout: 300_000 });
  return { status: ran.status, output: `${ran.stdout}${ran.stderr}` };
}

function fixedRows(output) {
  const section = output.split('## Fixed')[1] ?? '';
  return section
    .split('\n')
    .filter((line) => line.startsWith('| dev-game |'))
    .map((line) => {
      const cells = line.split('|').map((cell) => cell.trim());
      return [cells[2], Number(cells[3]), cells.at(-2)];
    });
}

const first = bench();
const second = bench();

describe('the bot benchmark', () => {
  it('runs to the end', () => {
    expect(first.output).not.toMatch(/Error/);
    expect(first.status).toBe(0);
  });

  it("starts the game with boardsmith.json's declared option defaults", () => {
    expect(first.output).not.toContain('The declared default of rounds was not filled.');
  });

  it('measures in production mode though it was started without NODE_ENV', () => {
    expect(first.output).toContain('Mode: production');
  });

  it('searches an early, a middle and a late position', () => {
    expect(fixedRows(first.output).map(([position]) => position.split(' ')[0])).toEqual(['early', 'middle', 'late']);
  });

  it('runs the fixed search for exactly its step count, and chooses the same move each run', () => {
    expect(fixedRows(first.output).map(([, steps]) => steps)).toEqual([300, 300, 300]);
    expect(fixedRows(second.output)).toEqual(fixedRows(first.output));
  });
});
