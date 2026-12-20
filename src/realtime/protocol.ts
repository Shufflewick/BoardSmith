import { stateChecksum } from './checksum.js';
import { REVEAL_LIMIT, type InputValue, type RealtimeOutcome, type StepRecord } from './game.js';
import { HOST_ACTIONS, isThemeTokens, readHostAction, readHostChrome, type HostAction, type HostChrome } from '../ui/hostChrome.js';

export { stateChecksum, HOST_ACTIONS };
export type { InputValue, StepRecord, HostAction, HostChrome };

/**
 * The version of the messages below. A page sends it in its `hello` and a relay in its `snapshot`; a side that
 * reads a version it does not speak refuses the other rather than misread it, so a published bundle and a newer relay can tell.
 * `boardsmith build` stamps it into a real-time manifest as `realtimeProtocol`, so a host can refuse a bundle at upload.
 */
export const REALTIME_PROTOCOL_VERSION = 9;
/** How fast a relay plays steps until a player changes the speed. */
export const STEPS_PER_SECOND = 20;
/** The fastest speed a page may ask a relay for. */
export const MAX_STEPS_PER_SECOND = 60;
/** Steps between a page reading its held input and the step that input applies to: about 100 ms at 20 steps a second. */
export const INPUT_DELAY_STEPS = 2;
/** The path on the game page's own host where the client runtime finds its relay unless the platform opens the socket itself. */
export const REALTIME_RELAY_PATH = '/__boardsmith/realtime';
/** The query parameter a host adds to a real-time page's address, so the page asks the window that frames it for its relay's address. */
export const REALTIME_HOST_PARAM = 'boardsmith-host';
/** The `source` of every message between a real-time page and the window that frames it. */
export const REALTIME_BRIDGE_SOURCE = 'boardsmith-realtime';
/** One past the largest checksum `stateChecksum` gives. */
export const CHECKSUM_LIMIT = 2 ** 32;

/** Which match a page plays: the relay chooses it, and a page names it again when it reconnects. */
export interface MatchIdentity {
  readonly id: string;
  readonly seed: string;
  /** How many seats play, numbered 1 to `seats`. */
  readonly seats: number;
  /** The `realtimeGame.scenarios` entry the match starts from in place of setup, left out for setup. */
  readonly scenario?: string;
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
 * Where a snapshot's or a capture's steps start from: the match's setup, a state the relay sends, or the state the
 * page holds. A page that installs a snapshot plays its steps from the step after the base, sends its next checksum
 * for that step, and sends inputs only for steps after the ones the snapshot gives it.
 */
export type SnapshotBase =
  | { readonly from: 'setup' }
  | ({ readonly from: 'state'; readonly state: unknown } & HeldState)
  | ({ readonly from: 'held' } & HeldState);

/** What the relay sends a page. */
export type RelayMessage<Input extends InputValue> =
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
  | {
      /**
       * Asks for the page's state after `step`, played again from `base` through `steps`, which end at `step`. The
       * relay carries the steps so a page need keep none, and the replay shows a page whose game is not deterministic.
       */
      readonly type: 'capture';
      readonly step: number;
      readonly base: SnapshotBase;
      readonly steps: readonly StepRecord<Input>[];
    }
  | { readonly type: 'status'; readonly status: RelayStatus }
  | { readonly type: 'refused'; readonly reason: string };

export type ControlCommand =
  | { readonly command: 'pause' }
  | { readonly command: 'resume' }
  | { readonly command: 'speed'; readonly stepsPerSecond: number };

/** What a page sends the relay. */
export type PageMessage<Input extends InputValue> =
  | {
      readonly type: 'hello';
      readonly version: typeof REALTIME_PROTOCOL_VERSION;
      readonly match: MatchIdentity | null;
      readonly seat: number | null;
      readonly held: HeldState | null;
    }
  | { readonly type: 'input'; readonly step: number; readonly input: Input }
  // `snapshot` counts snapshots installed on this connection, so the relay can drop checksums from a state it replaced.
  | { readonly type: 'checksums'; readonly snapshot: number; readonly from: number; readonly checksums: readonly number[] }
  | { readonly type: 'state'; readonly step: number; readonly state: unknown }
  | ({ readonly type: 'control' } & ControlCommand);

/** What a page under a host posts the window that frames it, once for each try to reach the relay. */
export interface RelayAddressRequest {
  readonly source: typeof REALTIME_BRIDGE_SOURCE;
  readonly type: 'relay-request';
  readonly version: typeof REALTIME_PROTOCOL_VERSION;
  readonly requestId: string;
}

/**
 * What a page under a host posts the window that frames it when its game ends, and again after each snapshot that leaves it ended:
 * the seats that won (several for a tie, none when nobody won), or `draw: true` for a draw.
 */
export type GameOver = {
  readonly source: typeof REALTIME_BRIDGE_SOURCE;
  readonly type: 'game-over';
  readonly version: typeof REALTIME_PROTOCOL_VERSION;
} & RealtimeOutcome;

/** What a page under a host posts once it is mounted; `hostBar` when it draws the host's bar itself, so the host can drop its own. */
export interface RealtimeReady {
  readonly source: typeof REALTIME_BRIDGE_SOURCE;
  readonly type: 'realtime_ready';
  readonly version: typeof REALTIME_PROTOCOL_VERSION;
  readonly hostBar?: true;
}

/** One of the host's bar items, chosen. The page names the action and the host decides what it does. */
export interface RealtimeHostAction {
  readonly source: typeof REALTIME_BRIDGE_SOURCE;
  readonly type: 'host_action';
  readonly version: typeof REALTIME_PROTOCOL_VERSION;
  readonly action: HostAction;
}

/** What a page under a host posts the window that frames it. */
export type PageBridgeMessage = RelayAddressRequest | GameOver | RealtimeReady | RealtimeHostAction;

/** Each seat's player name, seat 1 first, one for every seat of the match; null for a seat the host does not name. */
export type SeatNames = readonly (string | null)[];

/** The host's answer to one request: a freshly authorised relay address, or why the page may not play. */
export type RelayAddressAnswer =
  | {
      readonly source: typeof REALTIME_BRIDGE_SOURCE;
      readonly type: 'relay-address';
      readonly requestId: string;
      readonly url: string;
      /** Left out to name no seat. */
      readonly names?: SeatNames;
    }
  | { readonly source: typeof REALTIME_BRIDGE_SOURCE; readonly type: 'relay-refused'; readonly requestId: string; readonly reason: string };

/** What a host posts a real-time page it frames: answers to its requests, the frame's safe areas in CSS pixels, its look, and the bar it offers. */
export type HostBridgeMessage =
  | RelayAddressAnswer
  | {
      readonly source: typeof REALTIME_BRIDGE_SOURCE;
      readonly type: 'safe_area';
      readonly top: number;
      readonly right: number;
      readonly bottom: number;
      readonly left: number;
    }
  | {
      readonly source: typeof REALTIME_BRIDGE_SOURCE;
      readonly type: 'realtime_theme';
      readonly theme?: Readonly<Record<string, string>>;
      readonly scheme?: 'light' | 'dark' | 'auto';
    }
  | ({ readonly source: typeof REALTIME_BRIDGE_SOURCE; readonly type: 'host_chrome' } & HostChrome);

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
const isId = (value: unknown) => isText(value) && value !== '';
// A browser refuses a WebSocket address with a fragment.
const isRelayUrl = (value: unknown) => isText(value) && /^wss?:\/\/[^\s/?#]+[^\s#]*$/.test(value);
const isName = (value: unknown) => isText(value) && value.trim() !== '';
const isNames = (value: unknown) => value === undefined || (Array.isArray(value) && value.length > 0 && value.every(orNull(isName)));
const isInset = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const shaped = (checks: Record<string, Check>): Check => (value) => isFields(value) && Object.entries(checks).every(([key, check]) => check(value[key]));

const isMatch = (value: unknown) => shaped({ id: isText, seed: isText, seats: isSeat, scenario: (scenario) => scenario === undefined || isId(scenario) })(value);
const isHeld = shaped({ step: isStep, checksum: isChecksum });
const isStatus = shaped({ paused: (value) => typeof value === 'boolean', stepsPerSecond: isSpeed });
// Left out when no bot plays, so a record has one form; a seat a bot plays has no input of its own.
const isBots = (bots: unknown, inputs: unknown) =>
  bots === undefined ||
  (Array.isArray(bots) && bots.length > 0 && bots.every((seat, at) => isSeat(seat) && (at === 0 || seat > bots[at - 1])) &&
    bots.every((seat) => !Object.hasOwn(inputs as Fields, seat)));
const isStepRecord: Check = (step) =>
  shaped({
    inputs: (inputs) => isFields(inputs) && Object.keys(inputs).every((key) => /^[1-9]\d*$/.test(key)),
    reveal: whole(0, REVEAL_LIMIT),
  })(step) && isBots((step as Fields).bots, (step as Fields).inputs);
const isBase: Check = (base) =>
  isFields(base) &&
  (base.from === 'setup' || (base.from === 'held' && isHeld(base)) || (base.from === 'state' && isHeld(base) && isPresent(base.state)));
const isSteps: Check = (steps) => Array.isArray(steps) && steps.every(isStepRecord);
/** The step a base is the state after: -1 for the match's setup. */
export const baseStep = (base: SnapshotBase): number => (base.from === 'setup' ? -1 : base.step);
const seatWithin = (seat: unknown, match: unknown) => seat === null || (seat as number) <= (match as MatchIdentity).seats;
const stepsWithin = (steps: unknown, match: unknown) =>
  (steps as StepRecord<InputValue>[]).every(({ inputs, bots = [] }) => [...Object.keys(inputs).map(Number), ...bots].every((seat) => seatWithin(seat, match)));

interface Kind {
  readonly shape: string;
  // Checked before the shape, so a message from another version is refused for its version rather than its shape.
  readonly versioned?: true;
  valid(fields: Fields): boolean;
}

const HELD_SHAPE = '{ "step": <whole number of at least 0>, "checksum": <checksum> }';
const MATCH_SHAPE = '{ "id": <text>, "seed": <text>, "seats": <whole number of at least 1>, "scenario": <text that is not empty>, left out for setup }';
const STEP_SHAPE =
  '{ "inputs": { <seat number>: <value>, ... }, "bots": [<seat number>, ...] in seat order, each once, with no input, left out when none, ' +
  '"reveal": <whole number from 0 to 4294967295> }';
const BASE_SHAPE = '{ "from": "setup" } or { "from": "state", "step", "checksum", "state" } or { "from": "held", "step", "checksum" }';
const STATUS_SHAPE = `{ "paused": <true or false>, "stepsPerSecond": <whole number from 1 to ${MAX_STEPS_PER_SECOND}> }`;

const RELAY_KINDS: Readonly<Record<RelayMessage<InputValue>['type'], Kind>> = {
  snapshot: {
    versioned: true,
    shape:
      `{ "type": "snapshot", "version": ${REALTIME_PROTOCOL_VERSION}, "match": ${MATCH_SHAPE}, "seat": <seat number up to the match's seats, or null>, ` +
      `"base": ${BASE_SHAPE}, "steps": [${STEP_SHAPE} with seats up to the match's seats, ...], "status": ${STATUS_SHAPE} }`,
    valid: ({ match, seat, base, steps, status }) =>
      isMatch(match) && orNull(isSeat)(seat) && seatWithin(seat, match) && isBase(base) && isSteps(steps) && stepsWithin(steps, match) && isStatus(status),
  },
  step: {
    shape: `{ "type": "step", "index": <whole number of at least 0>, "step": ${STEP_SHAPE} }`,
    valid: ({ index, step }) => isStep(index) && isStepRecord(step),
  },
  capture: {
    shape: `{ "type": "capture", "step": <the base's step plus the number of steps>, "base": ${BASE_SHAPE}, "steps": [${STEP_SHAPE}, ...] }`,
    valid: ({ step, base, steps }) =>
      isStep(step) && isBase(base) && isSteps(steps) && step === baseStep(base as SnapshotBase) + (steps as unknown[]).length,
  },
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

const BRIDGE = `"source": "${REALTIME_BRIDGE_SOURCE}"`;

const HOST_ACTION_NAMES = HOST_ACTIONS.map((action) => `"${action}"`).join(', ');

const PAGE_BRIDGE_KINDS: Readonly<Record<PageBridgeMessage['type'], Kind>> = {
  'relay-request': {
    versioned: true,
    shape: `{ ${BRIDGE}, "type": "relay-request", "version": ${REALTIME_PROTOCOL_VERSION}, "requestId": <text> }`,
    valid: ({ requestId }) => isId(requestId),
  },
  'game-over': {
    versioned: true,
    shape:
      `{ ${BRIDGE}, "type": "game-over", "version": ${REALTIME_PROTOCOL_VERSION}, "winners": [<seat number>, ...] with no seat twice } ` +
      'or { ..., "draw": true } with no winners',
    valid: ({ winners, draw }) =>
      draw === undefined ? Array.isArray(winners) && winners.every(isSeat) && new Set(winners).size === winners.length : draw === true && winners === undefined,
  },
  realtime_ready: {
    versioned: true,
    shape: `{ ${BRIDGE}, "type": "realtime_ready", "version": ${REALTIME_PROTOCOL_VERSION}, "hostBar": true, left out when the page draws no host bar }`,
    valid: ({ hostBar }) => hostBar === undefined || hostBar === true,
  },
  host_action: {
    versioned: true,
    shape: `{ ${BRIDGE}, "type": "host_action", "version": ${REALTIME_PROTOCOL_VERSION}, "action": one of ${HOST_ACTION_NAMES} }`,
    valid: (fields) => typeof readHostAction(fields) !== 'string',
  },
};

const HOST_KINDS: Readonly<Record<HostBridgeMessage['type'], Kind>> = {
  'relay-address': {
    shape:
      `{ ${BRIDGE}, "type": "relay-address", "requestId": <text>, "url": <ws:// or wss:// address with no #fragment>, ` +
      '"names": [<player name that is not blank, or null>, ...] one for each seat, left out to name none }',
    valid: ({ requestId, url, names }) => isId(requestId) && isRelayUrl(url) && isNames(names),
  },
  'relay-refused': {
    shape: `{ ${BRIDGE}, "type": "relay-refused", "requestId": <text>, "reason": <text> }`,
    valid: ({ requestId, reason }) => isId(requestId) && isText(reason),
  },
  safe_area: {
    shape: `{ ${BRIDGE}, "type": "safe_area", "top", "right", "bottom", "left": each a number of CSS pixels, 0 or more }`,
    valid: shaped({ top: isInset, right: isInset, bottom: isInset, left: isInset }),
  },
  realtime_theme: {
    shape: `{ ${BRIDGE}, "type": "realtime_theme", "theme": { <--bsg-* token>: <text>, ... }, "scheme": "light", "dark" or "auto" }, each left out to keep what the page has`,
    valid: ({ theme, scheme }) => (theme === undefined || isThemeTokens(theme)) && (scheme === undefined || scheme === 'light' || scheme === 'dark' || scheme === 'auto'),
  },
  host_chrome: {
    shape:
      `{ ${BRIDGE}, "type": "host_chrome", "items": [each of ${HOST_ACTION_NAMES} at most once], "unread": { "chat", "messages": whole numbers of 0 or more }, ` +
      '"connection": "good", "slow" or "lost", "helpUrl": <http:// or https:// address, with "help" among the items>, "notice": <text that is not blank>, ' +
      '"theme": { <--bsg-* token>: <text>, ... }, each but items left out for none }',
    valid: (fields) => typeof readHostChrome(fields) !== 'string',
  },
};

const listed = (names: readonly string[]) =>
  names.length === 1 ? `"${names[0]}"` : `${names.slice(0, -1).map((name) => `"${name}"`).join(', ')} and "${names.at(-1)}"`;

interface Reader {
  readonly kinds: Readonly<Record<string, Kind>>;
  readonly takes: string;
  readonly peer: string;
}

// `shown` gives the message as an error quotes it, built only for an error.
function read(message: unknown, shown: () => string, { kinds, takes, peer }: Reader): Fields {
  const fields = isFields(message) ? message : {};
  const kind = typeof fields.type === 'string' && Object.hasOwn(kinds, fields.type) ? kinds[fields.type] : undefined;
  if (kind === undefined) throw new Error(`${takes} ${listed(Object.keys(kinds))} messages, got ${shown()}.`);
  if (kind.versioned && fields.version !== REALTIME_PROTOCOL_VERSION) {
    throw new Error(
      `${takes} real-time protocol version ${REALTIME_PROTOCOL_VERSION}, got a "${fields.type}" message for version ${JSON.stringify(fields.version)}. ` +
        `The game page and ${peer} come from different BoardSmith versions: reload the page, and if this stays, publish the game again.`,
    );
  }
  if (!kind.valid(fields)) throw new Error(`${takes} ${kind.shape}, got ${shown()}.`);
  return fields;
}

function parsed(data: string, reader: Reader): Fields {
  let message: unknown;
  try {
    message = JSON.parse(data);
  } catch {
    throw new Error(`${reader.takes} JSON messages, got ${JSON.stringify(data)}.`);
  }
  return read(message, () => data, reader);
}

// A window hears messages from every sender, so one that is not part of the bridge is passed over, not refused.
const bridged = (message: unknown, reader: Reader): Fields | null =>
  isFields(message) && message.source === REALTIME_BRIDGE_SOURCE ? read(message, () => asJson(message), reader) : null;

// A structured clone may hold a cycle or a BigInt, which JSON cannot write.
function asJson(message: unknown): string {
  try {
    return JSON.stringify(message);
  } catch {
    return 'a message that cannot be shown as JSON';
  }
}

/**
 * Read a page's message, as a relay receives it. Checks the envelope and its counters only: the game checks its own
 * input, and the relay checks what this page may do (its seat, its rate) and whether the step and state fit the match.
 */
export function parsePageMessage(data: string): PageMessage<InputValue> {
  return parsed(data, { kinds: PAGE_KINDS, takes: 'The relay takes', peer: 'its relay' }) as unknown as PageMessage<InputValue>;
}

/** Read the relay's message, as a page receives it. Checks the envelope and its counters only, as `parsePageMessage` does. */
export function parseRelayMessage(data: string): RelayMessage<InputValue> {
  return parsed(data, { kinds: RELAY_KINDS, takes: 'A real-time page takes', peer: 'its relay' }) as unknown as RelayMessage<InputValue>;
}

/**
 * Read a message a host's window receives, as the host of a real-time page does: a page's request for its relay's
 * address, its game's end, its ready, a bar action, or null for a message that is not part of the bridge. The host answers each request from
 * the page's frame with a freshly authorised address or a refusal, posted to that frame with the same `requestId`.
 */
export function parsePageBridgeMessage(message: unknown): PageBridgeMessage | null {
  return bridged(message, { kinds: PAGE_BRIDGE_KINDS, takes: "A real-time page's host takes", peer: 'its host' }) as PageBridgeMessage | null;
}

/** Read a message a real-time page's window receives from its host: an answer to its request, its safe areas, look or bar, or null for a message that is not part of the bridge. */
export function parseHostBridgeMessage(message: unknown): HostBridgeMessage | null {
  return bridged(message, { kinds: HOST_KINDS, takes: 'A real-time page takes', peer: 'its host' }) as HostBridgeMessage | null;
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
