import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { checkers } from '../../next/examples/checkers.js';
import { table } from '../../next/testing.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { nextGameChecks, projectNextGame, RECORDINGS_DIR } from './next-game.js';

// The project bundles these by path; this links the tests to them, loading nothing (#1415).
import.meta.glob(['../../next/*.ts', '../../next/examples/*.ts']);

// Random moves through a hosted world take seconds alone and can pass Vitest's default under full-suite load. A hang guard, not a budget.
vi.setConfig({ testTimeout: 90_000 });

function project(rules: string, recordings: Record<string, unknown> = {}, backend = 'table'): string {
  const dir = tempTree('boardsmith-next-game-');
  writeFileSync(join(dir, 'boardsmith.json'), JSON.stringify({ name: 'example', backend, description: 'An example.' }));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'example', version: '1.0.0' }));
  mkdirSync(join(dir, 'src', 'rules'), { recursive: true });
  writeFileSync(join(dir, 'src', 'rules', 'index.ts'), rules);
  mkdirSync(join(dir, RECORDINGS_DIR), { recursive: true });
  for (const [name, recording] of Object.entries(recordings)) writeFileSync(join(dir, RECORDINGS_DIR, name), JSON.stringify(recording));
  return dir;
}

const played = table(checkers, { seats: 2, seed: 'kept' });
played.play(1, 'move', { piece: Object.keys(played.data.pieces).find((id) => played.data.pieces[id]!.square === 'b6')!, path: ['a5'] });
const recording = played.recording();

const exported = `export { checkers as game } from ${JSON.stringify(fileURLToPath(new URL('../../next/examples/checkers.ts', import.meta.url)))};\n`;
const kept = project(exported, { 'opening.json': recording });
const keptGame = await projectNextGame(kept, 'test');
const changed = project(exported, { 'opening.json': { ...recording, data: {} } });
const changedGame = await projectNextGame(changed, 'test');
const hall = project(`export { hall as game } from ${JSON.stringify(fileURLToPath(new URL('../../next/examples/hall.ts', import.meta.url)))};\n`, {}, 'world');
const hallGame = await projectNextGame(hall, 'test');

describe("the engine's checks of a boardsmith/next game", () => {
  it('passes a game whose recorded games still replay, and says what it checked', () => {
    expect(nextGameChecks(kept, keptGame!)).toEqual([
      'The manifest derives from the rules.',
      expect.stringMatching(/^Random games reached \d+ positions with no hidden information leaked; the largest state was \d+ of 8323072 bytes\.$/),
      `Replayed ${join(RECORDINGS_DIR, 'opening.json')}.`,
      'The tutorial plays through its 2 steps.',
    ]);
  });

  it('fails naming the recorded game that no longer reaches its position', () => {
    expect(() => nextGameChecks(changed, changedGame!)).toThrow(`${join(RECORDINGS_DIR, 'opening.json')}: The recording ended in another position`);
  });

  it('refuses, saying what to export, a project whose rules declare no boardsmith/next game', async () => {
    const other = project(`export const game = 'not this';\n`);
    await expect(projectNextGame(other, 'test')).rejects.toThrow(/must export the game as game, declared with boardsmith\/next/);
  });

  it('plays a world declared "backend": "world" through a hosted world', () => {
    expect(nextGameChecks(hall, hallGame!)).toEqual([
      'The manifest derives from the rules.',
      expect.stringMatching(/^Random moves in a hosted world reached \d+ positions, each loading only what it reached, with no hidden information leaked\.$/),
      `No recorded games in ${RECORDINGS_DIR}/.`,
    ]);
  });
});
