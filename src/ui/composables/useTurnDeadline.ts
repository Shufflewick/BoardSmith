// receivedAt is stamped when the parent takes a frame off its socket, never on re-post, or the frame's age is added back (#301).
import { computed, onScopeDispose, ref, watch, type ComputedRef, type Ref } from 'vue';
import type { TableHostMessageOf, Unchecked } from '../tableProtocol.js';

export interface TurnDeadlineFrame {
  deadlineAt: number;
  watchEndsAt?: number;
  serverNow: number;
  receivedAt: number;
}

/** What a UI draws: when the step closes, and how long is left on the host clock. */
export interface TurnDeadline {
  /** Host clock, epoch ms, when the step closes. */
  deadlineAt: number;
  /** Time left before the host closes the step, floored at zero. Includes any watching still to come. */
  remainingMs: number;
  /** Host clock, epoch ms, when the watching the turn opened with ends, or null when it has none. */
  watchEndsAt: number | null;
  /** Watching left before the time to act begins, floored at zero; 0 when the turn has none. */
  watchRemainingMs: number;
}

const TICK_MS = 250;

const tick = ref(0);
let holders = 0;
let interval: ReturnType<typeof setInterval> | null = null;

function holdClock(): void {
  holders += 1;
  if (interval === null) {
    interval = setInterval(() => {
      tick.value += 1;
    }, TICK_MS);
  }
}

function releaseClock(): void {
  holders -= 1;
  if (holders === 0 && interval !== null) {
    clearInterval(interval);
    interval = null;
  }
}

const isEpochMs = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

function frameProblems(deadlineAt: unknown, watchEndsAt: unknown, serverNow: unknown, receivedAt: unknown): string[] {
  const problems: string[] = [];
  if (!isEpochMs(deadlineAt)) problems.push('`deadlineAt` must be epoch milliseconds on the host clock, or null');
  if (watchEndsAt !== undefined && watchEndsAt !== null && !isEpochMs(watchEndsAt)) {
    problems.push('`watchEndsAt` must be epoch milliseconds on the host clock when the watching ends, or null');
  }
  if (!isEpochMs(serverNow)) problems.push('`serverNow` must be epoch milliseconds on the host clock when the frame was sent');
  if (!isEpochMs(receivedAt)) {
    problems.push('`receivedAt` must be epoch milliseconds on the parent page\'s clock, stamped when the frame came off the socket');
  }
  return problems;
}

export function readTurnDeadlineFrame(
  data: Unchecked<TableHostMessageOf<'game_state'>>,
): { frame: TurnDeadlineFrame | null; error?: string } {
  const { deadlineAt, watchEndsAt, serverNow, receivedAt } = data;
  if (deadlineAt === undefined || deadlineAt === null) return { frame: null };

  const problems = frameProblems(deadlineAt, watchEndsAt, serverNow, receivedAt);
  if (problems.length > 0) {
    return {
      frame: null,
      error:
        `The host sent a turn deadline this page cannot count down, so no countdown is shown: ${problems.join('; ')}. ` +
        'The host sends `deadlineAt` and `serverNow`; the parent page stamps `receivedAt` on receipt and forwards all three unchanged.',
    };
  }
  return {
    frame: {
      deadlineAt: deadlineAt as number,
      ...(isEpochMs(watchEndsAt) && { watchEndsAt }),
      serverNow: serverNow as number,
      receivedAt: receivedAt as number,
    },
  };
}

export function useTurnDeadline(frame: Ref<TurnDeadlineFrame | null>): ComputedRef<TurnDeadline | null> {
  const deadline = computed<TurnDeadline | null>(() => {
    void tick.value;
    const current = frame.value;
    if (current === null) return null;
    const hostNow = Date.now() + (current.serverNow - current.receivedAt);
    const watchEndsAt = current.watchEndsAt ?? null;
    return {
      deadlineAt: current.deadlineAt,
      remainingMs: Math.max(0, current.deadlineAt - hostNow),
      watchEndsAt,
      watchRemainingMs: watchEndsAt === null ? 0 : Math.max(0, watchEndsAt - hostNow),
    };
  });

  let holding = false;
  const setHolding = (next: boolean): void => {
    if (next === holding) return;
    holding = next;
    if (next) holdClock();
    else releaseClock();
  };

  watch(
    () => deadline.value !== null && deadline.value.remainingMs > 0,
    setHolding,
    { immediate: true },
  );
  onScopeDispose(() => setHolding(false));

  return deadline;
}
