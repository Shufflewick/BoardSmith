import type { GameRunner } from './runner.js';

interface ClockWait {
  until: number | undefined;
  who: string;
}

export class ClockWaits {
  private readonly waits = new Map<number, ClockWait>();

  add(seat: number, until: number | undefined, who: string): void {
    this.waits.set(seat, { until, who });
  }

  clear(): void {
    this.waits.clear();
  }

  seatsToAsk<S extends { seat: number }>(runner: GameRunner, canMove: () => S[]): S[] | string {
    const seats = canMove();
    if (seats.length === 0 || seats.some(({ seat }) => !this.waits.has(seat))) {
      return seats.filter(({ seat }) => !this.waits.has(seat));
    }
    const late = this.moveClock(runner);
    return late ?? canMove();
  }

  private moveClock(runner: GameRunner): string | undefined {
    const timed = [...this.waits.values()].filter((wait): wait is { until: number; who: string } => wait.until !== undefined);
    if (timed.length === 0) {
      const seats = [...this.waits].map(([seat, { who }]) => `seat ${seat} (${who})`).join(', ');
      return (
        `Every seat that can move waits until the game changes, and none of them will change it: ${seats}. ` +
        'A host would hold these seats forever, so the game stops here. Have one of them return the move it makes now.'
      );
    }
    const { until, who } = timed.reduce((earliest, wait) => (wait.until < earliest.until ? wait : earliest));
    const now = runner.game._hostNow;
    if (now === undefined || !(until > now)) {
      throw new Error(
        `${who} waits until instant ${until}, which is not after the game's instant ${now}, so the game would never move on. ` +
          "Wait only for an instant later than the game's, or return the move the seat makes now.",
      );
    }
    runner.setNow(until);
    this.waits.clear();
    return undefined;
  }
}
