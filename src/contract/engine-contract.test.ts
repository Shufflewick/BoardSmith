import { describe, it, expect } from 'vitest';

import { ENGINE_CONTRACT } from './index.js';
import {
  computeFingerprints,
  computeFormatHash,
  computePayloadHash,
  computeSurfaceHash,
  PLATFORM_ENTRYPOINTS,
  WORLD_FIXTURE_COVERAGE,
  WORLD_VERBS_THE_FIXTURE_DRIVES,
} from './fingerprint.js';
import { Game, GameElement } from '../engine/index.js';
// @ts-expect-error -- FlowStepResult is internal to the flow engine and must stay unexported; the surface hash cannot see types (#500)
import type { FlowStepResult as _FlowStepResult } from '../engine/index.js';
import { BoardSmithWorldEngine, WORLD_ENGINE_METHODS } from '../world/index.js';
import { SeededRandom } from '../utils/random.js';
import { RETIRED_OPTIONS } from '../engine/flow/retired-options.js';

const UPDATE_HINT = (dimension: string) =>
  `The engine's ${dimension} no longer matches src/contract/engine-contract.json.\n\n`
  + 'If that is intentional, record it so the platform learns about it:\n'
  + '  boardsmith contract --update --summary "<one sentence for the platform team>"\n\n'
  + 'ShufflewickPub runs a vendored copy of this engine, and published games run on '
  + 'THAT copy rather than the one they were built against. An unrecorded change ships '
  + 'silently and shows up as a game misbehaving in production.\n\n'
  + 'See docs/engine-contract.md.';

// Slow setup lives here, where no test timeout applies; each result is settled so a throw fails one test.
const fingerprints = await computeFingerprints();
const fingerprintsAgain = await computeFingerprints();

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

const drivenVerbs = new Set<string>();
const engineMethods = BoardSmithWorldEngine.prototype as unknown as Record<string, Function>;
const instrumented = await withReplaced(engineMethods, Object.fromEntries(WORLD_ENGINE_METHODS.map((name) => {
  const original = engineMethods[name]!;
  return [name, function instrumented(this: unknown, ...args: unknown[]) {
    drivenVerbs.add(name);
    return original.apply(this, args);
  }];
})), computePayloadHash);

const nextDraw = SeededRandom.prototype.next;
const payloadWithOtherDraws = await withReplaced(SeededRandom.prototype, { next: function shifted(this: SeededRandom) {
  return (nextDraw.call(this) + 0.5) % 1;
} }, computePayloadHash);

const storedState = SeededRandom.prototype.getState;
const payloadWithOtherStoredState = await withReplaced(SeededRandom.prototype, { getState: function renamed(this: SeededRandom) {
  return storedState.call(this).replace('chacha20:', 'other:');
} }, computePayloadHash);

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

const retiredOptions: Record<string, Readonly<Record<string, string>>> = RETIRED_OPTIONS;
const surfaceWithAnotherRetiredOption = await withReplaced(retiredOptions, {
  actionStep: { ...retiredOptions.actionStep, maxMoves: 'Remove maxMoves.' },
}, computeSurfaceHash);
const surfaceWithReworded = await withReplaced(retiredOptions, {
  actionStep: Object.fromEntries(Object.keys(retiredOptions.actionStep!).map((key) => [key, 'Reworded.'])),
}, computeSurfaceHash);

// Offers and command effects are no stored byte, so a format hash moving for them would refuse safe swaps.
const worldEngine = BoardSmithWorldEngine.prototype as unknown as Record<string, unknown>;
const formatWithOtherVerbs = await withReplaced(worldEngine, {
  offersFor: async () => [],
  applyCommand: async () => {
    throw new Error('not a stored byte');
  },
}, computeFormatHash);

describe('engine contract', () => {
  it('matches the committed surface fingerprint', () => {
    const { surfaceHash } = fingerprints;
    expect(surfaceHash, UPDATE_HINT('exported API surface')).toBe(ENGINE_CONTRACT.surfaceHash);
  });

  it('matches the committed player-view payload fingerprint', () => {
    const { payloadHash } = fingerprints;
    expect(payloadHash, UPDATE_HINT('player-view payload')).toBe(ENGINE_CONTRACT.payloadHash);
  });

  it('matches the committed world serialization-format fingerprint', () => {
    const { formatHash } = fingerprints;
    expect(formatHash, UPDATE_HINT('world serialization format')).toBe(ENGINE_CONTRACT.formatHash);
  });

  it('is deterministic across runs', () => {
    // A fingerprint that drifts on its own trains everyone to re-run `contract:update` reflexively.
    expect(fingerprintsAgain).toEqual(fingerprints);
  });

  it('covers exactly the entrypoints the platform can reach', async () => {
    expect(PLATFORM_ENTRYPOINTS.map((e) => e.specifier)).toEqual([
      'boardsmith',
      'boardsmith/session',
      'boardsmith/persistence',
      'boardsmith/world',
      'boardsmith/realtime/protocol',
    ]);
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

  describe("the payload fixture's world coverage is measured, not claimed", () => {
    it('classifies every platform-facing world verb as covered or not', () => {
      expect(
        Object.keys(WORLD_FIXTURE_COVERAGE).sort(),
        'A platform-facing world verb is unclassified. Add it to WORLD_FIXTURE_COVERAGE in '
        + 'src/contract/fingerprint.ts: `true` if the payload fixture drives it, or one '
        + 'sentence saying why it is out of scope.',
      ).toEqual([...WORLD_ENGINE_METHODS].sort());
    });

    it('drives exactly the world verbs it says it drives', () => {
      valueOf(instrumented);
      expect(
        [...drivenVerbs].sort(),
        'The payload fixture and WORLD_FIXTURE_COVERAGE disagree about what is fingerprinted.\n'
        + 'A verb marked `true` that was NOT called is a coverage claim that has quietly become '
        + 'false -- the fixture narrowed, and payloadHash goes on moving for other reasons while '
        + 'covering that verb not at all.\n'
        + 'A verb the fixture called that is marked with a reason is a stated limit that has '
        + 'quietly become untrue.\n'
        + 'Fix whichever half is wrong in src/contract/fingerprint.ts.',
      ).toEqual([...WORLD_VERBS_THE_FIXTURE_DRIVES]);
    });
  });

  it('carries no bundleProtocol: the revision is the one compatibility number (#524)', () => {
    expect(ENGINE_CONTRACT).not.toHaveProperty('bundleProtocol');
    for (const entry of ENGINE_CONTRACT.history) {
      expect(entry, `r${entry.revision}`).not.toHaveProperty('bundleProtocol');
    }
  });

  it('agrees with the head of its own history', async () => {
    const head = ENGINE_CONTRACT.history[ENGINE_CONTRACT.history.length - 1]!;
    expect({
      surfaceHash: head.surfaceHash,
      payloadHash: head.payloadHash,
      formatHash: head.formatHash,
    }).toEqual({
      surfaceHash: ENGINE_CONTRACT.surfaceHash,
      payloadHash: ENGINE_CONTRACT.payloadHash,
      formatHash: ENGINE_CONTRACT.formatHash,
    });
  });

  // The platform restores snapshot.randomState on every load, so the generator is part of a stored game (#483).
  describe('the payload fingerprint covers the seeded generator', () => {
    it('moves when the generator draws a different sequence', () => {
      expect(valueOf(payloadWithOtherDraws)).not.toBe(fingerprints.payloadHash);
    });

    it('moves when the generator writes its stored state differently', () => {
      expect(valueOf(payloadWithOtherStoredState)).not.toBe(fingerprints.payloadHash);
    });
  });

  describe('the surface fingerprint covers retired options', () => {
    it('moves when a builder refuses an option it used to accept', () => {
      expect(valueOf(surfaceWithAnotherRetiredOption)).not.toBe(fingerprints.surfaceHash);
    });

    it('stands still when only the advice for a retired option is reworded', () => {
      expect(valueOf(surfaceWithReworded)).toBe(fingerprints.surfaceHash);
    });
  });

  describe('the world serialization format fingerprint', () => {
    it('refuses by name when the engine can no longer READ the committed corpus', () => {
      expect(() => valueOf(formatReadRefusal)).toThrow(/CAN NO LONGER READ THE COMMITTED WORLD FORMAT FIXTURE/);
    });

    it('moves when the reader gives back something different', () => {
      expect(valueOf(formatWithLossyReader)).not.toBe(fingerprints.formatHash);
    });

    it('stands still for a change that touches no stored byte', () => {
      expect(valueOf(formatWithOtherVerbs)).toBe(fingerprints.formatHash);
    });
  });
});
