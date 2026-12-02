// Driven through executeOp, not createHeadlessSession, which would stamp the current boundary key

import { describe, it, expect } from 'vitest';
import {
  executeOp,
  type ExecutableOp,
  type GameDefinitionLike,
  type OpOfType,
  type OpResult,
  type StateEnvelope,
} from '../stateless-ops.js';
import { ErrorCode } from '../../types/protocol.js';
import { simultaneousRoundsFixtureDefinition } from './fixtures/simultaneous-rounds-fixture.js';
import { collectTurnsFixtureDefinition } from './fixtures/collect-turns-fixture.js';
import { boundaryKeyOf } from './boundary-stamp.js';
import { succeeded, refused } from '../op-result.test-helper.js';

const OPTIONS = { playerCount: 2, seed: 'stale-submission' };

// Asserted verbatim: docs/simultaneous-and-interrupt-semantics.md section 3 commits to these words
const STALE_MESSAGE = 'The round you acted in has closed; reload to see the current round.';

function run<T extends ExecutableOp['type']>(
  def: GameDefinitionLike,
  snapshot: unknown,
  op: OpOfType<T>,
  pending: Record<string, unknown> | null = null,
) {
  return executeOp(def, OPTIONS, snapshot, pending, op);
}

function keyOf(result: StateEnvelope): string {
  return boundaryKeyOf(result.snapshot);
}

function committed(result: OpResult, seat: number): boolean {
  if (!result.success || !('playerViews' in result)) return false;
  const view = result.playerViews[0] as { state: { players: Array<{ seat: number; committed: boolean }> } } | undefined;
  if (!view) return false;
  return view.state.players.find((p) => p.seat === seat)?.committed ?? false;
}

async function simultaneousAtRoundTwo() {
  const def = simultaneousRoundsFixtureDefinition;
  const started = succeeded(await run(def, null, { type: 'start' }));
  const roundOneKey = keyOf(started);

  const seatOne = succeeded(await run(def, started.snapshot, {
    type: 'action', actionName: 'commit', player: 1, args: {}, boundaryKey: roundOneKey,
  }));
  expect(seatOne.success).toBe(true);

  const seatTwo = succeeded(await run(def, seatOne.snapshot, {
    type: 'action', actionName: 'commit', player: 2, args: {}, boundaryKey: roundOneKey,
  }));

  const roundTwoKey = keyOf(seatTwo);
  // Without this the file is vacuous: a stale key would equal the current one
  expect(roundTwoKey).not.toBe(roundOneKey);
  expect(committed(seatTwo, 1)).toBe(false);

  return { def, roundOneKey, roundTwoKey, roundTwo: seatTwo };
}

describe('BSMITH-05: a submission composed against a closed boundary', () => {
  it('case 1: is REFUSED, and does not land in the round that has since opened', async () => {
    const { def, roundOneKey, roundTwo } = await simultaneousAtRoundTwo();

    const stale = refused(await run(def, roundTwo.snapshot, {
      type: 'action', actionName: 'commit', player: 1, args: {}, boundaryKey: roundOneKey,
    }));

    expect(committed(stale, 1)).toBe(false);
    expect(stale.success).toBe(false);
    expect(stale).not.toHaveProperty('snapshot');
  });

  it('case 2: refuses with the actionable sentence the specification names', async () => {
    const { def, roundOneKey, roundTwo } = await simultaneousAtRoundTwo();

    const stale = refused(await run(def, roundTwo.snapshot, {
      type: 'action', actionName: 'commit', player: 1, args: {}, boundaryKey: roundOneKey,
    }));

    expect(stale.error).toBe(STALE_MESSAGE);
    expect(stale.error).not.toMatch(/flow:p=|\.ts|at Object|src\//);
  });

  it('case 3: leaves the seat a way forward — the same action succeeds against the current boundary', async () => {
    const { def, roundOneKey, roundTwoKey, roundTwo } = await simultaneousAtRoundTwo();

    const stale = refused(await run(def, roundTwo.snapshot, {
      type: 'action', actionName: 'commit', player: 1, args: {}, boundaryKey: roundOneKey,
    }));
    expect(stale.success).toBe(false);

    const retry = await run(def, roundTwo.snapshot, {
      type: 'action', actionName: 'commit', player: 1, args: {}, boundaryKey: roundTwoKey,
    });

    expect(retry.success).toBe(true);
    expect(committed(retry, 1)).toBe(true);
  });

  it('case 4: resolves an OpResult — never throws, and names the refusal with its own code (#535)', async () => {
    const { def, roundOneKey, roundTwo } = await simultaneousAtRoundTwo();

    const promise = run(def, roundTwo.snapshot, {
      type: 'action', actionName: 'commit', player: 1, args: {}, boundaryKey: roundOneKey,
    });

    await expect(promise).resolves.toMatchObject({ success: false });
    const stale = refused(await promise);
    // Hosts tell a stale refusal apart by its code, never by the message, which is copy (#535)
    expect(stale.errorCode).toBe('STALE_SUBMISSION');
    expect(stale.errorCode).toBe(ErrorCode.STALE_SUBMISSION);
    expect(stale.category).toBe('protocol');
  });

  it('case 5: a CORRECT key never widens authorization — an ineligible seat is refused exactly as it is today', async () => {
    const def = simultaneousRoundsFixtureDefinition;
    const started = succeeded(await run(def, null, { type: 'start' }));
    const roundOneKey = keyOf(started);

    const first = succeeded(await run(def, started.snapshot, {
      type: 'action', actionName: 'commit', player: 1, args: {}, boundaryKey: roundOneKey,
    }));
    expect(first.success).toBe(true);
    expect(keyOf(first)).toBe(roundOneKey);

    const again = await run(def, first.snapshot, {
      type: 'action', actionName: 'commit', player: 1, args: {}, boundaryKey: roundOneKey,
    });

    expect(again.success).toBe(false);
    // performAction's canPlayerAct gate fires before the per-seat simultaneous refusals
    expect(again.error).toBe("Not Player 1's turn");
    expect(again.errorCode).toBe('NOT_YOUR_TURN');
    expect(again.errorCode).not.toBe(ErrorCode.STALE_SUBMISSION);
  });

  it('case 6: the rule is not simultaneous-only — a sequential game refuses a previous step key and accepts the current one', async () => {
    const def = collectTurnsFixtureDefinition;
    const started = succeeded(await run(def, null, { type: 'start' }));
    const firstStepKey = keyOf(started);

    const caretaker = succeeded(await run(def, started.snapshot, {
      type: 'action', actionName: 'pass', player: 1, args: {}, boundaryKey: firstStepKey,
    }));
    expect(caretaker.success).toBe(true);
    const secondStepKey = keyOf(caretaker);
    expect(secondStepKey).not.toBe(firstStepKey);

    const stale = refused(await run(def, caretaker.snapshot, {
      type: 'action', actionName: 'pass', player: 1, args: {}, boundaryKey: firstStepKey,
    }));
    expect(stale.success).toBe(false);
    expect(stale.errorCode).toBe(ErrorCode.STALE_SUBMISSION);
    expect(stale).not.toHaveProperty('snapshot');

    const retry = succeeded(await run(def, caretaker.snapshot, {
      type: 'action', actionName: 'pass', player: 1, args: {}, boundaryKey: secondStepKey,
    }));
    expect(keyOf(retry)).not.toBe(secondStepKey);
  });

  it('case 7: a mid-action selectionStep composed against a closed boundary is refused by the same guard', async () => {
    const def = collectTurnsFixtureDefinition;
    const started = succeeded(await run(def, null, { type: 'start' }));

    const explore = succeeded(await run(def, started.snapshot, {
      type: 'action', actionName: 'explore', player: 1, args: {}, boundaryKey: keyOf(started),
    }));
    expect(explore.success).toBe(true);
    const openKey = keyOf(explore);

    const choices = succeeded(await run(def, explore.snapshot, {
      type: 'resolveChoices', actionName: 'collect', player: 1, selectionName: 'item', args: {},
    }));
    const itemId = (choices.validElements as Array<{ id: number }>)[0].id;

    const caretaker = succeeded(await run(def, explore.snapshot, {
      type: 'action', actionName: 'pass', player: 1, args: {}, boundaryKey: openKey,
    }));
    expect(caretaker.success).toBe(true);
    expect(keyOf(caretaker)).not.toBe(openKey);

    const stale = refused(await run(def, caretaker.snapshot, {
      type: 'selectionStep', player: 1, selectionName: 'item', value: itemId,
      actionName: 'collect', boundaryKey: openKey,
    }));

    expect(stale.success).toBe(false);
    expect(stale.errorCode).toBe(ErrorCode.STALE_SUBMISSION);
    expect(stale).not.toHaveProperty('actionComplete');
    expect(stale).not.toHaveProperty('snapshot');
  });

  it('case 8: a malformed key is a plain mismatch — one refusal contract, no parse path, no throw', async () => {
    const { def, roundTwo } = await simultaneousAtRoundTwo();

    const malformed: unknown[] = [
      '',
      'flow:p=',
      'x'.repeat(100_000),
      42,
      null,
      { path: [1, 1, 2, 0] },
    ];

    for (const value of malformed) {
      const result = refused(await run(def, roundTwo.snapshot, {
        type: 'action', actionName: 'commit', player: 1, args: {},
        boundaryKey: value as string,
      }));
      expect(result.success).toBe(false);
      expect(result.errorCode).toBe(ErrorCode.STALE_SUBMISSION);
      expect(committed(result, 1)).toBe(false);
    }
  });
});
