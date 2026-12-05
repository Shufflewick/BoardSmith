import { describe, it, expect } from 'vitest';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { GameRunner } from '../runtime/index.js';
import type { GameStateSnapshot } from '../runtime/index.js';
import { executeOp, type OpSuccessFields } from './stateless-ops.js';
import { searchBotPosition, type SearchPosition } from './bot-position.js';
import { succeeded, suggestedMoveOp } from './op-result.test-helper.js';
import { handsDefinition, HandsGame, PeekingHandsGame, ValueCard } from './bot-position.test-helper.js';

// Bundled for the browser at collection time, so a Node built-in on the search path fails the build (#1943, #354).
const browserBundle = (await build({
  stdin: {
    contents: "export { searchBotPosition } from './bot-position.ts'; export { handsDefinition } from './bot-position.test-helper.ts';",
    resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'browser',
  write: false,
})).outputFiles[0].text;

const gameOptions = { playerCount: 2, seed: 'bs1943-hands' };

type Suggestion = OpSuccessFields['botSuggest'];

function searchInWorker(positionText: string, level: string, seed: string): Promise<Suggestion> {
  const source = `
    const { parentPort, workerData } = require('node:worker_threads');
    import('data:text/javascript;base64,' + workerData.bundle)
      .then(({ searchBotPosition, handsDefinition }) =>
        searchBotPosition(handsDefinition, JSON.parse(workerData.positionText), workerData.level, workerData.seed))
      .then((found) => parentPort.postMessage({ found: JSON.stringify(found) }))
      .catch((error) => parentPort.postMessage({ error: String(error && error.stack || error) }));
  `;
  const worker = new Worker(source, {
    eval: true,
    workerData: { bundle: Buffer.from(browserBundle).toString('base64'), positionText, level, seed },
  });
  return new Promise((resolve, reject) => {
    worker.once('message', (reply: { found?: string; error?: string }) => {
      void worker.terminate();
      if (reply.error !== undefined) reject(new Error(reply.error));
      else resolve(JSON.parse(reply.found!));
    });
    worker.once('error', reject);
  });
}

async function started(): Promise<GameStateSnapshot> {
  return succeeded(await executeOp(handsDefinition, gameOptions, null, null, { type: 'start' })).snapshot as GameStateSnapshot;
}

async function positionFor(snapshot: GameStateSnapshot, seats: number[]): Promise<SearchPosition> {
  const found = succeeded(await executeOp(handsDefinition, gameOptions, snapshot, null, { type: 'botPosition', seats }));
  if (found.position === undefined) throw new Error(`Expected a search position, got ${JSON.stringify(found)}`);
  return found.position;
}

function numbersIn(value: unknown): number[] {
  if (typeof value === 'number') return [value];
  if (value === null || typeof value !== 'object') return [];
  return Object.values(value).flatMap(numbersIn);
}

describe('a bot seat search position (#1943)', () => {
  it("holds the seat's own view of the board and no id of an element hidden from it", async () => {
    const snapshot = await started();
    const truth = GameRunner.fromSnapshot(snapshot, HandsGame).game;
    const hiddenIds = [...truth.all(ValueCard)].filter((card) => !card.isVisibleTo(1)).map((card) => card.id);
    expect(hiddenIds.length).toBeGreaterThan(0);

    const position = await positionFor(snapshot, [1]);

    expect(position.seat).toBe(1);
    expect(position.state).toEqual(truth.toJSONForPlayer(1));
    expect(numbersIn(JSON.parse(JSON.stringify(position))).filter((n) => hiddenIds.includes(n))).toEqual([]);
  });

  it("carries neither the game's random seed, its element id key nor its count of created elements", async () => {
    const snapshot = await started();
    const truthOptions = GameRunner.fromSnapshot(snapshot, HandsGame).game.getConstructorOptions();

    const position = await positionFor(snapshot, [1]);

    expect(position.gameOptions?.seed).not.toBe(truthOptions.seed);
    expect(position.gameOptions?.elementIdKey).not.toBe(truthOptions.elementIdKey);
    expect(position.randomState).not.toEqual(snapshot.randomState);
    expect(position).not.toHaveProperty('sequence');
  });

  it('is plain JSON', async () => {
    const position = await positionFor(await started(), [1]);

    expect(JSON.parse(JSON.stringify(position))).toEqual(position);
  });

  it('is not produced when no listed bot seat is due', async () => {
    const found = succeeded(await executeOp(handsDefinition, gameOptions, await started(), null, { type: 'botPosition', seats: [2] }));

    expect(found).toEqual({ success: true });
  });

  it("stalls the due seat, not the op, when the game's restore hooks fail on that seat's view", async () => {
    const peeking = { ...handsDefinition, gameClass: PeekingHandsGame };
    const snapshot = succeeded(await executeOp(peeking, gameOptions, null, null, { type: 'start' })).snapshot;

    const found = succeeded(await executeOp(peeking, gameOptions, snapshot, null, { type: 'botPosition', seats: [1] }));

    expect(found.position).toBeUndefined();
    expect(found.botStalled?.seat).toBe(1);
  });
});

describe('searching a bot seat position in a separate realm (#1943)', () => {
  it('returns a move the authoritative game accepts', async () => {
    const snapshot = await started();
    const position = await positionFor(snapshot, [1]);

    const found = await searchInWorker(JSON.stringify(position), 'easy', 'bs1943-search');

    const applied = await executeOp(handsDefinition, gameOptions, snapshot, null, suggestedMoveOp(snapshot, { success: true, ...found }));
    expect(succeeded(applied).snapshot).toBeDefined();
  });

  it('returns a move the authoritative game accepts once the seat has animation events to show', async () => {
    const first = await started();
    const opening = await searchInWorker(JSON.stringify(await positionFor(first, [1])), 'easy', 'bs1943-opening');
    const snapshot = succeeded(await executeOp(handsDefinition, gameOptions, first, null, suggestedMoveOp(first, { success: true, ...opening }))).snapshot as GameStateSnapshot;

    const found = await searchInWorker(JSON.stringify(await positionFor(snapshot, [2])), 'easy', 'bs1943-reply');

    expect(succeeded(await executeOp(handsDefinition, gameOptions, snapshot, null, suggestedMoveOp(snapshot, { success: true, ...found }))).snapshot).toBeDefined();
  });

  it('returns the same move for the same position, level and seed, in any realm', async () => {
    const position = await positionFor(await started(), [1]);
    const text = JSON.stringify(position);

    const [first, second] = [await searchInWorker(text, 'easy', 'bs1943-same'), await searchInWorker(text, 'easy', 'bs1943-same')];
    const here = await searchBotPosition(handsDefinition, JSON.parse(text), 'easy', 'bs1943-same');

    expect(first.suggestedAction).toBe('play');
    expect(second).toEqual(first);
    expect(here).toEqual(first);
  });

  it('refuses a bot level it does not know, naming it', async () => {
    const position = await positionFor(await started(), [1]);

    await expect(searchBotPosition(handsDefinition, position, 'hardd', 'bs1943-level')).rejects.toThrow('Unknown bot level "hardd"');
  });
});
