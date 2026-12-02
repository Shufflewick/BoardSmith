import { INPUT_DELAY_STEPS, type InputValue, type RelayMessage, type StepRecord } from '../../realtime/index.js';

interface RelayPage {
  readonly seat: number | null;
  readonly send: (message: RelayMessage<InputValue>) => void;
}

export interface RelayConnection {
  /** Take one message the page sent. Throws, saying why, on one the relay cannot place. */
  receive(data: string): void;
  leave(): void;
}

function inputOf(data: string): { step: number; input: InputValue } {
  let message: unknown;
  try {
    message = JSON.parse(data);
  } catch {
    throw new Error(`The relay takes JSON messages, got ${JSON.stringify(data)}.`);
  }
  const { type, step, input } = (typeof message === 'object' && message !== null ? message : {}) as Record<string, unknown>;
  if (type !== 'input' || !Number.isInteger(step) || (step as number) < 0 || input === undefined) {
    throw new Error(
      `The relay takes { "type": "input", "step": <whole number of at least 0>, "input": <value> }, got ${data}.`,
    );
  }
  return { step: step as number, input: input as InputValue };
}

/**
 * The relay `boardsmith dev` plays in place of the platform's: it seats pages, plays a step each
 * tick of its own clock with whatever inputs have arrived for it, and never reads an input.
 */
export function createRealtimeRelay(options: { seats: number; seed: string; reveal(): number }) {
  const pages = new Set<RelayPage>();
  const played: StepRecord<InputValue>[] = [];
  // Inputs by step, then by seat, for steps not played yet.
  const waiting = new Map<number, Map<number, InputValue>>();

  const freeSeat = (): number | null => {
    for (let seat = 1; seat <= options.seats; seat += 1) {
      if (![...pages].some((page) => page.seat === seat)) return seat;
    }
    return null;
  };

  return {
    get pages(): number {
      return pages.size;
    },
    join(send: RelayPage['send']): RelayConnection {
      const page: RelayPage = { seat: freeSeat(), send };
      pages.add(page);
      send({ type: 'start', seed: options.seed, seats: options.seats, seat: page.seat, steps: [...played] });
      return {
        receive(data) {
          if (page.seat === null) throw new Error('This page watches without a seat, so the relay takes no input from it.');
          const { step, input } = inputOf(data);
          const next = played.length;
          const latest = next + INPUT_DELAY_STEPS;
          // A late input never replaces one its seat already has waiting; it plays at the first step free for that seat.
          if (step > latest) {
            throw new Error(
              `This page sent an input for step ${step}, but the relay takes inputs only up to step ${latest}, ` +
                `${INPUT_DELAY_STEPS} steps past the next one it plays (step ${next}).`,
            );
          }
          let at = Math.max(step, next);
          while (waiting.get(at)?.has(page.seat)) at += 1;
          if (at > latest) {
            throw new Error(
              `This page already has an input waiting for every step up to step ${latest}, so it is sending more than one a step.`,
            );
          }
          waiting.set(at, (waiting.get(at) ?? new Map()).set(page.seat, input));
        },
        leave() {
          pages.delete(page);
          const { seat } = page;
          if (seat !== null) for (const inputs of waiting.values()) inputs.delete(seat);
        },
      };
    },
    tick(): void {
      const index = played.length;
      const step: StepRecord<InputValue> = { inputs: Object.fromEntries(waiting.get(index) ?? []), reveal: options.reveal() };
      waiting.delete(index);
      played.push(step);
      for (const page of pages) page.send({ type: 'step', index, step });
    },
  };
}
