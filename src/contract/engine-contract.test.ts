import { describe, it, expect } from 'vitest';

import { ENGINE_CONTRACT } from './index.js';
import { computeFormatHash } from './fingerprint.js';
import { Game, GameElement } from '../engine/index.js';
// @ts-expect-error -- FlowStepResult is internal to the flow engine and must stay unexported (#500)
import type { FlowStepResult as _FlowStepResult } from '../engine/index.js';
import { BoardSmithWorldEngine } from '../world/index.js';

const FORMAT_HINT =
  'The stored world format no longer matches src/contract/engine-contract.json.\n\n'
  + 'A world bundle built with this engine declares the format as world.formatHash, and the '
  + 'platform moves a world only onto a bundle declaring the format its partitions are stored in. '
  + 'If the change is intentional, record it:\n'
  + '  boardsmith contract --update --summary "<what stored bytes now look like>"\n\n'
  + 'See docs/engine-contract.md.';

// Slow setup lives here, where no test timeout applies; each result is settled so a throw fails one test.
const formatHash = await computeFormatHash();
const formatHashAgain = await computeFormatHash();

type Settled<R> = { value: R } | { error: unknown };

async function withReplaced<O extends object, R>(
  object: O,
  standIns: Partial<O>,
  compute: () => Promise<R>,
): Promise<Settled<R>> {
  const originals = Object.keys(standIns).map((key) => [key, object[key as keyof O]] as const);
  Object.assign(object, standIns);
  try {
    return { value: await compute() };
  } catch (error) {
    return { error };
  } finally {
    for (const [key, original] of originals) object[key as keyof O] = original;
  }
}

function valueOf<R>(settled: Settled<R>): R {
  if ('error' in settled) throw settled.error;
  return settled.value;
}

const formatReadRefusal = await withReplaced(Game.prototype, { adoptSubtree: function refusing(this: Game) {
  throw new Error('element id 14 is already resident (simulated floor change)');
} as typeof Game.prototype.adoptSubtree }, computeFormatHash);

// Only a round trip over committed bytes shows a lossy reader; visibility is not re-derived like an attribute.
const fromJSON = GameElement.fromJSON;
const formatWithLossyReader = await withReplaced(GameElement as { fromJSON: typeof GameElement.fromJSON }, { fromJSON: function dropping(
  json: Parameters<typeof fromJSON>[0],
  ...rest: unknown[]
) {
  const { visibility: _dropped, ...withoutVisibility } = json as Record<string, unknown>;
  return (fromJSON as (...args: unknown[]) => unknown).call(GameElement, withoutVisibility, ...rest) as ReturnType<typeof fromJSON>;
} as typeof GameElement.fromJSON }, computeFormatHash);

// Offers and command effects are no stored byte, so a format hash moving for them would refuse safe swaps.
const worldEngine = BoardSmithWorldEngine.prototype as unknown as Record<string, unknown>;
const formatWithOtherVerbs = await withReplaced(worldEngine, {
  offersFor: async () => [],
  applyCommand: async () => {
    throw new Error('not a stored byte');
  },
}, computeFormatHash);

describe('engine contract', () => {
  it('matches the committed world serialization-format fingerprint', () => {
    expect(formatHash, FORMAT_HINT).toBe(ENGINE_CONTRACT.formatHash);
  });

  it('is deterministic across runs', () => {
    // A fingerprint that drifts on its own trains everyone to record a new format reflexively.
    expect(formatHashAgain).toBe(formatHash);
  });

  it('records a usable summary for every revision', async () => {
    for (const entry of ENGINE_CONTRACT.history) {
      expect(entry.summary.length, `revision ${entry.revision} has no usable summary`)
        .toBeGreaterThan(20);
    }
  });

  it('has a monotonic, gap-free history ending at the current revision', async () => {
    const revisions = ENGINE_CONTRACT.history.map((entry) => entry.revision);
    expect(revisions).toEqual(revisions.map((_, index) => index + 1));
    expect(ENGINE_CONTRACT.revision).toBe(revisions[revisions.length - 1]);
  });

  it('agrees with the head of its own history', async () => {
    expect(ENGINE_CONTRACT.history.at(-1)!.formatHash).toBe(ENGINE_CONTRACT.formatHash);
  });

  describe('the world serialization format fingerprint', () => {
    it('refuses by name when the engine can no longer READ the committed corpus', () => {
      expect(() => valueOf(formatReadRefusal)).toThrow(/CAN NO LONGER READ THE COMMITTED WORLD FORMAT FIXTURE/);
    });

    it('moves when the reader gives back something different', () => {
      expect(valueOf(formatWithLossyReader)).not.toBe(formatHash);
    });

    it('stands still for a change that touches no stored byte', () => {
      expect(valueOf(formatWithOtherVerbs)).toBe(formatHash);
    });
  });
});
