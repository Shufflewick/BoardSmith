import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CommitGame } from '../../session/testing/fixtures/simultaneous-fixture.js';
import { _clearShownWarnings } from '../../utils/dev.js';

describe('F-06 / SIM-03: post-action all-completed + allDone-false deadlock warns loud in dev', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    _clearShownWarnings();
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
    _clearShownWarnings();
  });

  it('emits a dev warning when every awaiting seat has completed but custom allDone is still false (post-action path)', () => {
    const game = new CommitGame({ playerCount: 2, seed: 't' });
    game.startFlow();

    const first = game.continueFlow('commit', {}, 1);
    expect(first.awaitingInput).toBe(true);
    expect(warnSpy).not.toHaveBeenCalled();

    const second = game.continueFlow('commit', {}, 2);
    expect(second.awaitingInput).toBe(true);
    expect(second.awaitingPlayers?.every((p) => p.completed)).toBe(true);

    expect(warnSpy).toHaveBeenCalledTimes(1);
    const message = warnSpy.mock.calls[0]?.[0] as string;
    expect(message).toContain('[BoardSmith]');
    expect(message).toMatch(/allDone/);
    expect(message).toMatch(/completed/i);
  });
});
