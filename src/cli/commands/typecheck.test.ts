import { describe, it, expect, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { spawnCli } from '../spawn-cli.test-helper.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { INSTALLED_MODULES } from '../../testing/installed-modules.test-helper.js';
import { typeCheckProject } from './validate.js';
import { commandBuildDirs } from '../lib/command-build-dirs.test-helper.js';
import { gameTsConfig } from '../lib/game-tsconfig.test-helper.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const CLEAN_TS = "export const answer: number = 42;\n";
const BAD_TS = "export const answer: string = 42;\n";
const CLEAN_VUE = '<script setup lang="ts">\nconst count: number = 1;\n</script>\n\n<template><p>{{ count }}</p></template>\n';
const BAD_VUE = '<script setup lang="ts">\nconst count: number = \'one\';\n</script>\n\n<template><p>{{ count }}</p></template>\n';

const TSCONFIG = {
  compilerOptions: {
    target: 'ES2022',
    module: 'ESNext',
    moduleResolution: 'bundler',
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    types: [],
  },
  include: ['src/**/*.ts', 'src/**/*.vue'],
};

async function writeTree(root: string, files: Record<string, string>): Promise<string> {
  for (const [path, content] of Object.entries(files)) {
    await fs.mkdir(join(root, path, '..'), { recursive: true });
    await fs.writeFile(join(root, path), content);
  }
  await fs.symlink(INSTALLED_MODULES, join(root, 'node_modules'), 'dir');
  return root;
}

async function workspace(files: Record<string, string>): Promise<string> {
  const tree = tempTree('bs-typecheck-');
  return writeTree(join(tree, 'boardsmith'), {
    'tsconfig.json': JSON.stringify(TSCONFIG),
    'src/stepped/answer.ts': CLEAN_TS,
    'src/ui/Counter.vue': CLEAN_VUE,
    'src/stepped/answer.test.ts':
      "import { it, expect } from 'vitest';\nimport { answer } from './answer.js';\nit('answers', () => { expect(answer).toBe(42); });\n",
    ...files,
  });
}

const CARD_VUE = '<script setup lang="ts">\ndefineProps<{ name: string }>();\n</script>\n\n<template><p>{{ name }}</p></template>\n';
const BOARD_VUE = '<script setup lang="ts">\nimport Card from \'./Card.vue\';\n</script>\n\n<template><Card name="ace" role="button" /></template>\n';

async function game(tsconfig: Record<string, unknown> = {}): Promise<string> {
  const tree = tempTree('bs-typecheck-game-');
  return writeTree(join(tree, 'game'), {
    'boardsmith.json': JSON.stringify({ name: 'game' }),
    'tsconfig.json': JSON.stringify({ ...TSCONFIG, ...tsconfig }),
    'src/ui/Card.vue': CARD_VUE,
    'src/ui/Board.vue': BOARD_VUE,
  });
}

describe('boardsmith typecheck', () => {
  it('passes a workspace with no type errors', async () => {
    const run = await spawnCli(['typecheck'], await workspace({}));
    expect(run.stdout + run.stderr).not.toMatch(/error TS/);
    expect(run.code).toBe(0);
  });

  it('fails on a type error in a .ts file, and names it', async () => {
    const run = await spawnCli(['typecheck'], await workspace({ 'src/stepped/answer.ts': BAD_TS }));
    expect(run.stdout + run.stderr).toMatch(/src\/stepped\/answer\.ts.*error TS2322/);
    expect(run.code).not.toBe(0);
  });

  it('fails on a type error in a .vue <script setup> block, and names it', async () => {
    const run = await spawnCli(['typecheck'], await workspace({ 'src/ui/Counter.vue': BAD_VUE }));
    expect(run.stdout + run.stderr).toMatch(/src\/ui\/Counter\.vue.*error TS2322/);
    expect(run.code).not.toBe(0);
  });
});

describe('boardsmith typecheck in a game', () => {
  it('fails on a prop the component does not declare, though the game tsconfig leaves the check off', async () => {
    const dir = await game();
    const run = await spawnCli(['typecheck'], dir);
    expect(run.stdout + run.stderr).toMatch(/src\/ui\/Board\.vue.*error TS2353.*'role'/);
    expect(run.code).not.toBe(0);
    expect(commandBuildDirs(dir, 'typecheck')).toEqual([]);
  });

  it("passes a game whose tsconfig emits to an outDir and sets no rootDir, as the scaffold's does", async () => {
    const dir = await game({
      compilerOptions: { ...TSCONFIG.compilerOptions, noEmit: undefined, declaration: true, outDir: './dist' },
      include: ['src/**/*.ts'],
    });
    await fs.writeFile(join(dir, 'src', 'answer.ts'), CLEAN_TS);
    const run = await spawnCli(['typecheck'], dir);
    expect(run.stdout + run.stderr).not.toMatch(/error TS/);
    expect(run.code).toBe(0);
  });

  it('passes a data attribute on a native element, which HTML allows on any element', async () => {
    const dir = await game({ include: ['src/ui/Tile.vue'] });
    await fs.writeFile(join(dir, 'src', 'ui', 'Tile.vue'), '<template><button data-square="a1">a1</button></template>\n');
    const run = await spawnCli(['typecheck'], dir);
    expect(run.stdout + run.stderr).not.toMatch(/error TS/);
    expect(run.code).toBe(0);
  });

  it("keeps the game's own data attributes beside data-*", async () => {
    const dir = await game({ vueCompilerOptions: { dataAttributes: ['role'] } });
    const run = await spawnCli(['typecheck'], dir);
    expect(run.stdout + run.stderr).not.toMatch(/error TS/);
    expect(run.code).toBe(0);
  });

  it("keeps data attributes the game's tsconfig inherits through extends", async () => {
    const dir = await game();
    await fs.writeFile(join(dir, 'tsconfig.base.json'), JSON.stringify({ ...TSCONFIG, vueCompilerOptions: { dataAttributes: ['role'] } }));
    await fs.writeFile(join(dir, 'tsconfig.json'), JSON.stringify({ extends: './tsconfig.base.json' }));
    const run = await spawnCli(['typecheck'], dir);
    expect(run.stdout + run.stderr).not.toMatch(/error TS/);
    expect(run.code).toBe(0);
  });

  it("passes a test that imports node:fs under the scaffold's tsconfig (#2124)", async () => {
    const dir = await writeTree(join(tempTree('bs-typecheck-scaffold-'), 'game'), {
      'boardsmith.json': JSON.stringify({ name: 'game' }),
      'tsconfig.json': gameTsConfig(),
      'tests/reads.test.ts': "import { readFileSync } from 'node:fs';\nexport const text: string = readFileSync('x', 'utf8');\n",
    });
    const run = await spawnCli(['typecheck'], dir);
    expect(run.stdout + run.stderr).not.toMatch(/error TS/);
    expect(run.code).toBe(0);
  });

  it('names tsconfig.json, not the file it generates, in what the compiler says about the config', async () => {
    const run = await spawnCli(['typecheck'], await game({ include: ['nothing/**/*.ts'] }));
    expect(run.stdout).toContain("config file 'tsconfig.json'");
    expect(run.stdout).not.toContain('.boardsmith');
    expect(run.code).not.toBe(0);
  });

  it('refuses a tsconfig that turns the check off, saying why', async () => {
    const run = await spawnCli(['typecheck'], await game({ vueCompilerOptions: { checkUnknownProps: false } }));
    expect(run.stderr).toContain('checkUnknownProps');
    expect(run.stderr).toContain('Remove');
    expect(run.code).not.toBe(0);
  });

  it('fails validate\'s type check on the same undeclared prop', async () => {
    const { result } = await typeCheckProject(await game());
    expect(result.passed).toBe(false);
    expect(result.details?.join('\n')).toMatch(/Board\.vue.*'role'/);
  });
});

describe('boardsmith test in the BoardSmith repository', () => {
  it('type-checks first, then runs the tests', async () => {
    const run = await spawnCli(['test'], await workspace({}));
    expect(run.stdout).toContain('answer.test.ts');
    expect(run.code).toBe(0);
  });

  it('runs no test at all when the type check fails', async () => {
    const run = await spawnCli(['test'], await workspace({ 'src/stepped/answer.ts': BAD_TS }));
    expect(run.stdout + run.stderr).toMatch(/error TS2322/);
    expect(run.stdout + run.stderr).toContain('boardsmith typecheck');
    expect(run.stdout).not.toContain('answer.test.ts');
    expect(run.code).not.toBe(0);
  });
});
