import type { SnapshotSessionHost } from '../../session/index.js';
import { ErrorCode } from '../../types/protocol.js';

type WorkHost = Pick<SnapshotSessionHost, 'status' | 'advanceExternalWork'>;
type Hand = { host: WorkHost; id: string };

// No seat in a local host reports a result, so it computes each one the trusted way, as the platform does when reports never come.
export class ExternalWorkDriver {
  private hand: Hand | null = null;

  constructor(private readonly onFailure: (host: WorkHost, message: string) => void) {}

  // Called after every change; one loop runs per pending work, however often the game changes while it runs.
  observe(host: WorkHost): void {
    const work = host.status?.external;
    if (!work || (this.hand?.host === host && this.hand.id === work.id)) return;
    const hand = { host, id: work.id };
    this.hand = hand;
    void this.advanceUntilApplied(hand, work.step);
  }

  // A new game drops the hand, so a loop left from the old game stops, even when the new one waits on the same work.
  drop(): void {
    this.hand = null;
  }

  private async advanceUntilApplied(hand: Hand, step: string): Promise<void> {
    const failure = await this.advanceWhileInHand(hand).catch((err: unknown) => (err instanceof Error ? err.message : String(err)));
    if (this.hand === hand) this.hand = null;
    if (failure !== undefined) {
      this.onFailure(hand.host, `Step '${step}' could not compute its result: ${failure}. The game waits on that step until the rules are fixed.`);
    }
  }

  // The failure's message, or undefined once the work is applied, gone stale, or out of hand.
  private async advanceWhileInHand(hand: Hand): Promise<string | undefined> {
    const { host, id } = hand;
    while (this.hand === hand && host.status?.external?.id === id) {
      const advanced = await host.advanceExternalWork(id);
      if (advanced.success) continue;
      return advanced.errorCode === ErrorCode.STALE_SUBMISSION ? undefined : advanced.error;
    }
    return undefined;
  }
}
