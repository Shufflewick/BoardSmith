import { describe, it, expect, vi } from 'vitest';
import { isWorldRefusal, ownerOf, worldStorageUnavailable } from '../world/refusals.js';
import { isGameOptionSelectionError, selectGameOptions } from './game-option-selection.js';
import { isBotRunRefusedError } from './snapshot-session-host.js';

// The game's bundle carries its own engine: a second copy of every module, whose errors are not this copy's classes (#1947).
vi.resetModules();
const bundleRefusals = await import('../world/refusals.js');
const bundleOptions = await import('./game-option-selection.js');
const bundleHost = await import('./snapshot-session-host.js');

function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error('Expected the call to throw.');
}

describe('errors thrown by another copy of the engine are classified by their code (#1947)', () => {
  it("a world refusal from the bundle's copy keeps its owner", () => {
    const foreign = bundleRefusals.worldStorageUnavailable({ operation: 'write' });
    expect(isWorldRefusal(foreign)).toBe(true);
    expect(ownerOf(foreign)).toBe(ownerOf(worldStorageUnavailable({ operation: 'write' })));
    expect(ownerOf(foreign)).toBe('infrastructure');
  });

  it('a refused game option selection from the other copy is recognised as one', () => {
    const declared = { rounds: { type: 'number' as const, label: 'Rounds', default: 3 } };
    const foreign = thrownBy(() => bundleOptions.selectGameOptions(declared, { rounds: 'many' }));
    expect(isGameOptionSelectionError(foreign)).toBe(true);
    expect(isGameOptionSelectionError(thrownBy(() => selectGameOptions(declared, { rounds: 'many' })))).toBe(true);
  });

  it("a refused bot run from the other copy's host is recognised as one", () => {
    const refusal = { success: false as const, error: 'The executor did not answer.', category: 'executor' as const };
    expect(isBotRunRefusedError(new bundleHost.BotRunRefusedError('refused', refusal, [2]))).toBe(true);
  });

  it('an ordinary error is none of them', () => {
    const plain = new Error('boom');
    expect([isWorldRefusal(plain), isGameOptionSelectionError(plain), isBotRunRefusedError(plain)]).toEqual([false, false, false]);
    expect(ownerOf(plain)).toBe('game');
  });
});
