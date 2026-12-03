import { stateChecksum } from './checksum.js';
import { REVEAL_LIMIT, type InputValue, type StepRecord } from './game.js';

/**
 * The version of the messages below. A page sends it in its `hello` and a relay in its `snapshot`; a side that
 * reads a version it does not speak refuses the other rather than misread it, so a published bundle and a newer relay can tell.
 */
export const REALTIME_PROTOCOL_VERSION = 1;
/** How fast a relay plays steps until a player changes the speed. */
export const STEPS_PER_SECOND = 20;
/** The fastest speed a page may ask a relay for. */
export const MAX_STEPS_PER_SECOND = 60;
/** Steps between a page reading its held input and the step that input applies to: about 100 ms at 20 steps a second. */
export const INPUT_DELAY_STEPS = 2;
/** The path on the game page's own host where the client runtime finds its relay unless the platform opens the socket itself. */
export const REALTIME_RELAY_PATH = '/__boardsmith/realtime';
/** One past the largest checksum `stateChecksum` gives. */
export const CHECKSUM_LIMIT = 2 ** 32;

/** Which match a page plays: the relay chooses it, and a page names it again when it reconnects. */
export interface MatchIdentity {
  readonly id: string;
  readonly seed: string;
  /** How many seats play, numbered 1 to `seats`. */
  readonly seats: number;
}

/** A state a page holds: its state after step `step`, and that state's checksum. */
export interface HeldState {
  readonly step: number;
  readonly checksum: number;
}

export interface RelayStatus {
  /** True while the relay plays no steps: a player paused it, or it is putting pages that disagree back in step. */
  readonly paused: boolean;
  readonly stepsPerSecond: number;
}

/**
 * Where a snapshot's steps start from: the match's setup, a state the relay sends, or the state the page said it
 * holds in its `hello`. A page that installs one plays the snapshot's steps from the step after it, sends its next
 * checksum for that step, and sends inputs only for steps after the ones the snapshot gives it.
 */
export type SnapshotBase =
  | { readonly from: 'setup' }
  | ({ readonly from: 'state'; readonly state: unknown } & HeldState)
  | ({ readonly from: 'held' } & HeldState);

/** What the relay sends a page. */
export type RelayMessage<Input extends InputValue> =
  /** The one way a page takes a state: on joining, late or not, on reconnecting, and to repair a desync. */
  | {
      readonly type: 'snapshot';
      readonly version: typeof REALTIME_PROTOCOL_VERSION;
      readonly match: MatchIdentity;
      /** The seat this page plays, or null for a page that only watches. */
      readonly seat: number | null;
      readonly base: SnapshotBase;
      /** Every step after the base, in order, which the page plays before it draws. */
      readonly steps: readonly StepRecord<Input>[];
      readonly status: RelayStatus;
    }
  | { readonly type: 'step'; readonly index: number; readonly step: StepRecord<Input> }
  /** Asks for the page's state after `step`, to compare pages that disagree or to recover the match after the relay restarts. */
  | { readonly type: 'capture'; readonly step: number }
  | { readonly type: 'status'; readonly status: RelayStatus }
  /** The relay will not play with this page; it shows the player `reason` and does not reconnect. */
  | { readonly type: 'refused'; readonly reason: string };

export type ControlCommand =
  | { readonly command: 'pause' }
  | { readonly command: 'resume' }
  | { readonly command: 'speed'; readonly stepsPerSecond: number };

/** What a page sends the relay. */
export type PageMessage<Input extends InputValue> =
  /** First on every connection: which match, seat and state the page holds, all null for a page that holds none. */
  | {
      readonly type: 'hello';
      readonly version: typeof REALTIME_PROTOCOL_VERSION;
      readonly match: MatchIdentity | null;
      readonly seat: number | null;
      readonly held: HeldState | null;
    }
  /** A seated page's input. One for a step the relay has already played applies at its next step instead. */
  | { readonly type: 'input'; readonly step: number; readonly input: Input }
  /**
   * The checksum of the page's state after each step it ran this frame, the first after step `from`. `snapshot` counts
   * the snapshots the page has installed on this connection, 1 for the first, so the relay can drop checksums sent
   * from a state it has since replaced.
   */
  | { readonly type: 'checksums'; readonly snapshot: number; readonly from: number; readonly checksums: readonly number[] }
  /** The page's state after `step`, answering the relay's capture. */
  | { readonly type: 'state'; readonly step: number; readonly state: unknown }
  | ({ readonly type: 'control' } & ControlCommand);

type Fields = Record<string, unknown>;
type Check = (value: unknown) => boolean;

const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);
const whole = (min: number, limit = Infinity): Check => (value) => Number.isInteger(value) && (value as number) >= min && (value as number) < limit;
const isStep = whole(0);
const isSeat = whole(1);
const isCount = isSeat;
const isChecksum = whole(0, CHECKSUM_LIMIT);
const isSpeed = whole(1, MAX_STEPS_PER_SECOND + 1);
const orNull = (check: Check): Check => (value) => value === null || check(value);
const isText = (value: unknown) => typeof value === 'string';
const isPresent = (value: unknown) => value !== undefined;
const shaped = (checks: Record<string, Check>): Check => (value) => isFields(value) && Object.entries(checks).every(([key, check]) => check(value[key]));

const isMatch = (value: unknown) => shaped({ id: isText, seed: isText, seats: isSeat })(value);
const isHeld = shaped({ step: isStep, checksum: isChecksum });
const isStatus = shaped({ paused: (value) => typeof value === 'boolean', stepsPerSecond: isSpeed });
const isStepRecord = shaped({
  inputs: (inputs) => isFields(inputs) && Object.keys(inputs).every((key) => /^[1-9]\d*$/.test(key)),
  reveal: whole(0, REVEAL_LIMIT),
});
const isBase: Check = (base) =>
  isFields(base) &&
  (base.from === 'setup' || (base.from === 'held' && isHeld(base)) || (base.from === 'state' && isHeld(base) && isPresent(base.state)));
const seatWithin = (seat: unknown, match: unknown) => seat === null || (seat as number) <= (match as MatchIdentity).seats;

interface Kind {
  readonly shape: string;
  // Checked before the shape, so a message from another version is refused for its version rather than its shape.
  readonly versioned?: true;
  valid(fields: Fields): boolean;
}

const HELD_SHAPE = '{ "step": <whole number of at least 0>, "checksum": <checksum> }';
const MATCH_SHAPE = '{ "id": <text>, "seed": <text>, "seats": <whole number of at least 1> }';
const STEP_SHAPE = '{ "inputs": { <seat number>: <value>, ... }, "reveal": <whole number from 0 to 4294967295> }';
const STATUS_SHAPE = `{ "paused": <true or false>, "stepsPerSecond": <whole number from 1 to ${MAX_STEPS_PER_SECOND}> }`;

const RELAY_KINDS: Readonly<Record<RelayMessage<InputValue>['type'], Kind>> = {
  snapshot: {
    versioned: true,
    shape:
      `{ "type": "snapshot", "version": ${REALTIME_PROTOCOL_VERSION}, "match": ${MATCH_SHAPE}, "seat": <seat number up to the match's seats, or null>, ` +
      `"base": { "from": "setup" } or { "from": "state", "step", "checksum", "state" } or { "from": "held", "step", "checksum" }, "steps": [${STEP_SHAPE}, ...], "status": ${STATUS_SHAPE} }`,
    valid: ({ match, seat, base, steps, status }) =>
      isMatch(match) && orNull(isSeat)(seat) && seatWithin(seat, match) && isBase(base) &&
      Array.isArray(steps) && steps.every(isStepRecord) && isStatus(status),
  },
  step: {
    shape: `{ "type": "step", "index": <whole number of at least 0>, "step": ${STEP_SHAPE} }`,
    valid: ({ index, step }) => isStep(index) && isStepRecord(step),
  },
  capture: { shape: '{ "type": "capture", "step": <whole number of at least 0> }', valid: ({ step }) => isStep(step) },
  status: { shape: `{ "type": "status", "status": ${STATUS_SHAPE} }`, valid: ({ status }) => isStatus(status) },
  refused: { shape: '{ "type": "refused", "reason": <text> }', valid: ({ reason }) => isText(reason) },
};

const PAGE_KINDS: Readonly<Record<PageMessage<InputValue>['type'], Kind>> = {
  hello: {
    versioned: true,
    shape: `{ "type": "hello", "version": ${REALTIME_PROTOCOL_VERSION}, "match": ${MATCH_SHAPE} or null, "seat": <seat number up to the match's seats, or null>, "held": ${HELD_SHAPE} or null }`,
    valid: ({ match, seat, held }) =>
      orNull(isMatch)(match) && orNull(isSeat)(seat) && (match === null ? seat === null && held === null : seatWithin(seat, match)) &&
      orNull(isHeld)(held),
  },
  input: {
    shape: '{ "type": "input", "step": <whole number of at least 0>, "input": <value> }',
    valid: ({ step, input }) => isStep(step) && isPresent(input),
  },
  checksums: {
    shape: `{ "type": "checksums", "snapshot": <whole number of at least 1>, "from": <whole number of at least 0>, "checksums": [<whole number from 0 to ${CHECKSUM_LIMIT - 1}>, ...] }`,
    valid: ({ snapshot, from, checksums }) => isCount(snapshot) && isStep(from) && Array.isArray(checksums) && checksums.every(isChecksum),
  },
  state: {
    shape: '{ "type": "state", "step": <whole number of at least 0>, "state": <value> }',
    valid: ({ step, state }) => isStep(step) && isPresent(state),
  },
  control: {
    shape: `{ "type": "control", "command": "pause" or "resume" } or { "type": "control", "command": "speed", "stepsPerSecond": <whole number from 1 to ${MAX_STEPS_PER_SECOND}> }`,
    valid: ({ command, stepsPerSecond }) => command === 'pause' || command === 'resume' || (command === 'speed' && isSpeed(stepsPerSecond)),
  },
};

const listed = (names: readonly string[]) => `${names.slice(0, -1).map((name) => `"${name}"`).join(', ')} and "${names.at(-1)}"`;

function parsed(data: string, kinds: Readonly<Record<string, Kind>>, takes: string): Fields {
  let message: unknown;
  try {
    message = JSON.parse(data);
  } catch {
    throw new Error(`${takes} JSON messages, got ${JSON.stringify(data)}.`);
  }
  const fields = isFields(message) ? message : {};
  const kind = typeof fields.type === 'string' && Object.hasOwn(kinds, fields.type) ? kinds[fields.type] : null;
  if (kind === null) throw new Error(`${takes} ${listed(Object.keys(kinds))} messages, got ${data}.`);
  if (kind.versioned && fields.version !== REALTIME_PROTOCOL_VERSION) {
    throw new Error(
      `${takes} real-time protocol version ${REALTIME_PROTOCOL_VERSION}, got a "${fields.type}" message for version ${JSON.stringify(fields.version)}. ` +
        'The game page and its relay come from different BoardSmith versions: reload the page, and if this stays, publish the game again.',
    );
  }
  if (!kind.valid(fields)) throw new Error(`${takes} ${kind.shape}, got ${data}.`);
  return fields;
}

/**
 * Read a page's message, as a relay receives it. Checks the envelope and its counters only: the game checks its own
 * input, and the relay checks what this page may do (its seat, its rate) and whether the step and state fit the match.
 */
export function parsePageMessage(data: string): PageMessage<InputValue> {
  return parsed(data, PAGE_KINDS, 'The relay takes') as unknown as PageMessage<InputValue>;
}

/** Read the relay's message, as a page receives it. Checks the envelope and its counters only, as `parsePageMessage` does. */
export function parseRelayMessage(data: string): RelayMessage<InputValue> {
  return parsed(data, RELAY_KINDS, 'A real-time page takes') as unknown as RelayMessage<InputValue>;
}

/**
 * Why a state cannot be adopted as the state after `held.step` with `held.checksum`, or null when it can. A relay
 * checks a state before sending it as a snapshot, and a page before installing one: a step and a checksum that match
 * are not enough when the state itself does not.
 */
export function snapshotStateProblem(held: HeldState, state: unknown): string | null {
  let checksum: number;
  try {
    checksum = stateChecksum(state);
  } catch (error) {
    return `its state after step ${held.step} cannot be checked: ${error instanceof Error ? error.message : String(error)}`;
  }
  return checksum === held.checksum ? null : `its state after step ${held.step} has checksum ${checksum}, not the ${held.checksum} it claims`;
}
