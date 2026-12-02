// Proven by running fallow, not by re-deriving CRAP here: a copied formula would agree with itself forever.

import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tempTree } from '../src/testing/temp-tree.test-helper.ts';
import { toolCommand } from '../src/cli/lib/run-tool.ts';
import fallowrc from '../.fallowrc.json';

const HEALTH = fallowrc.health;

// A chain of || is one cognitive step but cc decision points, so cc moves without tripping maxCognitive.
function functionOfComplexity(name, cc) {
  const operands = Array.from({ length: cc }, (_, i) => `n === ${i}`).join(' || ');
  return `export function ${name}(n: number): boolean {\n  return ${operands};\n}\n`;
}

function healthFindings(source) {
  const dir = tempTree('fallow-gate-honesty-');
  writeFileSync(
    path.join(dir, '.fallowrc.json'),
    JSON.stringify({ entry: ['src/main.ts'], health: HEALTH }),
  );
  mkdirSync(path.join(dir, 'src'));
  writeFileSync(path.join(dir, 'src', 'main.ts'), source);

  const { command, commandArgs } = toolCommand('fallow', ['health', '--complexity', '--format', 'json'], dir);
  const run = spawnSync(command, commandArgs, {
    cwd: dir,
    encoding: 'utf8',
  });
  const start = run.error ? -1 : run.stdout.indexOf('{');
  if (start === -1) {
    throw new Error(
      `fallow did not report: ${run.error?.message || run.stderr || run.stdout}\n`
        + '`boardsmith audit` runs this same binary. Install it with `npm install`.',
    );
  }
  return JSON.parse(run.stdout.slice(start)).findings;
}

describe('the audit gate enforces the complexity ceiling it advertises (#277)', () => {
  it('states its thresholds in .fallowrc.json instead of inheriting fallow defaults', () => {
    expect(HEALTH, '.fallowrc.json has no `health` block, so the gate runs on fallow defaults').toBeDefined();
    expect(typeof HEALTH.maxCyclomatic).toBe('number');
  });

  it(`is silent on a function at cyclomatic ${HEALTH?.maxCyclomatic}`, () => {
    expect(healthFindings(functionOfComplexity('atCeiling', HEALTH.maxCyclomatic))).toEqual([]);
  });

  it(`reports a function at cyclomatic ${HEALTH?.maxCyclomatic + 1}, and the advice is to split it`, () => {
    const ceiling = HEALTH.maxCyclomatic;
    const findings = healthFindings(functionOfComplexity('overCeiling', ceiling + 1));

    expect(findings).toHaveLength(1);
    expect(findings[0].name).toBe('overCeiling');
    expect(findings[0].cyclomatic).toBe(ceiling + 1);
    expect(findings[0].exceeded).toBe('cyclomatic');

    // CRAP here is estimated from the module graph, so fallow's add-tests advice cannot be acted on.
    expect(findings[0].actions.map((action) => action.type)).not.toContain('add-tests');
    expect(findings[0]).not.toHaveProperty('crap');
  });
});
