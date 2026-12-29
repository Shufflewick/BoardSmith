import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { buildCommand, buildProject, outDirRefusal } from './build.js';
import { steppedProject } from './stepped-project.test-helper.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';

function rulesSource(maxPlayers: number): string {
  return `import { defineSchema, rulesFor, value } from '@boardsmith/engine/stepped';
const rules = rulesFor(defineSchema({ turn: value<number>() }));
export const game = rules.game({ name: 'Fixture', players: { min: 3, max: ${maxPlayers} }, setup: () => ({ turn: 1 }), moves: {}, after: (_, { end }) => end({ draw: true }) });
`;
}

function customRulesProject(decoy: boolean): string {
  // One level down, so a test can hand build a folder holding the project that is still its own.
  const tree = tempTree('boardsmith-build-rules-path-');
  const dir = join(tree, 'game');
  renameSync(steppedProject(), dir);
  const config = JSON.parse(readFileSync(join(dir, 'boardsmith.json'), 'utf-8')) as Record<string, unknown>;
  writeFileSync(join(dir, 'boardsmith.json'), JSON.stringify({ ...config, paths: { rules: 'custom/rules' } }));
  mkdirSync(join(dir, 'custom', 'rules'), { recursive: true });
  writeFileSync(join(dir, 'custom', 'rules', 'index.ts'), rulesSource(5));
  if (decoy) writeFileSync(join(dir, 'src', 'rules', 'index.ts'), rulesSource(9));
  else rmSync(join(dir, 'src', 'rules'), { recursive: true });
  return dir;
}

async function buildIn(dir: string): Promise<unknown> {
  const originalCwd = process.cwd();
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  process.chdir(dir);
  try {
    await buildCommand({});
    return undefined;
  } catch (thrown) {
    return thrown;
  } finally {
    process.chdir(originalCwd);
    log.mockRestore();
  }
}

function builtManifest(dir: string): { playerCount?: { min: number; max: number } } {
  return JSON.parse(readFileSync(join(dir, 'dist', 'boardsmith.json'), 'utf-8'));
}

function builtRules(dir: string): string {
  return readFileSync(join(dir, 'dist', 'rules.js'), 'utf-8');
}

const onlyCustom = customRulesProject(false);
mkdirSync(join(onlyCustom, 'public'));
for (const file of ['tutorial.html', 'world.html']) writeFileSync(join(onlyCustom, 'public', file), 'mine');
const onlyCustomError = await buildIn(onlyCustom);

const withStale = customRulesProject(false);
mkdirSync(join(withStale, 'dist'), { recursive: true });
writeFileSync(join(withStale, 'dist', 'boardsmith.json'), JSON.stringify({ engineRevision: 1 }));
writeFileSync(join(withStale, 'dist', 'removed-from-public.png'), '');
const withStaleError = await buildIn(withStale);

const withDecoy = customRulesProject(true);
const withDecoyError = await buildIn(withDecoy);

describe('boardsmith build honours paths.rules (#531)', () => {
  it('builds a project whose rules live only at paths.rules', () => {
    expect(onlyCustomError).toBeUndefined();
    expect(builtManifest(onlyCustom).playerCount).toEqual({ min: 3, max: 5 });
  });

  it('builds the rules paths.rules names, not an old src/rules beside them', () => {
    expect(withDecoyError).toBeUndefined();
    expect(builtManifest(withDecoy).playerCount).toEqual({ min: 3, max: 5 });
    expect(builtRules(withDecoy)).not.toMatch(/max:\s*9/);
  });
});

describe('boardsmith build stops by throwing, so a command running it stops too (#532)', () => {
  it('rejects naming the rules entry it looked for when paths.rules points nowhere', async () => {
    const dir = customRulesProject(false);
    writeFileSync(
      join(dir, 'boardsmith.json'),
      JSON.stringify({ name: 'fixture', backend: 'table', paths: { rules: 'missing/rules' } }),
    );
    await expect(buildProject(dir, {})).rejects.toThrow(join(dir, 'missing', 'rules', 'index.ts'));
  });
});

describe('boardsmith build empties its output folder, and only a build output folder (#842)', () => {
  it('leaves no file from an earlier build in the output', () => {
    expect(withStaleError).toBeUndefined();
    expect(existsSync(join(withStale, 'dist', 'removed-from-public.png'))).toBe(false);
    expect(builtManifest(withStale).playerCount).toEqual({ min: 3, max: 5 });
  });

  it('refuses the project folder as --out-dir and deletes nothing', async () => {
    const dir = customRulesProject(false);
    await expect(buildProject(dir, { outDir: dir })).rejects.toThrow(/project folder/);
    expect(existsSync(join(dir, 'custom', 'rules', 'index.ts'))).toBe(true);
  });

  it('refuses a folder holding the project as --out-dir and deletes nothing', async () => {
    const dir = customRulesProject(false);
    await expect(buildProject(dir, { outDir: join(dir, '..') })).rejects.toThrow(/project folder/);
    expect(existsSync(join(dir, 'custom', 'rules', 'index.ts'))).toBe(true);
  });

  it('refuses a symlink as --out-dir, here to the project, and deletes nothing', async () => {
    const dir = customRulesProject(false);
    const link = join(dir, '..', 'link-to-game');
    symlinkSync(dir, link);
    await expect(buildProject(dir, { outDir: link })).rejects.toThrow(/symlink/);
    expect(existsSync(link)).toBe(true);
    expect(existsSync(join(dir, 'custom', 'rules', 'index.ts'))).toBe(true);
  });

  // macOS's default disk ignores letter case; elsewhere the upper-cased path is another folder.
  const caseProject = customRulesProject(false);
  it.skipIf(!existsSync(caseProject.toUpperCase()))('refuses the project folder named in other letter case', async () => {
    await expect(buildProject(caseProject, { outDir: caseProject.toUpperCase() })).rejects.toThrow(/project folder/);
    expect(existsSync(join(caseProject, 'custom', 'rules', 'index.ts'))).toBe(true);
  });

  it('refuses the filesystem root as holding the project', () => {
    // The pure check only: a build is never run against `/`.
    expect(outDirRefusal(customRulesProject(false), '/')).toMatch(/project folder or a folder holding it/);
  });

  it('refuses a file as --out-dir and leaves it', async () => {
    const dir = customRulesProject(false);
    const out = join(dir, 'out.txt');
    writeFileSync(out, 'keep me');
    await expect(buildProject(dir, { outDir: out })).rejects.toThrow(/is a file, not a folder/);
    expect(readFileSync(out, 'utf-8')).toBe('keep me');
  });

  it('refuses a folder that is not an earlier build output and deletes nothing', async () => {
    const dir = customRulesProject(false);
    const out = join(dir, 'notes');
    mkdirSync(out);
    writeFileSync(join(out, 'todo.txt'), 'keep me');
    await expect(buildProject(dir, { outDir: out })).rejects.toThrow(/holds no boardsmith\.json that a build wrote/);
    expect(readFileSync(join(out, 'todo.txt'), 'utf-8')).toBe('keep me');
  });

  it('refuses another game\'s project folder, whose boardsmith.json no build wrote', () => {
    const dir = customRulesProject(false);
    const other = join(dir, '..', 'other-game');
    mkdirSync(other);
    writeFileSync(join(other, 'boardsmith.json'), JSON.stringify({ name: 'other', backend: 'realtime' }));
    expect(outDirRefusal(dir, other)).toMatch(/does not look like an earlier build output/);
  });
});

describe('boardsmith build writes dist/ as publish uploads it (#2228)', () => {
  it('writes the manifest, the rules and the page at the root, with every file publish sends and no other', () => {
    const dist = join(onlyCustom, 'dist');
    expect(['boardsmith.json', 'rules.js', 'index.html'].map((file) => existsSync(join(dist, file)))).toEqual([true, true, true]);
    expect(['manifest.json', 'rules', 'ui'].map((file) => existsSync(join(dist, file)))).toEqual([false, false, false]);
  });

  it.each(['rules.js', 'Index.html', 'boardsmith.json'])('refuses public/%s, which would replace the file the build writes there, leaving the earlier dist/', async (name) => {
    const dir = customRulesProject(false);
    mkdirSync(join(dir, 'public'));
    writeFileSync(join(dir, 'public', name), 'mine');
    mkdirSync(join(dir, 'dist'));
    writeFileSync(join(dir, 'dist', 'boardsmith.json'), JSON.stringify({ engineRevision: 1 }));
    await expect(buildProject(dir, {})).rejects.toThrow(`${join(realpathSync(dir), 'public', name)} has the name of a file the build writes at the same place. Rename it.`);
    expect(existsSync(join(dir, 'dist', 'boardsmith.json'))).toBe(true);
  });

  it('packs a public/ file named as one only another kind of game builds', () => {
    expect(['tutorial.html', 'world.html'].map((file) => readFileSync(join(onlyCustom, 'dist', file), 'utf-8'))).toEqual(['mine', 'mine']);
  });
});

describe('boardsmith build refuses a linked folder in public/ (#1114)', () => {
  it('names the link and leaves the earlier dist/ untouched, since publish cannot follow it once copied to dist/', async () => {
    const dir = customRulesProject(false);
    mkdirSync(join(dir, 'art'));
    mkdirSync(join(dir, 'public'));
    symlinkSync(join(dir, 'art'), join(dir, 'public', 'cards'), 'dir');
    mkdirSync(join(dir, 'dist'), { recursive: true });
    writeFileSync(join(dir, 'dist', 'rules.js'), 'earlier build');
    await expect(buildProject(dir, {})).rejects.toThrow(
      `${join(dir, 'public', 'cards')} is a link to a folder, and links are followed only to files. Replace the link with a copy of what it should point to.`,
    );
    expect(readFileSync(join(dir, 'dist', 'rules.js'), 'utf-8')).toBe('earlier build');
  });
});
