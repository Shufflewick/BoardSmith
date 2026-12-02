// Counts only time the page and dev host spend answering, so a starved machine does not fail a slow game (#609).

export const ANSWER_TICK_MS = 100;

const ANSWER_SLACK_MS = 100;

export const FROZEN_MS = 60_000;

export const DEV_HOST_ALIVE_PATH = '/__boardsmith-alive';

const FROZEN_SAYS =
  `the page stopped answering for ${FROZEN_MS / 1000}s: the browser, or \`boardsmith dev\` behind it, was busy the whole ` +
  'time and never finished. Run `boardsmith smoke` to watch it, and look for something in the board or the rules that ' +
  'runs without end.';

export class PageFrozen extends Error {
  constructor() {
    super(FROZEN_SAYS);
    this.name = 'PageFrozen';
  }
}

export class PageTimeOverrun extends Error {
  constructor(what: string, budgetMs: number) {
    super(
      `${what} was still not done after ${budgetMs / 1000}s, though the page kept answering the whole time, so something ` +
        'in the page held that call up. Run `boardsmith smoke` to watch it.',
    );
    this.name = 'PageTimeOverrun';
  }
}

export class PageClock {
  private counted = 0;
  private lastAnswer = Date.now();
  private running = false;

  constructor(private readonly ask: () => Promise<unknown>) {}

  start(): void {
    this.running = true;
    this.lastAnswer = Date.now();
    void this.keepAsking();
  }

  stop(): void {
    this.running = false;
  }

  now(): number {
    return this.counted;
  }

  frozen(): boolean {
    return Date.now() - this.lastAnswer > FROZEN_MS;
  }

  private async keepAsking(): Promise<void> {
    while (this.running) {
      const asked = Date.now();
      await new Promise((tick) => setTimeout(tick, ANSWER_TICK_MS));
      if (!this.running) return;
      await this.ask().catch(() => undefined);
      const answered = Date.now();
      this.counted += Math.min(answered - asked, ANSWER_TICK_MS + ANSWER_SLACK_MS);
      this.lastAnswer = answered;
    }
  }
}

export const TRY_MS = 1_000;

export const clocks = new WeakMap<object, PageClock>();

export function stopwatch(page: object): (budgetMs: number) => boolean {
  const clock = clocks.get(page);
  if (clock === undefined) throw new Error('The smoke walk opened a page without starting its clock (startClock).');
  const since = clock.now();
  return (budgetMs) => {
    if (clock.frozen()) throw new PageFrozen();
    return clock.now() - since > budgetMs;
  };
}

export const ranOut = (error: unknown) => error instanceof Error && error.name === 'TimeoutError';

export async function lookWithinPageTime<T>(page: object, budgetMs: number, look: () => T | undefined | Promise<T | undefined>): Promise<T | undefined> {
  const over = stopwatch(page);
  for (;;) {
    const found = await look();
    if (found !== undefined || over(budgetMs)) return found;
    await new Promise((tick) => setTimeout(tick, ANSWER_TICK_MS));
  }
}

// Only for a wait that may be retried, never a press; a try that hangs in the page is held to page time too (#618).
export async function withinPageTime<T>(
  page: object,
  budgetMs: number,
  what: string,
  attempt: (timeout: number) => Promise<T>,
): Promise<T> {
  const over = stopwatch(page);
  for (;;) {
    try {
      return await actWithinPageTime(page, budgetMs, what, () => attempt(TRY_MS));
    } catch (error) {
      if (!ranOut(error) || over(budgetMs)) throw error;
    }
  }
}

// Any other error is thrown even when another wait ran out, so it is not taken for a quiet game (#926).
export function anyWithinPageTime(page: object, budgetMs: number, what: string, attempts: readonly ((timeout: number) => Promise<unknown>)[]): Promise<boolean> {
  const any = (timeout: number) =>
    Promise.any(attempts.map((attempt) => attempt(timeout))).catch((none: AggregateError) => Promise.reject(none.errors.find((error) => !ranOut(error)) ?? none.errors[0]));
  return withinPageTime(page, budgetMs, what, any).then(
    () => true,
    (error: unknown) => {
      if (!ranOut(error)) throw error;
      return false;
    },
  );
}

export async function actWithinPageTime<T>(
  page: object,
  budgetMs: number,
  what: string,
  act: (timeout: number) => Promise<T>,
  meanwhile?: () => Promise<void>,
): Promise<T> {
  const over = stopwatch(page);
  const acting = act(0);
  acting.catch(() => undefined);
  for (;;) {
    if (await Promise.race([acting.then(() => true), new Promise<boolean>((tick) => setTimeout(() => tick(false), TRY_MS / 10))])) return acting;
    if (over(budgetMs)) throw new PageTimeOverrun(what, budgetMs);
    await meanwhile?.();
  }
}

const LAST_ERRORS_MS = 250;

export async function lastErrorsLand(pages: readonly object[]): Promise<void> {
  await Promise.all(
    pages.map(async (page) => {
      const over = stopwatch(page);
      while (!over(LAST_ERRORS_MS)) await new Promise((tick) => setTimeout(tick, ANSWER_TICK_MS));
    }),
  );
}
