import { expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { INSTALLED_MODULES } from '../testing/installed-modules.test-helper.js';

export const VUE_TSC = join(INSTALLED_MODULES, 'vue-tsc/bin/vue-tsc.js');

interface VueTscRun {
  readonly status: number | null;
  readonly stdout: string | null;
  readonly stderr: string | null;
  readonly error?: Error;
}

// A failed run with no `error TS` line compiled nothing, so throw rather than return an empty list (#287).
export function vueTscErrorLines(run: VueTscRun): string[] {
  const output = `${run.stdout ?? ''}${run.stderr ?? ''}`;
  const errors = output.split('\n').filter((line) => /error TS\d+:/.test(line));
  if (run.error || (run.status !== 0 && errors.length === 0)) {
    throw new Error(
      `vue-tsc did not run, so nothing was type-checked. Repeat with \`node ${VUE_TSC} --noEmit\` ` +
        `to see why.\n${run.error ? `${run.error.message}\n` : ''}${output}`,
    );
  }
  return errors;
}

export function expectCleanCompile(root: string, project: string, compiling: string, remedy: string): void {
  const errors = vueTscErrorLines(
    spawnSync(process.execPath, [VUE_TSC, '--noEmit', '-p', project], { cwd: root, encoding: 'utf8' }),
  );
  expect(
    errors,
    errors.length === 0
      ? ''
      : `vue-tsc reports ${errors.length} error(s) compiling ${compiling}. ${remedy} Repeat the run with:\n` +
        `  cd ${root} && node ${VUE_TSC} --noEmit -p ${project}\n\n` +
        errors.join('\n'),
  ).toEqual([]);
}
