import { describe, it, expect, afterEach, vi } from 'vitest';
import { join, resolve, win32 } from 'node:path';
import { designRecordPath, installedBoardSmithPath, resolveDesignRelative } from './project-paths.js';
import { stubHome } from '../../testing/home.test-helper.js';

const project = resolve('/work', 'game');

describe('designRecordPath — the one rule for a path written in a design record', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('reads what design/ owns from design/: the rulebook, the chunks, the run logs and every named ledger', () => {
    expect(designRecordPath(project, 'rulebook/08-combat.md')).toBe('design/rulebook/08-combat.md');
    expect(designRecordPath(project, 'chunks/a/evidence/x.mjs')).toBe('design/chunks/a/evidence/x.mjs');
    expect(designRecordPath(project, 'run-log/a.md')).toBe('design/run-log/a.md');
    for (const ledger of ['SKETCH.md', 'RULINGS.md', 'DECISIONS.md', 'CONSTRAINTS.md', 'QUESTIONS.md', 'FILINGS.md', 'RUN.md']) {
      expect(designRecordPath(project, ledger)).toBe(`design/${ledger}`);
    }
  });

  it('reads a path that climbs out of design/ with ../ from design/, so ../src/x.ts is the project\'s src/x.ts', () => {
    expect(designRecordPath(project, '../src/rules/world.ts')).toBe('src/rules/world.ts');
    expect(designRecordPath(project, '../old/lib/combat.pm')).toBe('old/lib/combat.pm');
  });

  it('reads everything else from the project root', () => {
    expect(designRecordPath(project, 'src/rules/world.ts')).toBe('src/rules/world.ts');
    expect(designRecordPath(project, 'tests/a.test.ts')).toBe('tests/a.test.ts');
    expect(designRecordPath(project, 'design/chunks/a/evidence/x.png')).toBe('design/chunks/a/evidence/x.png');
    expect(designRecordPath(project, 'boardsmith.json')).toBe('boardsmith.json');
    expect(designRecordPath(project, '.boardsmith/scratch/probe.mjs')).toBe('.boardsmith/scratch/probe.mjs');
  });

  it('reads ~/ as the home directory and an absolute path as itself', () => {
    stubHome(resolve('/work'));
    expect(designRecordPath(project, '~/game/tests/food.test.ts')).toBe('tests/food.test.ts');
    expect(designRecordPath(project, '~/BoardSmith/src/engine/game.ts')).toBeUndefined();
    expect(designRecordPath(project, join(project, 'src', 'a.ts'))).toBe('src/a.ts');
    expect(designRecordPath(project, '/tmp/driver.mjs')).toBeUndefined();
  });

  it('is undefined for a path that leaves the project, whichever base it is read from', () => {
    expect(designRecordPath(project, '../../elsewhere.md')).toBeUndefined();
    expect(designRecordPath(project, 'rulebook/../../../x.md')).toBeUndefined();
    expect(designRecordPath(project, 'src/../../x.ts')).toBeUndefined();
  });

  it('agrees with resolveDesignRelative, which gives the same place as an absolute path', () => {
    for (const written of ['rulebook/a.md', '../src/a.ts', 'src/a.ts', 'DECISIONS.md', 'boardsmith.json']) {
      expect(resolveDesignRelative(project, written)).toBe(join(project, designRecordPath(project, written)!));
    }
  });
});

describe('installedBoardSmithPath — a path that names BoardSmith\'s own source (#432)', () => {
  it('names the file inside the installed package for either spelling of it', () => {
    for (const written of ['../node_modules/@boardsmith/engine/src/engine/flow/engine.ts', 'node_modules/@boardsmith/engine/src/engine/flow/engine.ts']) {
      expect(installedBoardSmithPath(designRecordPath(project, written)!)).toBe('src/engine/flow/engine.ts');
    }
  });

  it('is undefined for the project\'s own files and for another installed package', () => {
    for (const rel of ['src/rules/game.ts', 'design/chunks/a/evidence/x.mjs', 'node_modules/boardsmith-extra/a.ts', 'node_modules/vue/index.js', 'node_modules/@boardsmith/engine']) {
      expect(installedBoardSmithPath(rel)).toBeUndefined();
    }
  });
});

describe('relChunkMdPath — the name a chunk\'s CHUNK.md goes by in design records (#2041)', () => {
  afterEach(() => {
    vi.doUnmock('node:path');
    vi.resetModules();
  });

  it('uses / on Windows too, so ledger-check finds the chunk a pinned citation belongs to', async () => {
    vi.doMock('node:path', () => ({ ...win32, default: win32 }));
    vi.resetModules();
    // Dynamic import: loads project-paths against the Windows path module mocked above.
    const { relChunkMdPath } = await import('./project-paths.js');
    expect(relChunkMdPath('game-end')).toBe('chunks/game-end/CHUNK.md');
  });
});
