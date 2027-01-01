// Kept apart from browser-realtime-smoke.ts so what the check concludes is plain code a vitest test can drive.
import { stateChecksum } from '../realtime/checksum.js';
import { playRealtime, type InputLog, type InputValue, type RealtimeGame, type StepRecord } from '../realtime/game.js';
import { parsePageMessage, parseRelayMessage, type MatchIdentity } from '../realtime/protocol.js';

export const REALTIME_SMOKE_ANNOTATION = 'boardsmith-realtime-smoke';

/** A control on the page: a key as Playwright names it, or a touch control's selector, held at a share of its size. */
export type RealtimeSmokeControl =
  | { readonly key: string }
  | { readonly touch: string; readonly at?: { readonly x: number; readonly y: number } };

export interface RealtimeSmokeRecord {
  readonly controls: readonly string[];
  readonly watcherSeat: number | null;
}

export const controlName = (control: RealtimeSmokeControl): string =>
  'key' in control ? `the ${control.key} key` : `the touch control ${control.touch}`;

export const PHONE_SIZE = { width: 390, height: 844 } as const;

// Chromium puts its launch settings back over a page's `hasTouch` whenever its preferences change, as when this machine's captions do (#1955), so a phone's Chromium is launched with these. Every page in it is a touch screen.
export const TOUCH_SCREEN = '--blink-settings=primaryHoverType=1,availableHoverTypes=1,primaryPointerType=2,availablePointerTypes=2,maxTouchPoints=1';

export interface MissingControlPage {
  readonly control: 'absent' | 'hidden' | 'shown';
  readonly notice: string;
}

const WHERE_IT_WAS = {
  absent: 'Nothing on the page matches it.',
  hidden: 'The page has it, but hidden.',
  shown: 'The page shows it now, so it came late or never held still.',
} as const;

export function touchControlMissing(control: RealtimeSmokeControl, when: string, page: MissingControlPage): string {
  const said = page.notice === '' ? '' : ` The page says: ${page.notice}`;
  return `${controlName(control)} could not be pressed on seat 1's page, a ${PHONE_SIZE.width}x${PHONE_SIZE.height} touch screen, ${when}. ${WHERE_IT_WAS[page.control]}${said}`;
}

export function realtimeSmokeSummary(record: RealtimeSmokeRecord): string {
  const second = record.watcherSeat === null ? 'a watcher' : `seat ${record.watcherSeat}`;
  return (
    `Two pages played one match in step, seat 1 on a phone and ${second} on a desktop, in a host's frame. Each of ${record.controls.length} controls ` +
    `pressed on seat 1's page changed the state both pages held: ${record.controls.join(', ')}.`
  );
}

export class RealtimePageLog {
  match: MatchIdentity | null = null;
  seat: number | null = null;
  snapshots = 0;
  readonly problems: string[] = [];
  readonly checksums = new Map<number, number>();
  readonly inputs: number[] = [];
  private base: { readonly step: number; readonly state: unknown } | undefined;
  private steps: StepRecord<InputValue>[] = [];

  constructor(readonly name: string) {}

  get lastStep(): number {
    return (this.base?.step ?? -1) + this.steps.length;
  }

  heard(data: string): void {
    const message = parseRelayMessage(data);
    if (message.type === 'snapshot') {
      this.snapshots += 1;
      if (this.snapshots > 1) {
        this.problems.push(`${this.name} was sent the match again by the relay, so it had fallen out of step with the other page or lost the relay.`);
      }
      if (message.base.from === 'held') throw new Error(`${this.name} was told to keep a state it held before it had one.`);
      this.match = message.match;
      this.seat = message.seat;
      this.base = message.base.from === 'state' ? { step: message.base.step, state: message.base.state } : undefined;
      this.steps = [...message.steps];
    } else if (message.type === 'step') {
      if (message.index === this.lastStep + 1) this.steps.push(message.step);
      else this.problems.push(`${this.name} was sent step ${message.index} after step ${this.lastStep}.`);
    } else if (message.type === 'capture') {
      this.problems.push(`The relay asked ${this.name} for its state after step ${message.step}, which it does only when the pages disagree about the state.`);
    } else if (message.type === 'refused') {
      this.problems.push(`The relay refused ${this.name}: ${message.reason}`);
    }
  }

  said(data: string): void {
    const message = parsePageMessage(data);
    if (message.type === 'input') this.inputs.push(message.step);
    else if (message.type === 'checksums') message.checksums.forEach((checksum, offset) => this.checksums.set(message.from + offset, checksum));
  }

  inputLog(end: number, without?: { readonly seat: number; readonly since: number }): InputLog<InputValue> {
    const first = (this.base?.step ?? -1) + 1;
    const steps = this.steps.slice(0, end - first + 1).map((step, offset) => {
      if (without === undefined || first + offset <= without.since || !(without.seat in step.inputs)) return step;
      const { [without.seat]: _left, ...inputs } = step.inputs;
      return { ...step, inputs };
    });
    return { seed: this.match!.seed, seats: this.match!.seats, ...(this.base === undefined ? {} : { base: this.base }), steps };
  }

  played(seat: number, since: number, end: number): boolean {
    const first = (this.base?.step ?? -1) + 1;
    return this.steps.some((step, offset) => first + offset > since && first + offset <= end && seat in step.inputs);
  }
}

export function controlProblem<State, Input extends InputValue>(
  game: RealtimeGame<State, Input>,
  driver: RealtimePageLog,
  pages: readonly RealtimePageLog[],
  control: RealtimeSmokeControl,
  since: number,
  end: number,
): string | null {
  const seat = driver.seat!;
  const name = controlName(control);
  if (!driver.played(seat, since, end)) {
    return `${driver.name} sent an input while ${name} was held, but no step the relay played through step ${end} carried an input from seat ${seat}.`;
  }
  const expected = stateChecksum(stateAt(game, driver, end));
  for (const page of pages) {
    const held = page.checksums.get(end);
    if (held !== expected) {
      return (
        `After step ${end}, ${page.name} held a state with checksum ${held}, but playing the match's steps headless gives ${expected}. ` +
        'The game is not deterministic: look for Math.random, a clock, or state kept outside the state the step returns.'
      );
    }
  }
  return null;
}

// Every step is compared, since a button may change the state only while it is held.
export function changedTheState<State, Input extends InputValue>(game: RealtimeGame<State, Input>, driver: RealtimePageLog, since: number, end: number): boolean {
  const played = driver.inputLog(end);
  const without = driver.inputLog(end, { seat: driver.seat!, since }).steps.slice(since - end);
  const next = (state: State, step: StepRecord<InputValue>, at: number): State =>
    playRealtime(game as RealtimeGame<State, InputValue>, { ...played, base: { step: at - 1, state }, steps: [step] });
  let pressed = stateAt(game, driver, since);
  let left = pressed;
  return played.steps.slice(since - end).some((step, offset) => {
    pressed = next(pressed, step, since + 1 + offset);
    left = next(left, without[offset]!, since + 1 + offset);
    return stateChecksum(pressed) !== stateChecksum(left);
  });
}

const stateAt = <State, Input extends InputValue>(game: RealtimeGame<State, Input>, driver: RealtimePageLog, step: number): State =>
  playRealtime(game as RealtimeGame<State, InputValue>, driver.inputLog(step));

// A page sends no input once the match has ended, so nothing pressed after that can answer.
export const matchEnded = <State, Input extends InputValue>(game: RealtimeGame<State, Input>, driver: RealtimePageLog, end: number): boolean =>
  game.outcome(stateAt(game, driver, end)) !== null;
