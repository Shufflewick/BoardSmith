import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { promises as fs, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { COVERAGE_SETUP, countsAt, coverageEnv, decodeMappings, readCoverage, type FileCoverage } from './test-step-coverage.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { INSTALLED_MODULES } from '../../testing/installed-modules.test-helper.js';

describe('countsAt', () => {
  it('gives each offset the count of the innermost range around it, and 0 outside them all', () => {
    const ranges: Array<[number, number, number]> = [[0, 100, 1], [10, 50, 1], [20, 30, 0], [60, 90, 0]];
    expect(countsAt(ranges, [5, 15, 25, 30, 55, 70, 95, 120])).toEqual([1, 1, 0, 1, 1, 0, 1, 0]);
  });

  it('lets the later of two ranges with the same extent win, as V8 means a block inside its function', () => {
    expect(countsAt([[0, 10, 1], [0, 10, 0]], [5])).toEqual([0]);
  });
});

describe('decodeMappings', () => {
  it('reads each segment as a generated column with its original line and column', () => {
    expect(decodeMappings('AAAA,EAAE;AACF,IAAI,CAAC;gBAAgBA,C')).toEqual([
      [[0, 0, 0], [2, 0, 2]],
      [[0, 1, 0], [4, 1, 4], [5, 1, 5]],
      [[16, 1, 21]],
    ]);
  });
  it('refuses a character that is not base64, naming it', () => {
    expect(() => decodeMappings('AA!A')).toThrow('holds "!", which is not base64');
  });
});

describe('readCoverage: an unreadable coverage file (#1110)', () => {
  it('names the file rather than saying the run wrote nothing', async () => {
    const tree = tempTree('bs-coverage-unreadable-');
    const dir = realpathSync(tree);
    const test = join(dir, 'a.test.ts');
    await fs.writeFile(test, '');
    const coverage = join(dir, 'coverage', `${encodeURIComponent(test)}.json`);
    await fs.mkdir(coverage, { recursive: true });
    await expect(readCoverage(join(dir, 'coverage'), dir, test, 'a.test.ts')).rejects.toThrow(`Could not read ${coverage} (EISDIR)`);
  });

  it('says the run wrote nothing when the test file itself is gone', async () => {
    const tree = tempTree('bs-coverage-unreadable-');
    const dir = realpathSync(tree);
    await expect(readCoverage(join(dir, 'coverage'), dir, join(dir, 'gone.test.ts'), 'gone.test.ts')).rejects.toThrow(
      'The run that records which game code gone.test.ts runs wrote nothing for it',
    );
  });
});

describe('readCoverage of a module that runs as more than one script (#1937)', () => {
  const CONFIG = `import { defineConfig } from 'vitest/config';
import vue from '@vitejs/plugin-vue';
export default defineConfig({ plugins: [vue()], test: { environment: 'jsdom', include: ['tests/**/*.test.ts'], setupFiles: ['./coverage-setup.mjs'] } });
`;
  async function recordCoverage(files: Record<string, string>): Promise<FileCoverage> {
    const project = realpathSync(tempTree('bs-coverage-scripts-'));
    for (const [path, text] of Object.entries({ 'vitest.config.ts': CONFIG, 'coverage-setup.mjs': COVERAGE_SETUP, ...files })) {
      await fs.mkdir(dirname(join(project, path)), { recursive: true });
      await fs.writeFile(join(project, path), text);
    }
    await fs.symlink(INSTALLED_MODULES, join(project, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    const coverageDir = join(project, 'coverage');
    await fs.mkdir(coverageDir);
    execFileSync(process.execPath, [join(INSTALLED_MODULES, 'vitest', 'vitest.mjs'), 'run'], {
      cwd: project,
      env: { ...process.env, ...coverageEnv(coverageDir, project) },
      stdio: 'pipe',
    });
    return readCoverage(coverageDir, project, join(project, 'tests/run.test.ts'), 'tests/run.test.ts');
  }

  const component = (name: string, script: string, template: string) => `<script setup lang="ts">
${script}
</script>

<template>
  ${template}
</template>

<style scoped>
.${name} { color: red; }
</style>
`;

  it('finds a click handler no test clicks never ran, though a test loaded its component with a scoped style', async () => {
    const coverage = await recordCoverage({
      'src/ui/Shown.vue': component('shown', 'const props = defineProps<{ n: number }>();', '<p class="shown">{{ props.n * 2 }}</p>'),
      'src/ui/Counter.vue': component(
        'counter',
        `import { ref } from 'vue';
const count = ref(0);
function bump(): void {
  count.value = count.value + 1;
}`,
        '<button class="counter" @click="bump">{{ count }}</button>',
      ),
      'tests/run.test.ts': `import { it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import Shown from '../src/ui/Shown.vue';
it('starts at zero', async () => {
  const { default: Counter } = await import('../src/ui/Counter.vue');
  expect(mount(Counter).find('.counter').text()).toBe('0');
});
it('shows double', () => { expect(mount(Shown, { props: { n: 2 } }).find('.shown').text()).toBe('4'); });
`,
    });
    expect(coverage.runs('src/ui/Counter.vue', 5, 16)).toMatchObject({ ran: false, tests: [] });
    expect(coverage.runs('src/ui/Shown.vue', 6, 26)).toMatchObject({ ran: true, tests: [1] });
  }, 60_000);

  it('charges code to the test that ran it, though a later test loads the module again', async () => {
    const coverage = await recordCoverage({
      'src/game.ts': `export function bump(n: number): number {
  return n + 1;
}
`,
      'tests/run.test.ts': `import { it, expect, vi } from 'vitest';
import { bump } from '../src/game.ts';
it('bumps', () => { expect(bump(1)).toBe(2); });
it('reloads', async () => {
  vi.resetModules();
  expect(typeof (await import('../src/game.ts')).bump).toBe('function');
});
`,
    });
    expect(coverage.runs('src/game.ts', 2, 9)).toMatchObject({ ran: true, tests: [0] });
  }, 60_000);
});
