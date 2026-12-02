import {
  firstDifference,
  INPUT_DELAY_STEPS,
  stateChecksum,
  type InputLog,
  type InputValue,
  type PageMessage,
  type RelayMessage,
  type StepRecord,
} from '../../realtime/index.js';

interface RelayPage {
  readonly page: number;
  readonly seat: number | null;
  readonly send: (message: RelayMessage<InputValue>) => void;
  // This page's checksum after each step it has run, by step.
  readonly checksums: number[];
}

export interface RelayConnection {
  receive(data: string): void;
  leave(): void;
}

/** What the dev relay saves when pages disagree. Play it offline with `playRealtime(game, report)`. */
export interface DesyncReport extends InputLog<InputValue> {
  /** The first step after which pages' states disagree; `steps` runs through it. */
  readonly step: number;
  /** Each page that played that step, with the checksum it sent live and its state after that step played again, or why it has none. */
  readonly pages: readonly DesyncPage[];
}

type Capture = { readonly state: unknown } | { readonly missing: string };

type DesyncPage = { readonly page: number; readonly seat: number | null; readonly checksum: number } & Capture;


const CHECKSUM_LIMIT = 2 ** 32;

const isWholeBelow = (value: unknown, limit: number) => Number.isInteger(value) && (value as number) >= 0 && (value as number) < limit;
const isStep = (value: unknown) => isWholeBelow(value, Infinity);

const PAGE_MESSAGES: Readonly<Record<PageMessage<InputValue>['type'], { shape: string; valid(fields: Record<string, unknown>): boolean }>> = {
  input: {
    shape: '{ "type": "input", "step": <whole number of at least 0>, "input": <value> }',
    valid: ({ step, input }) => isStep(step) && input !== undefined,
  },
  checksums: {
    shape: `{ "type": "checksums", "from": <whole number of at least 0>, "checksums": [<whole number from 0 to ${CHECKSUM_LIMIT - 1}>, ...] }`,
    valid: ({ from, checksums }) => isStep(from) && Array.isArray(checksums) && checksums.every((checksum) => isWholeBelow(checksum, CHECKSUM_LIMIT)),
  },
  state: {
    shape: '{ "type": "state", "step": <whole number of at least 0>, "state": <value> }',
    valid: ({ step }) => isStep(step),
  },
};

function pageMessageOf(data: string): PageMessage<InputValue> {
  let message: unknown;
  try {
    message = JSON.parse(data);
  } catch {
    throw new Error(`The relay takes JSON messages, got ${JSON.stringify(data)}.`);
  }
  const fields = (typeof message === 'object' && message !== null ? message : {}) as Record<string, unknown>;
  const kind = typeof fields.type === 'string' && Object.hasOwn(PAGE_MESSAGES, fields.type) ? PAGE_MESSAGES[fields.type as keyof typeof PAGE_MESSAGES] : null;
  if (kind === null) throw new Error(`The relay takes "input", "checksums" and "state" messages, got ${data}.`);
  if (!kind.valid(fields)) throw new Error(`The relay takes ${kind.shape}, got ${data}.`);
  return fields as unknown as PageMessage<InputValue>;
}

// A state that cannot be checked is what a desync can look like, so it goes in the report rather than being refused.
function captureOf(state: unknown): Capture {
  try {
    stateChecksum(state);
    return { state };
  } catch (error) {
    return { missing: `its state after playing the steps again cannot be compared: ${(error instanceof Error ? error.message : String(error)).replace(/\.$/, '')}` };
  }
}

// Stands in for the platform's relay, so like it this never reads an input or a state, only carries and compares them.
export function createRealtimeRelay(options: { seats: number; seed: string; reveal(): number; desynced(report: DesyncReport): void }) {
  const pages = new Set<RelayPage>();
  const played: StepRecord<InputValue>[] = [];
  // Inputs by step, then by seat, for steps not played yet.
  const waiting = new Map<number, Map<number, InputValue>>();
  let joined = 0;
  // Only the first desync is reported: after it the pages' states stay apart.
  let desync: { readonly step: number; readonly asked: Set<RelayPage>; readonly captures: Map<RelayPage, Capture> } | null = null;
  let reported = false;

  const freeSeat = (): number | null => {
    for (let seat = 1; seat <= options.seats; seat += 1) {
      if (![...pages].some((page) => page.seat === seat)) return seat;
    }
    return null;
  };

  const reportOnceAnswered = () => {
    if (desync === null || reported || [...desync.asked].some((page) => !desync!.captures.has(page))) return;
    reported = true;
    const { step, captures } = desync;
    options.desynced({
      seed: options.seed,
      seats: options.seats,
      steps: played.slice(0, step + 1),
      step,
      pages: [...desync.asked].map((page) => ({ page: page.page, seat: page.seat, checksum: page.checksums[step], ...captures.get(page)! })),
    });
  };

  const compare = (sender: RelayPage, from: number) => {
    for (let step = from; step < sender.checksums.length && desync === null; step += 1) {
      if (![...pages].some((other) => step < other.checksums.length && other.checksums[step] !== sender.checksums[step])) continue;
      const asked = new Set([...pages].filter((page) => step < page.checksums.length));
      desync = { step, asked, captures: new Map() };
      for (const page of asked) page.send({ type: 'capture', step });
    }
  };

  const takeInput = (page: RelayPage, step: number, input: InputValue) => {
    if (page.seat === null) throw new Error('This page watches without a seat, so the relay takes no input from it.');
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
      throw new Error(`This page already has an input waiting for every step up to step ${latest}, so it is sending more than one a step.`);
    }
    waiting.set(at, (waiting.get(at) ?? new Map()).set(page.seat, input));
  };

  return {
    get pages(): number {
      return pages.size;
    },
    join(send: RelayPage['send']): RelayConnection {
      joined += 1;
      const page: RelayPage = { page: joined, seat: freeSeat(), send, checksums: [] };
      pages.add(page);
      send({ type: 'start', seed: options.seed, seats: options.seats, seat: page.seat, steps: [...played] });
      return {
        receive(data) {
          const message = pageMessageOf(data);
          if (message.type === 'input') return takeInput(page, message.step, message.input);
          if (message.type === 'checksums') {
            if (message.from !== page.checksums.length) {
              throw new Error(
                `This page sent checksums from step ${message.from}, but its next checksum is for step ${page.checksums.length}, since it has sent ${page.checksums.length}.`,
              );
            }
            const last = message.from + message.checksums.length - 1;
            if (last >= played.length) {
              throw new Error(`This page sent a checksum for step ${last}, but the relay has played only up to step ${played.length - 1}.`);
            }
            page.checksums.push(...message.checksums);
            compare(page, message.from);
            return;
          }
          if (desync === null || desync.step !== message.step || !desync.asked.has(page)) {
            throw new Error(`The relay did not ask this page for its state after step ${message.step}.`);
          }
          desync.captures.set(page, captureOf(message.state));
          reportOnceAnswered();
        },
        leave() {
          pages.delete(page);
          const { seat } = page;
          if (seat !== null) for (const inputs of waiting.values()) inputs.delete(seat);
          if (desync !== null && desync.asked.has(page) && !desync.captures.has(page)) {
            desync.captures.set(page, { missing: 'it left before sending its state' });
            reportOnceAnswered();
          }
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

const nameOf = ({ page, seat }: DesyncPage) => `page ${page} (${seat === null ? 'watching' : `seat ${seat}`})`;
const capitalized = (text: string) => text[0].toUpperCase() + text.slice(1);
const shown = (value: unknown) => {
  const text = value === undefined ? 'nothing' : JSON.stringify(value);
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
};

type Compared = DesyncPage & { readonly state: unknown };

const replayed = (page: DesyncPage): page is Compared => 'state' in page && stateChecksum(page.state) === page.checksum;

// What a page that is not among the agreeing pages did, or null for one that agrees.
function pageLine(page: DesyncPage, majority: number, reference: Compared | undefined): string | null {
  const name = capitalized(nameOf(page));
  if ('missing' in page) return `  ${name} sent no state to compare: ${page.missing}.`;
  if (!replayed(page)) {
    return `  ${name} played the steps again to a different state than it had live, so its game is not deterministic on that page: look for a clock, Math.random, or a state changed in place.`;
  }
  if (page.checksum === majority) return null;
  const difference = reference === undefined ? null : firstDifference(page.state, reference.state);
  if (difference === null || reference === undefined) return `  ${name} differs from the most pages, but none of them sent a state to compare.`;
  return `  ${name} first differs at ${difference.path}: ${shown(difference.a)} there, ${shown(difference.b)} on page ${reference.page}.`;
}

/** Says which pages agree after a desync's step, and where each other page first differs from them. */
export function describeDesync(report: DesyncReport): string {
  const counts = new Map<number, number>();
  for (const { checksum } of report.pages) counts.set(checksum, (counts.get(checksum) ?? 0) + 1);
  // The most pages agreeing wins; a tie goes to the page that joined first, as the platform's host breaks ties.
  const byJoin = [...report.pages].sort((a, b) => a.page - b.page);
  const majority = byJoin.reduce((best, page) => (counts.get(page.checksum)! > counts.get(best)! ? page.checksum : best), byJoin[0].checksum);
  const agreeing = byJoin.filter((page): page is Compared => page.checksum === majority && replayed(page));
  const names = agreeing.map(nameOf);
  return [
    `Pages disagree after step ${report.step}.`,
    ...(names.length > 1 ? [`  ${capitalized(`${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)} agree.`] : []),
    ...byJoin.flatMap((page) => pageLine(page, majority, agreeing.at(0)) ?? []),
  ].join('\n');
}
