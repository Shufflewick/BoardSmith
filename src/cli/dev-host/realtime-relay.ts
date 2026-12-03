import {
  firstDifference,
  stateChecksum,
  type InputLog,
  type InputValue,
  type StepRecord,
} from '../../realtime/index.js';
import {
  INPUT_DELAY_STEPS,
  parsePageMessage,
  REALTIME_PROTOCOL_VERSION,
  snapshotStateProblem,
  STEPS_PER_SECOND,
  type ControlCommand,
  type HeldState,
  type MatchIdentity,
  type PageMessage,
  type RelayMessage,
  type RelayStatus,
  type SnapshotBase,
} from '../../realtime/protocol.js';

type Hello = Extract<PageMessage<InputValue>, { type: 'hello' }>;

interface RelayPage {
  // Join order: the host, who breaks ties, is the page that joined first.
  readonly page: number;
  readonly send: (message: RelayMessage<InputValue>) => void;
  hello: Hello | null;
  seat: number | null;
  // True once the page has a snapshot of the match the relay plays.
  playing: boolean;
  // Snapshots sent on this connection, which the page counts in its checksums.
  snapshots: number;
  // This page's checksum after each step it has run since its snapshot, by step.
  readonly checksums: Map<number, number>;
  // The step its next checksum is for.
  next: number;
}

export interface RelayConnection {
  receive(data: string): void;
  leave(): void;
}

/**
 * An input log through the first step pages disagree after, so `playRealtime(game, report)` replays it offline.
 * Its `base` is set when the relay was recovering the match from a state the pages held, rather than from setup.
 */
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
  readonly asked: Set<RelayPage>;
  readonly captures: Map<RelayPage, Capture>;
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

const replayed = (page: DesyncPage): page is Compared => 'state' in page && stateChecksum(page.state) === page.checksum;

/**
 * The checksum most pages hold, the tie going to the page that joined first as the platform's host breaks ties,
 * and the first such page whose state played again to that checksum, or null when none did.
 */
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

/**
 * Stands in for the platform's relay, following the same message format, so like it this never reads an input or a
 * state, only carries, compares and checks them. It plays `match` unless the first pages to say hello come back
 * holding another match, as they do after the dev host restarts: then it recovers that match from them.
 */
export function createRealtimeRelay(options: { match: MatchIdentity; reveal(): number; desynced(report: DesyncReport): void }) {
  const pages = new Set<RelayPage>();
  let phase: Phase = { kind: 'open' };
  let match = options.match;
  // The state the steps in `played` follow: null for the match's setup.
  let base: (HeldState & { readonly state: unknown }) | null = null;
  const played: StepRecord<InputValue>[] = [];
  // Inputs by step, then by seat, for steps not played yet.
  const waiting = new Map<number, Map<number, InputValue>>();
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
    const taken = new Set(inMatch().map((page) => page.seat));
    if (wanted !== null && wanted <= match.seats && !taken.has(wanted)) return wanted;
    for (let seat = 1; seat <= match.seats; seat += 1) if (!taken.has(seat)) return seat;
    return null;
  };

  // The checksum pages agree the state after `step` has, as far as the relay knows: undefined when no page has sent one.
  const knownChecksum = (step: number): number | undefined =>
    step === base?.step ? base.checksum : inMatch().find((page) => page.checksums.has(step))?.checksums.get(step);

  const keeps = (held: HeldState | null): held is HeldState =>
    held !== null && held.step >= baseStep() && held.step < nextStep() && (knownChecksum(held.step) ?? held.checksum) === held.checksum;

  const snapshot = (page: RelayPage, from: SnapshotBase, step: number) => {
    page.playing = true;
    page.snapshots += 1;
    page.next = step + 1;
    // The page holds no state from before its new base, so the relay can ask it about none.
    for (const kept of [...page.checksums.keys()]) if (kept !== step) page.checksums.delete(kept);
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
    else if (base === null) snapshot(page, { from: 'setup' }, -1);
    else snapshot(page, { from: 'state', step: base.step, checksum: base.checksum, state: base.state }, base.step);
  };

  const admit = (page: RelayPage) => {
    const { match: holds, held } = page.hello!;
    if (holds !== null && holds.id !== match.id && held !== null) {
      page.send({ type: 'refused', reason: `This page holds match ${holds.id}, but the relay now plays match ${match.id}. Reload the page to join it.` });
      return;
    }
    const wanted = claimedSeat(page.hello!);
    takeOver(wanted);
    page.seat = seatFor(wanted);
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
    phase.asked.send({ type: 'capture', step: phase.asked.hello!.held!.step });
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
    startPlaying();
  };

  const report = (current: Desync): DesyncPage[] => {
    const { step, asked, captures } = current;
    const pagesAsked = [...asked].map((page) => ({ page: page.page, seat: page.seat, checksum: page.checksums.get(step)!, ...captures.get(page)! }));
    options.desynced({
      seed: match.seed,
      seats: match.seats,
      ...(base === null ? {} : { base: { step: base.step, state: base.state } }),
      steps: played.slice(0, step - baseStep()),
      step,
      pages: pagesAsked,
    });
    return pagesAsked;
  };

  // Every page asked that is not among the agreeing pages takes the agreed state, then plays on from it.
  const repair = (current: Desync, reported: readonly DesyncPage[]) => {
    const { checksum, agreeing } = majorityOf(reported);
    const agreed = agreeing.at(0);
    if (agreed === undefined) {
      comparing = false;
      return;
    }
    for (const page of current.asked) {
      const sent = reported.find((entry) => entry.page === page.page)!;
      if (!pages.has(page) || (sent.checksum === checksum && replayed(sent))) continue;
      page.checksums.set(current.step, checksum);
      snapshot(page, { from: 'state', step: current.step, checksum, state: agreed.state }, current.step);
    }
  };

  const settleOnceAnswered = () => {
    const current = desync;
    if (current === null || [...current.asked].some((page) => !current.captures.has(page))) return;
    const reported = report(current);
    changingStatus(() => {
      desync = null;
      repair(current, reported);
    });
    // Checksums that came in while the relay waited for the states were stored but not compared.
    for (const page of inMatch()) compare(page, current.step + 1);
  };

  const compare = (sender: RelayPage, from: number) => {
    for (let step = from; step < sender.next && desync === null && comparing; step += 1) {
      const checksum = sender.checksums.get(step);
      if (checksum === undefined || !inMatch().some((other) => other.checksums.has(step) && other.checksums.get(step) !== checksum)) continue;
      const asked = new Set(inMatch().filter((page) => page.checksums.has(step)));
      changingStatus(() => {
        desync = { step, asked, captures: new Map() };
      });
      for (const page of asked) page.send({ type: 'capture', step });
    }
  };

  const takeInput = (page: RelayPage, step: number, input: InputValue) => {
    if (page.seat === null) throw new Error('This page watches without a seat, so the relay takes no input from it.');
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
    if (from !== page.next) {
      throw new Error(`This page sent checksums from step ${from}, but its next checksum is for step ${page.next}.`);
    }
    const last = from + checksums.length - 1;
    if (last >= nextStep()) {
      throw new Error(`This page sent a checksum for step ${last}, but the relay has played only up to step ${nextStep() - 1}.`);
    }
    checksums.forEach((checksum, offset) => page.checksums.set(from + offset, checksum));
    page.next = last + 1;
    compare(page, from);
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
      const returning = message.match !== null && message.match.id !== match.id && message.held !== null;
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
    /** How long to wait between steps, or null while the relay should play none: no page is in the match, or it is paused. */
    get stepMs(): number | null {
      return stepMs();
    },
    join(send: RelayPage['send']): RelayConnection {
      joined += 1;
      const page: RelayPage = { page: joined, send, hello: null, seat: null, playing: false, snapshots: 0, checksums: new Map(), next: 0 };
      pages.add(page);
      return { receive: (data) => receive(page, data), leave: () => leave(page) };
    },
    tick(): void {
      if (stepMs() === null) throw new Error('The relay plays no step while no page is in the match or the match is paused.');
      const index = nextStep();
      const step: StepRecord<InputValue> = { inputs: Object.fromEntries(waiting.get(index) ?? []), reveal: options.reveal() };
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
