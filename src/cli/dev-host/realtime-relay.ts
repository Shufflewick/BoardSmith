import { firstDifference, type InputLog } from '../../realtime/index.js';
import {
  INPUT_DELAY_STEPS,
  parsePageMessage,
  REALTIME_PROTOCOL_VERSION,
  snapshotStateProblem,
  stateChecksum,
  STEPS_PER_SECOND,
  type ControlCommand,
  type HeldState,
  type InputValue,
  type MatchIdentity,
  type PageMessage,
  type RelayMessage,
  type RelayStatus,
  type SnapshotBase,
  type StepRecord,
} from '../../realtime/protocol.js';

type Hello = Extract<PageMessage<InputValue>, { type: 'hello' }>;

interface RelayPage {
  // Join order: the host, who breaks ties, is the page that joined first.
  readonly page: number;
  readonly send: (message: RelayMessage<InputValue>) => void;
  readonly reservedSeat?: number | null;
  hello: Hello | null;
  seat: number | null;
  // True once the page has a snapshot of the match the relay plays.
  playing: boolean;
  // Snapshots sent on this connection, which the page counts in its checksums.
  snapshots: number;
  // The first step this page has sent a checksum for since its snapshot.
  first: number;
  // Its checksums for the steps before this one matched the agreed ones.
  checked: number;
  // Its checksums from step `checked` on, which arrived while a desync was pending and wait to be compared.
  unchecked: number[];
}

export interface RelayConnection {
  receive(data: string): void;
  leave(): void;
}

// Shaped as an input log so `playRealtime(game, report)` replays it offline.
export interface DesyncReport extends InputLog<InputValue> {
  readonly step: number;
  readonly pages: readonly DesyncPage[];
}

type Capture = { readonly state: unknown } | { readonly missing: string };

type DesyncPage = { readonly page: number; readonly seat: number | null; readonly checksum: number } & Capture;

type Compared = DesyncPage & { readonly state: unknown };

type Phase =
  // No page has said hello yet, so pages coming back to a restarted relay may still bring their match.
  | { readonly kind: 'open' }
  // Pages came back holding a match this relay never played: it asks the winning page for its state.
  | { readonly kind: 'recovering'; readonly match: MatchIdentity; readonly refused: Set<RelayPage>; asked: RelayPage | null }
  | { readonly kind: 'playing' };

interface Desync {
  readonly step: number;
  // Each page asked for its state, with its checksum for the step.
  readonly asked: Map<RelayPage, number>;
  readonly captures: Map<RelayPage, Capture>;
}

const nextChecksum = (page: RelayPage) => page.checked + page.unchecked.length;

// A state that cannot be checked is what a desync can look like, so it goes in the report rather than being refused.
function captureOf(state: unknown): Capture {
  try {
    stateChecksum(state);
    return { state };
  } catch (error) {
    return { missing: `its state after playing the steps again cannot be compared: ${(error instanceof Error ? error.message : String(error)).replace(/\.$/, '')}` };
  }
}

const replayed = (page: DesyncPage): page is Compared => 'state' in page && stateChecksum(page.state) === page.checksum;

// Ties go to the page that joined first, standing in for the platform's host, who breaks ties there.
function majorityOf(pages: readonly DesyncPage[]): { readonly checksum: number; readonly agreeing: readonly Compared[] } {
  const counts = new Map<number, number>();
  for (const { checksum } of pages) counts.set(checksum, (counts.get(checksum) ?? 0) + 1);
  const byJoin = [...pages].sort((a, b) => a.page - b.page);
  const checksum = byJoin.reduce((best, page) => (counts.get(page.checksum)! > counts.get(best)! ? page.checksum : best), byJoin[0].checksum);
  return { checksum, agreeing: byJoin.filter((page): page is Compared => page.checksum === checksum && replayed(page)) };
}

// The held state most returning pages share, the tie going to the page that joined first, and that page.
function recoveryVote(voters: readonly RelayPage[]): RelayPage {
  const key = (page: RelayPage) => `${page.hello!.held!.step}:${page.hello!.held!.checksum}`;
  const counts = new Map<string, number>();
  for (const page of voters) counts.set(key(page), (counts.get(key(page)) ?? 0) + 1);
  return voters.reduce((best, page) => (counts.get(key(page))! > counts.get(key(best))! ? page : best));
}

// Like the platform's relay it stands in for, it never reads an input or a state, and only the host, through `setBots`, gives a seat to a bot.
// `recovers` is false for a relay New game starts, so a page still holding the match it replaced is refused rather than recovered.
export function createRealtimeRelay(options: { match: MatchIdentity; supportsBots: boolean; recovers: boolean; reveal(): number; desynced(report: DesyncReport): void }) {
  const pages = new Set<RelayPage>();
  let phase: Phase = { kind: 'open' };
  let match = options.match;
  // The state the steps in `played` follow: null for the match's setup.
  let base: (HeldState & { readonly state: unknown }) | null = null;
  const played: StepRecord<InputValue>[] = [];
  // Inputs by step, then by seat, for steps not played yet.
  const waiting = new Map<number, Map<number, InputValue>>();
  // The seats bots play from the next step on, in seat order.
  let bots: readonly number[] = [];
  // Seats kept for the pages that held them in the match New game replaced, until each comes back for its own.
  const keptSeats = new Set<number>();
  // The checksum pages agree the state after each step has: one a step, kept so a late or lagging page can be compared on any step.
  const agreed = new Map<number, number>();
  let joined = 0;
  let desync: Desync | null = null;
  // Off after a desync no page's state could repair, since the pages' states then stay apart.
  let comparing = true;
  let playerPaused = false;
  let stepsPerSecond = STEPS_PER_SECOND;

  const baseStep = () => base?.step ?? -1;
  const nextStep = () => baseStep() + 1 + played.length;
  const stepsAfter = (step: number) => played.slice(step - baseStep());
  const inMatch = () => [...pages].filter((page) => page.playing);
  const status = (): RelayStatus => ({ paused: playerPaused || desync !== null, stepsPerSecond });
  const broadcast = (message: RelayMessage<InputValue>) => inMatch().forEach((page) => page.send(message));
  const changingStatus = (change: () => void) => {
    const before = JSON.stringify(status());
    change();
    if (JSON.stringify(status()) !== before) broadcast({ type: 'status', status: status() });
  };

  const seatFor = (wanted: number | null): number | null => {
    const taken = new Set<number | null>([...inMatch().map((page) => page.seat), ...bots, ...[...keptSeats].filter((seat) => seat !== wanted)]);
    if (wanted !== null && wanted <= match.seats && !taken.has(wanted)) return wanted;
    for (let seat = 1; seat <= match.seats; seat += 1) if (!taken.has(seat)) return seat;
    return null;
  };

  // The checksum pages agree the state after `step` has, as far as the relay knows: undefined when no page has sent one.
  const knownChecksum = (step: number): number | undefined => (step === base?.step ? base.checksum : agreed.get(step));

  // A page's checksum for `step`, or undefined when it sent none since its snapshot.
  const checksumOf = (page: RelayPage, step: number): number | undefined => {
    if (step < page.first || step >= nextChecksum(page)) return undefined;
    return step < page.checked ? agreed.get(step) : page.unchecked[step - page.checked];
  };

  // True when one of these pages matched the agreed checksum for `step`, so a page that differs from it is a desync.
  const vouched = (step: number, by: readonly RelayPage[]) => by.some((page) => page.first <= step && step < page.checked);

  const relayBase = (): SnapshotBase =>
    base === null ? { from: 'setup' } : { from: 'state', step: base.step, checksum: base.checksum, state: base.state };

  const keeps = (held: HeldState | null): held is HeldState =>
    held !== null && held.step >= baseStep() && held.step < nextStep() && (knownChecksum(held.step) ?? held.checksum) === held.checksum;

  const snapshot = (page: RelayPage, from: SnapshotBase, step: number) => {
    page.playing = true;
    page.snapshots += 1;
    // The page's checksums from before its new base came from a state it no longer plays on.
    page.first = step + 1;
    page.checked = step + 1;
    page.unchecked = [];
    page.send({ type: 'snapshot', version: REALTIME_PROTOCOL_VERSION, match, seat: page.seat, base: from, steps: stepsAfter(step), status: status() });
  };

  // The seat a page's hello names in the match this relay plays, or null.
  const claimedSeat = ({ match: holds, seat }: Hello): number | null => (holds?.id === match.id ? seat : null);

  // A page that comes back naming its seat takes it from the page holding it, which may be its own old connection not yet seen to close.
  const takeOver = (seat: number | null) => {
    const holder = inMatch().find((other) => seat !== null && other.seat === seat);
    if (holder === undefined) return;
    holder.seat = null;
    leave(holder);
    holder.send({ type: 'refused', reason: `This page's seat ${seat} was taken over by a page that came back holding it. Reload the page to join again.` });
  };

  const welcome = (page: RelayPage) => {
    const { match: holds, held } = page.hello!;
    if (holds?.id === match.id && keeps(held)) snapshot(page, { from: 'held', ...held }, held.step);
    else snapshot(page, relayBase(), baseStep());
  };

  const admit = (page: RelayPage) => {
    const { match: holds, held } = page.hello!;
    if (holds !== null && holds.id !== match.id && held !== null) {
      page.send({ type: 'refused', reason: `This page holds match ${holds.id}, but the relay now plays match ${match.id}. Reload the page to join it.` });
      return;
    }
    const named = page.reservedSeat === undefined ? claimedSeat(page.hello!) : page.reservedSeat;
    // A seat a bot plays is the host's to give back, so no page can claim it.
    const wanted = named !== null && bots.includes(named) ? null : named;
    takeOver(wanted);
    page.seat = page.reservedSeat === null ? null : seatFor(wanted);
    if (page.seat !== null) keptSeats.delete(page.seat);
    welcome(page);
  };

  const startPlaying = () => {
    phase = { kind: 'playing' };
    const greeted = [...pages].filter((page) => page.hello !== null);
    const holdsSeat = (page: RelayPage) => claimedSeat(page.hello!) !== null;
    for (const page of [...greeted.filter(holdsSeat), ...greeted.filter((fresh) => !holdsSeat(fresh))]) admit(page);
  };

  const considerRecovery = () => {
    if (phase.kind !== 'recovering' || phase.asked !== null || [...pages].some((page) => page.hello === null)) return;
    const { match: returning, refused } = phase;
    const voters = [...pages].filter((page) => page.hello!.match?.id === returning.id && page.hello!.held !== null && !refused.has(page));
    if (voters.length === 0) {
      startPlaying();
      return;
    }
    phase.asked = recoveryVote(voters);
    const held = phase.asked.hello!.held!;
    phase.asked.send({ type: 'capture', step: held.step, base: { from: 'held', ...held }, steps: [] });
  };

  const recoverFrom = (page: RelayPage, state: unknown) => {
    if (phase.kind !== 'recovering' || phase.asked !== page) throw new Error('The relay did not ask this page for the state it holds.');
    const held = page.hello!.held!;
    const problem = snapshotStateProblem(held, state);
    phase.asked = null;
    if (problem !== null) {
      phase.refused.add(page);
      considerRecovery();
      throw new Error(`Page ${page.page} came back holding a state the relay cannot recover the match from: ${problem}.`);
    }
    match = phase.match;
    base = { ...held, state };
    // The host gave its bot seats for its own match, so seats past the recovered one's last cannot apply.
    const dropped = bots.filter((seat) => seat > match.seats);
    bots = bots.filter((seat) => seat <= match.seats);
    startPlaying();
    if (dropped.length > 0) {
      throw new Error(
        `The relay recovered match ${match.id}, which has ${match.seats} seats, so bot seat${dropped.length === 1 ? '' : 's'} ${dropped.join(', ')} ` +
          `${dropped.length === 1 ? 'does' : 'do'} not fit it and ${dropped.length === 1 ? 'is' : 'are'} left to the players.`,
      );
    }
  };

  const report = (current: Desync): DesyncPage[] => {
    const { step, asked, captures } = current;
    const pagesAsked = [...asked].map(([page, checksum]) => ({ page: page.page, seat: page.seat, checksum, ...captures.get(page)! }));
    options.desynced({
      seed: match.seed,
      seats: match.seats,
      ...(match.scenario === undefined ? {} : { scenario: match.scenario }),
      ...(base === null ? {} : { base: { step: base.step, state: base.state } }),
      steps: played.slice(0, step - baseStep()),
      step,
      pages: pagesAsked,
    });
    return pagesAsked;
  };

  const stopComparing = () => {
    comparing = false;
    agreed.clear();
    for (const page of pages) {
      page.checked = nextChecksum(page);
      page.unchecked = [];
    }
  };

  // Every page asked that is not among the agreeing pages takes the agreed state, then plays on from it.
  const repair = (current: Desync, reported: readonly DesyncPage[]) => {
    const { checksum, agreeing } = majorityOf(reported);
    const winner = agreeing.at(0);
    if (winner === undefined) {
      stopComparing();
      return;
    }
    const { step } = current;
    const repaired = new Set<RelayPage>();
    for (const page of current.asked.keys()) {
      const sent = reported.find((entry) => entry.page === page.page)!;
      if (!pages.has(page) || (sent.checksum === checksum && replayed(sent))) continue;
      repaired.add(page);
      snapshot(page, { from: 'state', step, checksum, state: winner.state }, step);
    }
    agreed.set(step, checksum);
    // A later checksum only repaired pages matched came from the states they no longer play on.
    const kept = inMatch().filter((page) => !repaired.has(page));
    for (const later of [...agreed.keys()]) if (later > step && !vouched(later, kept)) agreed.delete(later);
  };

  const settleOnceAnswered = () => {
    const current = desync;
    if (current === null || [...current.asked.keys()].some((page) => !current.captures.has(page))) return;
    const reported = report(current);
    changingStatus(() => {
      desync = null;
      repair(current, reported);
    });
    // Checksums that came in while the relay waited for the states were kept but not compared.
    for (const page of inMatch()) compare(page);
  };

  // Each page that sent a checksum for the step plays it again from the relay's base, through steps the relay carries.
  const disagree = (step: number) => {
    const asked = new Map<RelayPage, number>();
    for (const page of inMatch()) {
      const checksum = checksumOf(page, step);
      if (checksum !== undefined) asked.set(page, checksum);
    }
    changingStatus(() => {
      desync = { step, asked, captures: new Map() };
    });
    const capture: RelayMessage<InputValue> = { type: 'capture', step, base: relayBase(), steps: played.slice(0, step - baseStep()) };
    for (const page of asked.keys()) page.send(capture);
  };

  const compare = (page: RelayPage) => {
    if (desync !== null || !comparing) return;
    let count = 0;
    let split: number | null = null;
    for (; count < page.unchecked.length; count += 1) {
      const step = page.checked + count;
      const known = agreed.get(step);
      // A checksum only pages that have left matched is replaced, since no page in the match can be asked about it.
      if (known !== undefined && known !== page.unchecked[count] && vouched(step, inMatch())) {
        split = step;
        break;
      }
      agreed.set(step, page.unchecked[count]);
    }
    page.unchecked.splice(0, count);
    page.checked += count;
    if (split !== null) disagree(split);
  };

  const takeInput = (page: RelayPage, step: number, input: InputValue) => {
    if (page.seat === null) throw new Error('This page watches without a seat, so the relay takes no input from it.');
    // A page may have sent this before it heard that a bot took its seat.
    if (bots.includes(page.seat)) return;
    const next = nextStep();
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

  const takeChecksums = (page: RelayPage, { snapshot: after, from, checksums }: Extract<PageMessage<InputValue>, { type: 'checksums' }>) => {
    // Sent before the page installed the relay's latest snapshot, so from a state the relay has since replaced.
    if (after < page.snapshots) return;
    if (after > page.snapshots) {
      throw new Error(`This page sent checksums after snapshot ${after}, but the relay has sent it ${page.snapshots} on this connection.`);
    }
    if (from !== nextChecksum(page)) {
      throw new Error(`This page sent checksums from step ${from}, but its next checksum is for step ${nextChecksum(page)}.`);
    }
    const last = from + checksums.length - 1;
    if (last >= nextStep()) {
      throw new Error(`This page sent a checksum for step ${last}, but the relay has played only up to step ${nextStep() - 1}.`);
    }
    if (!comparing) {
      page.checked = last + 1;
      return;
    }
    page.unchecked = page.unchecked.concat(checksums);
    compare(page);
  };

  const takeState = (page: RelayPage, step: number, state: unknown) => {
    if (phase.kind === 'recovering') return recoverFrom(page, state);
    if (desync === null || desync.step !== step || !desync.asked.has(page) || desync.captures.has(page)) {
      throw new Error(`The relay did not ask this page for its state after step ${step}.`);
    }
    desync.captures.set(page, captureOf(state));
    settleOnceAnswered();
  };

  const control = (page: RelayPage, command: ControlCommand) => {
    if (page.seat === null) throw new Error('This page watches without a seat, so it cannot pause the match or change its speed.');
    changingStatus(() => {
      if (command.command === 'speed') stepsPerSecond = command.stepsPerSecond;
      else playerPaused = command.command === 'pause';
    });
  };

  const hello = (page: RelayPage, message: Hello) => {
    page.hello = message;
    if (phase.kind === 'open') {
      const returning = options.recovers && page.reservedSeat === undefined && message.match !== null && message.match.id !== match.id && message.held !== null;
      phase = returning ? { kind: 'recovering', match: message.match!, refused: new Set(), asked: null } : { kind: 'playing' };
    }
    if (phase.kind === 'recovering') considerRecovery();
    else admit(page);
  };

  // A page whose hello cannot be read is told why, since it would otherwise wait for a snapshot that never comes.
  const firstMessage = (page: RelayPage, data: string) => {
    let message: PageMessage<InputValue>;
    try {
      message = parsePageMessage(data);
      if (message.type !== 'hello') throw new Error(`A page's first message to the relay is its hello, got ${data}.`);
    } catch (error) {
      page.send({ type: 'refused', reason: error instanceof Error ? error.message : String(error) });
      throw error;
    }
    hello(page, message);
  };

  const receive = (page: RelayPage, data: string) => {
    if (!pages.has(page)) throw new Error('This page\'s seat was taken over by another page, so the relay takes nothing more from it.');
    if (page.hello === null) return firstMessage(page, data);
    const message = parsePageMessage(data);
    if (message.type === 'hello') throw new Error('This page already said hello on this connection.');
    if (message.type === 'state') return takeState(page, message.step, message.state);
    if (!page.playing) throw new Error(`This page sent a ${message.type} message before the relay sent it a snapshot of the match.`);
    if (message.type === 'input') return takeInput(page, message.step, message.input);
    if (message.type === 'checksums') return takeChecksums(page, message);
    return control(page, message);
  };

  const leave = (page: RelayPage) => {
    pages.delete(page);
    const { seat } = page;
    if (page.playing && seat !== null) for (const inputs of waiting.values()) inputs.delete(seat);
    if (phase.kind === 'recovering') {
      if (phase.asked === page) phase.asked = null;
      considerRecovery();
    }
    if (desync !== null && desync.asked.has(page) && !desync.captures.has(page)) {
      desync.captures.set(page, { missing: 'it left before sending its state' });
      settleOnceAnswered();
    }
  };

  const stepMs = () => (phase.kind === 'playing' && inMatch().length > 0 && !status().paused ? 1000 / stepsPerSecond : null);

  return {
    get stepMs(): number | null {
      return stepMs();
    },
    get checksumsHeld(): number {
      return agreed.size + [...pages].reduce((count, page) => count + page.unchecked.length, 0);
    },
    join(send: RelayPage['send'], reservedSeat?: number | null): RelayConnection {
      joined += 1;
      const page: RelayPage = { page: joined, send, reservedSeat, hello: null, seat: null, playing: false, snapshots: 0, first: 0, checked: 0, unchecked: [] };
      pages.add(page);
      return { receive: (data) => receive(page, data), leave: () => leave(page) };
    },
    // Takes effect at the next step, and drops the inputs a seat's page had waiting once a bot plays it.
    setBots(seats: readonly number[]): void {
      if (!options.supportsBots && seats.length > 0) throw new Error('This game defines no botInput, so no seat can be given to a bot.');
      const sorted = [...seats].sort((a, b) => a - b);
      if (!sorted.every((seat, at) => Number.isInteger(seat) && seat >= 1 && seat <= match.seats && seat !== sorted[at - 1])) {
        throw new Error(`Bot seats must be seats from 1 to ${match.seats}, each once, got ${JSON.stringify(seats)}.`);
      }
      bots = sorted;
      for (const inputs of waiting.values()) for (const seat of bots) inputs.delete(seat);
    },
    // The seats the next pages naming them take, which no other page is given meanwhile.
    holdSeats(seats: readonly number[]): void {
      for (const seat of seats) keptSeats.add(seat);
    },
    // Tells every page why the match is over and takes nothing more from them.
    end(reason: string): void {
      for (const page of [...pages]) {
        pages.delete(page);
        page.send({ type: 'refused', reason });
      }
    },
    tick(): void {
      if (stepMs() === null) throw new Error('The relay plays no step while no page is in the match or the match is paused.');
      const index = nextStep();
      const step: StepRecord<InputValue> = {
        inputs: Object.fromEntries(waiting.get(index) ?? []),
        ...(bots.length === 0 ? {} : { bots }),
        reveal: options.reveal(),
      };
      waiting.delete(index);
      played.push(step);
      broadcast({ type: 'step', index, step });
    },
  };
}

const nameOf = ({ page, seat }: DesyncPage) => `page ${page} (${seat === null ? 'watching' : `seat ${seat}`})`;
const capitalized = (text: string) => text[0].toUpperCase() + text.slice(1);
const shown = (value: unknown) => {
  const text = value === undefined ? 'nothing' : JSON.stringify(value);
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
};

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

export function describeDesync(report: DesyncReport): string {
  const { checksum, agreeing } = majorityOf(report.pages);
  const names = agreeing.map(nameOf);
  const repaired = agreeing.length === 0
    ? ['  No page played the steps again to the state it held, so the relay could not put the pages back in step and compares them no more.']
    : [`  The relay put every other page back in step with ${nameOf(agreeing[0])}'s state.`];
  return [
    `Pages disagree after step ${report.step}.`,
    ...(names.length > 1 ? [`  ${capitalized(`${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)} agree.`] : []),
    ...[...report.pages].sort((a, b) => a.page - b.page).flatMap((page) => pageLine(page, checksum, agreeing.at(0)) ?? []),
    ...repaired,
  ].join('\n');
}
