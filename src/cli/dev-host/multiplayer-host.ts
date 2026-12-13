import { createDevSession, type DevSession } from './bridge.js';
import {
  DEFAULT_TIME_PER_TURN,
  StatePushGate,
  timedStepDeadline,
  type TimePerTurn,
  type ExecutableOp,
  type ExecuteOpAdapter,
  type OpFailure,
  type OpOfType,
  type OpResult,
  type OpResultFor,
  type StateEnvelope,
  type GamePreset,
  type RulesReload,
  type TurnBoundary,
  type SeatPush,
} from '../../session/index.js';
import type { ViewPatch } from '../../session/view-patch.js';
import { createNodeWorldClock, type WorldHostClock } from './node-world-clock.js';
import { runsAtOnce, type HostWorkGate } from '../../session/host-work-gate.js';
import { isReadOnlyOp } from '../../session/stateless-ops.js';
import { heldClock, type RulesReloadNotice } from './rules-reload-queue.js';
import { seatDisplayName } from '../../engine/element/seat-defaults.js';
import type { GameStateSnapshot } from '../../engine/utils/index.js';
import type { TutorialChoice } from '../../engine/tutorial/types.js';
import { selectDesignerGameOptions, type GameOptionSelection } from '../../session/game-option-selection.js';
import { dealSeatColors } from '../../session/colors.js';
import type { GameOptionDefinition, PlayerOptionDefinition } from '../../session/types.js';
import { defaultSeatOptions, presetSeatSetup, seatOptionsRefusal, seatStartOptions, type SeatSetup } from '../lib/player-options.js';
import {
  PERSIST_KEY,
  PersistenceStore,
  type PersistPlayer,
} from '../../persistence/index.js';
import { mintSeed } from '../../utils/random.js';
import { ErrorCode } from '../../types/protocol.js';
import { checkInLobby, lobbyCheckIn, type LobbyFrame, type LobbyPhase, type LobbySeatRange, type SeatsLobby } from './lobby.js';
import { sameLobbyBrowser } from './dev-client-id.js';

interface SeatInfo {
  seat: number;
  clientId: string | null;
  name: string;
  color?: string;
  connected: boolean;
  playerOptions: Record<string, unknown>;
}

// A reload closes the old socket before the new page says hello, so a seat stays its player's this long before a bot covers it (#412).
const RECONNECT_GRACE_MS = 10_000;

export type ReconnectTimer = (delayMs: number, fire: () => void) => () => void;

const nodeReconnectTimer: ReconnectTimer = (delayMs, fire) => {
  const timer = setTimeout(fire, delayMs);
  return () => clearTimeout(timer);
};

/** Every `game_state` frame's fields but its view. */
type GameStateFields = {
  type: 'game_state';
  isComplete: boolean;
  winners: number[];
  /**
   * True when the game is complete and ended in a draw. Read this rather than
   * inferring a draw from an empty `winners` list.
   */
  isDraw: boolean;
  /**
   * Host clock, epoch ms, when the open step closes, or null when it
   * declared no time window. The page counts down with `serverNow` and its
   * own `receivedAt`.
   */
  deadlineAt: number | null;
  /**
   * Host clock, epoch ms, when the watch time the open step started with ends,
   * or null when it reported no watch time.
   */
  watchEndsAt: number | null;
  /**
   * Host clock, epoch ms, when an offer the step clock greyed goes out of
   * date before the step closes, or null when none does. The dev bar shows
   * "Skip wait" while it is set.
   */
  reofferAt: number | null;
  /** Host clock, epoch ms, when this frame was sent. */
  serverNow: number;
  /**
   * The seed this game was dealt from, which a `restart` naming it deals again.
   * Null for a game restored from a recorded state that names none
   * (`boardsmith dev --seed <file>`).
   */
  seed: string | null;
  requestId?: string | null;
};

/** Messages the host sends to a client. */
export type HostOutbound =
  | LobbyFrame
  | { type: 'joined'; seat: number }
  | { type: 'error'; message: string; requestId?: string | null }
  | { type: 'init'; seat: number }
  | (GameStateFields & { view: unknown })
  | (GameStateFields & { patch: ViewPatch })
  | { type: 'server_response'; requestId: string; result: Record<string, unknown> }
  | { type: 'follow'; enabled: boolean; seat: number }
  | { type: 'debugToggle' }
  | { type: 'uiSwitch'; name: string }
  | ({ type: 'rules_reload' } & RulesReloadNotice)
  | { type: 'welcome'; runId: string }
  | { type: 'stale_run' };

export type GameStateFrame = GameStateFields & { view: unknown };

export type ClientInbound =
  | { type: 'hello' }
  | { type: 'start' }
  | { type: 'join'; seat: number; name?: string; color?: string }
  | { type: 'leave' }
  | { type: 'restart'; seed?: string; playerCount?: number; gameOptions?: Record<string, unknown> }
  | { type: 'server_request'; requestId: string; op: string; payload: Record<string, unknown>; loadId?: string }
  | { type: 'follow'; enabled: boolean }
  | { type: 'getState'; requestId?: string }
  | { type: 'getLobby'; requestId?: string }
  | { type: 'debugToggle' }
  | { type: 'uiSwitch'; name: string }
  | { type: 'fireDeadline' }
  | { type: 'skipWait' }
  // scenario null returns to the game's normal start; left out, the picked one stays.
  | { type: 'configure'; gameOptions?: Record<string, unknown>; preset?: string; scenario?: string | null }
  | { type: 'setPlayerOptions'; playerOptions: unknown };

export interface MultiplayerHostOptions {
  playerCount: number;
  minPlayers: number;
  // Required: without the ceiling a 6-player preset on a 2-4 game would be accepted and blow up in the engine.
  maxPlayers: number;
  botLevel?: string;
  designatedBotSeats?: number[];
  startLobby?: LobbySeatRange;
  colorPalette?: Array<{ value: string; label: string }>;
  playerOptions?: Record<string, PlayerOptionDefinition>;
  baseGameOptions?: GameOptionSelection;
  declaredGameOptions?: Record<string, GameOptionDefinition>;
  presets?: readonly GamePreset[];
  scenarios?: readonly string[];
  seatSetup?: SeatSetup[];
  teachingDisabled?: boolean;
  // The tutorial every game plays, and the learner seat it plays at.
  tutorial?: { choice: TutorialChoice; learnerSeat: number };
  debug?: boolean;
  seedSnapshot?: GameStateSnapshot;
  executeOp: <T extends ExecutableOp['type']>(
    gameOptions: { playerCount: number; [key: string]: unknown },
    snapshot: unknown,
    pendingState: Record<string, unknown> | null,
    op: OpOfType<T>,
    hostOptions?: { teachingDisabled?: boolean; seedSnapshot?: GameStateSnapshot; scenario?: string; debug?: boolean; fullHistory?: boolean; now?: number },
  ) => Promise<OpResultFor<T>>;
  send: (clientId: string, message: HostOutbound) => void;
  makeSeed?: () => string;
  persistence?: DevPersistenceOptions;
  idleAction?: { name: string; args?: Record<string, unknown> };
  defaultTimePerTurn?: TimePerTurn;
  maxWatchSeconds?: number;
  clock?: WorldHostClock;
  hostWork?: HostWorkGate;
  reconnectTimer?: ReconnectTimer;
}

export interface TableRules {
  readonly executeOp: MultiplayerHostOptions['executeOp'];
  readonly carry: (
    gameOptions: { playerCount: number },
    snapshot: unknown,
    hostOptions: { teachingDisabled?: boolean; now: number; tutorial?: boolean; scenario?: boolean },
  ) => Promise<RulesReload>;
  readonly scenarios: readonly string[];
}

interface StepWindow {
  session: DevSession;
  boundary: TurnBoundary;
  deadlineAt: number | null;
  watchEndsAt: number | null;
}

function skipTo({ deadlineAt, boundary: { reofferAt } }: StepWindow): number | null {
  return deadlineAt !== null && reofferAt !== undefined && reofferAt < deadlineAt ? reofferAt : null;
}

interface DevPersistenceOptions {
  store: PersistenceStore;
  runKey: string;
  // A marker, not a plausible version, so a game migrating on gameVersion can tell a dev row from a published one.
  gameVersion: string;
  now?: () => number;
  onChange?: () => Promise<void>;
}

// The seat number stands in for an account id: stable across restarts, so the store is cross-session, and distinct per seat.
function devPlayerToken(seat: number): string {
  return `dev-player-${seat}`;
}

function refusedOp(error: string): OpFailure {
  return { success: false, error, category: 'executor' };
}

function endedGame(result: OpResult): StateEnvelope | null {
  if (!result.success || !('status' in result)) return null;
  return result.status.isComplete ? result : null;
}

function refusedCommit(reason: string): OpFailure {
  return refusedOp(
    `This game cannot finish because the record it tried to store was refused: ${reason}.`,
  );
}

const NO_GAME = 'No game is running. Reload this page to start one.';
const STARTING = 'A game is starting. Try again once it has started.';
const CHECKING_IN = 'The game has not started yet. Wait for the host to press Start.';
const FOLLOW_EXPOSES = 'Someone else holds a seat, and following would show you their hand and let you play for them.';
const FOLLOW_SHARED = `Follow active seat ended. ${FOLLOW_EXPOSES}`;

export class MultiplayerHost {
  private phase: LobbyPhase = 'lobby';
  private initialLobby: LobbySeatRange | undefined;
  private starting = false;
  private readonly seats = new Map<number, SeatInfo>();
  private readonly clientSeat = new Map<string, number>();
  private readonly connected = new Set<string>();
  private readonly reconnecting = new Map<number, () => void>();
  private session: DevSession | null = null;
  private readonly botSeats: Array<{ seat: number; level?: string }> = [];
  private seatSetup: SeatSetup[] = [];
  private lobbyRoster = '';
  private followerClientId: string | null = null;
  private lastFollowerSeat: number | null = null;
  private dealtFrom: string | null = null;
  private readonly followerGate = new StatePushGate<string, GameStateFrame>({ perPushFields: ['serverNow'] });
  // The host mints request ids because every page numbers its own from req-0, so two pages' ids collide (#878).
  private readonly requestOrigin = new Map<string, { clientId: string; loadId?: string; requestId: string }>();
  private readonly pageLoad = new Map<string, string>();
  private nextRequest = 0;
  private appliedGameOptions: GameOptionSelection;
  private scenario: string | null = null;
  private scenarioNames: readonly string[];
  private persistPlayers: PersistPlayer[] = [];
  private gamesStarted = 0;
  private readonly clock: WorldHostClock;
  private skippedMs = 0;
  private window: StepWindow | null = null;
  private externalWork: { session: DevSession; id: string } | null = null;
  private executeOp: MultiplayerHostOptions['executeOp'];
  private stranded: string | null = null;

  constructor(private readonly opts: MultiplayerHostOptions) {
    this.initialLobby = opts.startLobby;
    this.clock = heldClock(opts.clock ?? createNodeWorldClock(), opts.hostWork ?? runsAtOnce);
    this.executeOp = opts.executeOp;
    for (let seat = 1; seat <= opts.playerCount; seat++) {
      this.seats.set(seat, { seat, clientId: null, name: seatDisplayName(seat), connected: false, playerOptions: {} });
    }
    this.setSeatOptions(defaultSeatOptions(opts.playerOptions ?? {}, opts.playerCount));
    if (opts.seatSetup) this.applySeatSetup(opts.seatSetup);
    this.appliedGameOptions = opts.baseGameOptions ?? selectDesignerGameOptions(opts.declaredGameOptions, {});
    this.scenarioNames = opts.scenarios ?? [];
  }

  // fallow-ignore-next-line unused-class-member
  bindPageLoad(clientId: string, loadId: string): void {
    this.pageLoad.set(clientId, loadId);
  }

  // fallow-ignore-next-line unused-class-member
  forgetPageLoad(clientId: string): void {
    this.pageLoad.delete(clientId);
  }

  async hello(clientId: string): Promise<void> {
    this.connected.add(clientId);

    const existing = this.clientSeat.get(clientId) ?? this.reclaimLobbySeat(clientId);
    if (existing !== undefined) {
      const info = this.seats.get(existing);
      if (info) info.connected = true;
      this.endGrace(existing);
      this.removeBotSeat(existing);
      if (this.phase === 'playing') {
        if (clientId === this.followerClientId) {
          const active = this.effectiveActiveSeat();
          this.lastFollowerSeat = active;
          this.send(clientId, { type: 'follow', enabled: true, seat: active });
          this.reinitSeat(clientId, active);
        } else {
          this.reinitSeat(clientId, existing);
        }
        this.broadcastLobby();
        return;
      }
      // Never fall through to the auto-seat block below: it would release this seat and hand it to a bot.
      if (this.starting) {
        this.broadcastLobby();
        return;
      }
      await this.startGame();
      return;
    }

    if (this.phase === 'lobby' && !this.starting) {
      const open = [...this.seats.values()].filter((s) => !s.clientId && !this.pinnedToBot(s.seat));
      const pick = open.find((s) => !this.opts.designatedBotSeats?.includes(s.seat)) ?? open[0];
      if (pick) this.assignSeat(clientId, pick.seat);
      if (this.followShared()) await this.endFollow(FOLLOW_SHARED);
      await this.startGame();
      return;
    }

    if (this.opts.playerCount === 1) {
      this.assignSeat(clientId, 1);
      if (this.phase === 'playing') this.reinitSeat(clientId, 1);
      this.broadcastLobby();
      return;
    }

    this.send(clientId, this.lobbyMessage(clientId));
  }

  private reclaimLobbySeat(clientId: string): number | undefined {
    if (this.opts.startLobby === undefined) return undefined;
    const seat = [...this.seats.values()].find((info) => !info.connected && sameLobbyBrowser(info.clientId, clientId));
    if (seat?.clientId == null) return undefined;
    this.clientSeat.delete(seat.clientId);
    if (this.followerClientId === seat.clientId) this.followerClientId = clientId;
    seat.clientId = clientId;
    this.clientSeat.set(clientId, seat.seat);
    return seat.seat;
  }

  disconnect(clientId: string): void {
    this.connected.delete(clientId);
    this.followerGate.forget(clientId);
    const seat = this.clientSeat.get(clientId);
    if (seat !== undefined) {
      const info = this.seats.get(seat);
      if (info) info.connected = false;
      // The seat stays reserved for a reload; after the grace a bot only drives it until the client returns, so a stale tab cannot stall the game.
      if (this.followerClientId === null) this.startGrace(seat);
    }
    // Follow-mode survives a disconnect, since reloads and HMR are constant in dev; only leave, restart or toggling it off ends it.
    this.broadcastLobby();
  }

  async handleMessage(clientId: string, msg: ClientInbound): Promise<void> {
    if (this.initialLobby) return this.handleCheckIn(this.initialLobby, clientId, msg);
    await this.dispatch(clientId, msg);
    this.announceRoster();
  }

  private publishCheckIn(range: LobbySeatRange): void {
    const checkIn = lobbyCheckIn(range, this.connected);
    for (const client of this.connected) this.send(client, checkInLobby(range, checkIn, client, this.starting));
  }

  private async handleCheckIn(range: LobbySeatRange, clientId: string, msg: ClientInbound): Promise<void> {
    if (msg.type === 'start') return this.startFromCheckIn(range, clientId);
    if (msg.type === 'hello') {
      this.connected.add(clientId);
      this.publishCheckIn(range);
      return;
    }
    const requestId = 'requestId' in msg ? (msg.requestId ?? null) : null;
    this.send(clientId, { type: 'error', message: this.starting ? STARTING : CHECKING_IN, requestId });
  }

  private async startFromCheckIn(range: LobbySeatRange, clientId: string): Promise<void> {
    if (this.starting) return;
    const checkIn = lobbyCheckIn(range, this.connected);
    if (checkIn.host !== clientId) return this.send(clientId, { type: 'error', message: 'Only the lobby host can start the game.' });
    if (checkIn.missing > 0) return this.send(clientId, { type: 'error', message: 'Wait for every required player to check in.' });

    for (const client of this.clientSeat.keys()) this.releaseSeat(client);
    this.resizeSeats(checkIn.seatCount);
    const humanSeats = [...this.seats.keys()].filter((seat) => !range.bots.includes(seat));
    checkIn.players.forEach((client, index) => this.assignSeat(client, humanSeats[index]));
    const started = this.startGame();
    this.publishCheckIn(range);
    await started;
    if (this.initialLobby) this.publishCheckIn(range);
  }

  private announceRoster(): void {
    if (this.phase !== 'playing' || !this.session) return;
    this.session.host.setBotSeats(this.botSeats);
    if (this.rosterKey() === this.lobbyRoster) return;
    this.broadcastLobby();
  }

  private rosterKey(): string {
    return this.botSeats.map((b) => b.seat).sort().join();
  }

  private async dispatch(clientId: string, msg: ClientInbound): Promise<void> {
    switch (msg.type) {
      case 'hello':
        return this.hello(clientId);
      case 'join':
        return this.handleJoin(clientId, msg);
      case 'leave':
        return this.handleLeave(clientId);
      case 'restart':
        return this.handleRestart(clientId, msg);
      case 'server_request':
        return this.handleServerRequest(clientId, msg);
      case 'follow':
        return this.handleFollow(clientId, msg);
      case 'getState':
        return this.handleGetState(clientId, msg);
      case 'getLobby':
        return this.handleGetLobby(clientId, msg);
      case 'debugToggle':
        return this.handleDebugToggle();
      case 'uiSwitch':
        return this.handleUiSwitch(msg);
      case 'configure':
        return this.handleConfigure(clientId, msg);
      case 'setPlayerOptions':
        return this.handleSetPlayerOptions(clientId, msg.playerOptions);
      case 'fireDeadline':
        return this.handleFireDeadline(clientId);
      case 'skipWait':
        return this.handleSkipWait(clientId);
    }
  }

  private async handleRestart(clientId: string, deal: Extract<ClientInbound, { type: 'restart' }>): Promise<void> {
    if (this.starting) {
      this.send(clientId, { type: 'error', message: STARTING });
      return;
    }
    if (!this.session && !this.clientSeat.has(clientId)) {
      this.send(clientId, { type: 'error', message: 'No game in progress to restart.' });
      return;
    }
    const options = this.dealtWith(deal);
    if (typeof options === 'string') {
      this.send(clientId, { type: 'error', message: options });
      return;
    }
    if (deal.playerCount !== undefined) this.resizeSeats(deal.playerCount);
    this.appliedGameOptions = options;
    await this.startGame(deal.seed);
  }

  private dealtWith({ seed, playerCount, gameOptions }: Extract<ClientInbound, { type: 'restart' }>): GameOptionSelection | string {
    return (
      (seed === undefined ? undefined : this.dealRefusal(seed)) ??
      (playerCount === undefined ? undefined : this.playerCountRefusal(playerCount)) ??
      this.dealOptions(gameOptions)
    );
  }

  private dealOptions(options: Record<string, unknown> | undefined): GameOptionSelection | string {
    if (options === undefined) return this.appliedGameOptions;
    try {
      return selectDesignerGameOptions(this.opts.declaredGameOptions, { ...this.appliedGameOptions, ...options });
    } catch (err) {
      return err instanceof Error ? err.message : 'Invalid game option selection.';
    }
  }

  private playerCountRefusal(count: unknown): string | undefined {
    const { minPlayers, maxPlayers } = this.opts;
    if (Number.isInteger(count) && (count as number) >= minPlayers && (count as number) <= maxPlayers) return undefined;
    return `This game seats ${minPlayers} to ${maxPlayers} players, so it cannot be dealt at ${JSON.stringify(count)}. Choose a count from ${minPlayers} to ${maxPlayers}.`;
  }

  private scenarioRefusal(scenario: unknown): string | undefined {
    if (scenario === undefined || scenario === null) return undefined;
    if (this.opts.seedSnapshot !== undefined) {
      return 'This `boardsmith dev` starts every game from the recorded state its `--seed <file>` names, so it cannot start ' +
        'from a scenario. Start `boardsmith dev` without `--seed` to pick one.';
    }
    if (this.opts.tutorial !== undefined) {
      return 'This `boardsmith dev` plays the tutorial, whose setup places the board, so it cannot start from a scenario. ' +
        'Start `boardsmith dev` without `--tutorial` to pick one.';
    }
    const known = this.scenarioNames;
    if (typeof scenario === 'string' && known.includes(scenario)) return undefined;
    const names = known.map((name) => `"${name}"`).join(', ');
    return `This game has no scenario named ${JSON.stringify(scenario)}. ` +
      (names ? `Its scenarios are ${names}; pick one of those.` : 'It declares none: add one to gameDefinition.scenarios.');
  }

  private dealRefusal(seed: string): string | undefined {
    if (this.opts.seedSnapshot !== undefined) {
      return (
        'This `boardsmith dev` starts every game from the recorded state its `--seed <file>` names, so it cannot deal ' +
        'from a seed. Start `boardsmith dev` without `--seed` to deal from one.'
      );
    }
    if (seed.trim() === '') {
      return 'A game is dealt from a seed, any text that is not blank (such as "7" or "opening"). Type one, then deal again.';
    }
    return undefined;
  }

  // fallow-ignore-next-line complexity
  private async handleConfigure(
    clientId: string,
    msg: Extract<ClientInbound, { type: 'configure' }>,
  ): Promise<void> {
    // The start in flight would ignore this one, so a change here would describe a game that never starts (#886).
    if (this.starting) {
      this.send(clientId, { type: 'error', message: STARTING });
      return;
    }
    const scenarioRefusal = this.scenarioRefusal(msg.scenario);
    if (scenarioRefusal !== undefined) {
      this.send(clientId, { type: 'error', message: scenarioRefusal });
      return;
    }
    let bundle: Record<string, unknown> = {};
    let requestedPlayerCount: unknown;
    let seatSetup: SeatSetup[] | undefined;
    if (msg.preset !== undefined) {
      const preset = this.opts.presets?.find((p) => p.name === msg.preset);
      if (!preset) {
        const known = (this.opts.presets ?? []).map((p) => p.name).join(', ') || '(none declared)';
        this.send(clientId, { type: 'error', message: `Unknown preset "${msg.preset}" — declared presets are: ${known}.` });
        return;
      }
      bundle = { ...preset.options };
      try {
        seatSetup = presetSeatSetup(preset, this.opts.playerOptions ?? {}, (this.opts.colorPalette ?? []).map((c) => c.value));
      } catch (err) {
        this.send(clientId, { type: 'error', message: (err as Error).message });
        return;
      }
      requestedPlayerCount = seatSetup?.length;
    }
    if (msg.gameOptions) {
      const { playerCount, ...options } = msg.gameOptions;
      if (playerCount !== undefined && seatSetup !== undefined && playerCount !== seatSetup.length) {
        this.send(clientId, {
          type: 'error',
          message: `Preset "${msg.preset}" sets up ${seatSetup.length} seats, so it cannot be applied with playerCount ${JSON.stringify(playerCount)}. Leave out playerCount.`,
        });
        return;
      }
      if (playerCount !== undefined) requestedPlayerCount = playerCount;
      bundle = { ...bundle, ...options };
    }

    // Admitted with what is applied, so it holds only declared options and never a host field like seed (#447); designer-only options pass (#687).
    let selection: GameOptionSelection;
    try {
      selection = selectDesignerGameOptions(this.opts.declaredGameOptions, { ...this.appliedGameOptions, ...bundle });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Invalid game option selection.';
      this.send(clientId, { type: 'error', message });
      return;
    }

    if (requestedPlayerCount !== undefined) {
      const refusal = this.playerCountRefusal(requestedPlayerCount);
      if (refusal !== undefined) {
        this.send(clientId, { type: 'error', message: refusal });
        return;
      }
      this.resizeSeats(requestedPlayerCount as number);
    }
    if (seatSetup) this.applySeatSetup(seatSetup);

    this.appliedGameOptions = selection;
    if (msg.scenario !== undefined) this.scenario = msg.scenario;
    await this.startGame();
  }

  private async handleSetPlayerOptions(clientId: string, table: unknown): Promise<void> {
    const refusal = this.starting
      ? STARTING
      : seatOptionsRefusal(this.opts.playerOptions ?? {}, table, this.opts.playerCount);
    if (refusal !== undefined) {
      this.send(clientId, { type: 'error', message: refusal });
      return;
    }
    this.setSeatOptions(table as Array<Record<string, unknown>>);
    await this.startGame();
  }

  private setSeatOptions(table: Array<Record<string, unknown>>): void {
    table.forEach((values, index) => {
      this.seats.get(index + 1)!.playerOptions = { ...values };
    });
  }

  private applySeatSetup(setup: SeatSetup[]): void {
    this.seatSetup = setup;
    this.setSeatOptions(setup.map((seat) => seat.playerOptions));
    this.opts.designatedBotSeats = setup.flatMap((seat, index) => (seat.isBot ? [index + 1] : []));
    const seats = [...this.seats.values()];
    const free = seats.filter((info) => !info.clientId && !setup[info.seat - 1].isBot);
    const moving = seats.filter((info) => info.clientId && setup[info.seat - 1].isBot);
    moving.slice(0, free.length).forEach((from, index) => this.moveHolder(from, free[index]));
    const named = setup.map((seat) => seat.color);
    for (const info of seats) {
      if (info.clientId) info.color = setup[info.seat - 1].color ?? (named.includes(info.color) ? undefined : info.color);
    }
  }

  private moveHolder(from: SeatInfo, to: SeatInfo): void {
    const { seat, clientId, name, connected, color } = from;
    const away = this.reconnecting.has(seat);
    this.assignSeat(clientId!, to.seat, name === seatDisplayName(seat) ? undefined : name, color);
    to.connected = connected;
    if (away) this.startGrace(to.seat);
    this.send(clientId!, { type: 'joined', seat: to.seat });
  }

  private seatColors(): Array<string | undefined> {
    const held = [...this.seats.values()].map((info) => info.color);
    const wanted = held.map((color, index) => {
      const preset = this.seatSetup[index]?.color;
      return color ?? (held.includes(preset) ? undefined : preset);
    });
    return dealSeatColors(wanted, (this.opts.colorPalette ?? []).map((c) => c.value));
  }

  private botLevel(seat: number): string | undefined {
    return this.seatSetup[seat - 1]?.botLevel ?? this.opts.botLevel;
  }

  // Mutates opts.playerCount, the one count startGame and the bot-seat code read, so start options never diverge from it (CR-01).
  private resizeSeats(newCount: number): void {
    const current = this.seats.size;
    if (newCount === current) return;
    if (newCount > current) {
      for (let seat = current + 1; seat <= newCount; seat++) {
        this.seats.set(seat, { seat, clientId: null, name: seatDisplayName(seat), connected: false, playerOptions: {} });
      }
    } else {
      for (let seat = current; seat > newCount; seat--) {
        const holder = this.seats.get(seat)?.clientId;
        if (holder) this.dropFromTheTable(holder);
        this.seats.delete(seat);
      }
    }
    this.opts.playerCount = newCount;
    this.seatSetup = [];
    this.setSeatOptions(defaultSeatOptions(this.opts.playerOptions ?? {}, newCount));
  }

  private async handleFollow(
    clientId: string,
    msg: Extract<ClientInbound, { type: 'follow' }>,
  ): Promise<void> {
    if (!msg.enabled) {
      if (this.followerClientId === clientId) await this.endFollow();
      return;
    }
    if (this.phase !== 'playing' || !this.session) {
      this.send(clientId, { type: 'error', message: this.starting ? STARTING : 'Start a game before enabling follow-active-seat.' });
      return;
    }
    if (!this.clientSeat.has(clientId)) {
      this.send(clientId, { type: 'error', message: 'Take a seat before enabling follow-active-seat.' });
      return;
    }
    if (this.opts.tutorial !== undefined) {
      this.send(clientId, { type: 'error', message: 'Follow active seat is off in a tutorial game: the bot plays every seat but the learner\'s.' });
      return;
    }
    if (!this.debugOn()) {
      this.send(clientId, {
        type: 'error',
        message: 'Follow active seat works only when you are the only person at the table. ' + FOLLOW_EXPOSES,
      });
      return;
    }
    this.followerClientId = clientId;
    this.botSeats.length = 0;
    const active = this.effectiveActiveSeat();
    this.lastFollowerSeat = active;
    this.send(clientId, { type: 'follow', enabled: true, seat: active });
    this.reinitSeat(clientId, active);
  }

  private async endFollow(notice?: string): Promise<void> {
    const clientId = this.followerClientId;
    if (clientId === null) return;
    this.followerClientId = null;
    this.lastFollowerSeat = null;
    this.rebuildBotSeats();
    const own = this.clientSeat.get(clientId);
    this.send(clientId, { type: 'follow', enabled: false, seat: own ?? 0 });
    if (own !== undefined && this.phase === 'playing') this.reinitSeat(clientId, own);
    if (notice !== undefined) this.send(clientId, { type: 'error', message: notice });
    this.announceRoster();
    await this.session?.host.runBotTurns();
  }

  private followShared(): boolean {
    return this.followerClientId !== null && !this.debugOn();
  }

  private dropFromTheTable(clientId: string): void {
    if (clientId === this.followerClientId) this.stopFollowing();
    this.releaseSeat(clientId);
  }

  private stopFollowing(): void {
    if (this.followerClientId === null) return;
    this.send(this.followerClientId, { type: 'follow', enabled: false, seat: 0 });
    this.followerClientId = null;
    this.lastFollowerSeat = null;
  }

  private async handleJoin(clientId: string, msg: Extract<ClientInbound, { type: 'join' }>): Promise<void> {
    this.connected.add(clientId);
    const refusal = this.joinRefusal(clientId, msg);
    if (refusal !== undefined) {
      this.send(clientId, { type: 'error', message: refusal });
      return;
    }
    const vacated = this.clientSeat.get(clientId);
    this.assignSeat(clientId, msg.seat, msg.name, msg.color === undefined ? undefined : this.paletteColor(msg.color));
    if (this.followShared()) await this.endFollow(FOLLOW_SHARED);
    this.send(clientId, { type: 'joined', seat: msg.seat });
    if (this.phase === 'playing') this.reinitSeat(clientId, msg.seat);
    const covered = this.phase === 'playing' && vacated !== undefined && vacated !== msg.seat && this.coverWithBot(vacated);
    this.broadcastLobby();
    if (!covered) return;
    this.announceRoster();
    await this.session?.host.runBotTurns();
  }

  private joinRefusal(clientId: string, msg: Extract<ClientInbound, { type: 'join' }>): string | undefined {
    const info = this.seats.get(msg.seat);
    if (!info) return `Seat ${msg.seat} does not exist.`;
    if (this.pinnedToBot(msg.seat)) {
      return `Seat ${msg.seat} is played by the bot in a tutorial game. Take seat ${this.tutorialLearner()}, the learner's.`;
    }
    if (info.clientId && info.clientId !== clientId && info.connected) return `Seat ${msg.seat} is taken.`;
    if (![msg.name, msg.color].every((text) => text === undefined || typeof text === 'string')) {
      return `Seat ${msg.seat} was not taken: its name and color must be text.`;
    }
    if (msg.color !== undefined && this.paletteColor(msg.color) === undefined) {
      const palette = this.opts.colorPalette!.map((c) => c.value).join(', ');
      return `Seat ${msg.seat} was not taken: its color ${JSON.stringify(msg.color)} is not in the game's colorPalette (${palette}).`;
    }
    return this.heldColorRefusal(clientId, msg);
  }

  private heldColorRefusal(clientId: string, msg: Extract<ClientInbound, { type: 'join' }>): string | undefined {
    const palette = this.opts.colorPalette ?? [];
    // Past the palette's end seats share colours on purpose, so only a palette with enough keeps them apart.
    if (msg.color === undefined || palette.length < this.opts.playerCount) return undefined;
    const color = this.paletteColor(msg.color);
    const holder = [...this.seats.values()].find((s) => s.seat !== msg.seat && s.clientId !== clientId && s.color === color);
    if (holder === undefined) return undefined;
    const label = palette.find((c) => c.value === color)!.label;
    return `Seat ${msg.seat} was not taken: seat ${holder.seat} holds the color ${label}. Pick a color no other seat holds.`;
  }

  private paletteColor(color: string): string | undefined {
    const palette = this.opts.colorPalette ?? [];
    if (palette.length === 0) return color;
    return palette.find((c) => c.value.toLowerCase() === color.toLowerCase())?.value;
  }

  private coverWithBot(seat: number): boolean {
    if (this.followerClientId !== null) return false;
    this.addBotSeat(seat);
    return true;
  }

  private async handleLeave(clientId: string): Promise<void> {
    if (clientId === this.followerClientId) {
      this.stopFollowing();
      this.rebuildBotSeats();
    }
    const seat = this.clientSeat.get(clientId);
    this.releaseSeat(clientId);
    if (seat !== undefined && this.phase === 'playing') {
      this.coverWithBot(seat);
      this.broadcastLobby();
      this.send(clientId, this.lobbyMessage(clientId));
      this.announceRoster();
      await this.session?.host.runBotTurns();
      return;
    }
    this.send(clientId, this.lobbyMessage(clientId));
    this.broadcastLobby();
  }

  private async handleServerRequest(
    clientId: string,
    msg: Extract<ClientInbound, { type: 'server_request' }>,
  ): Promise<void> {
    if (this.phase !== 'playing' || !this.session) {
      this.send(clientId, { type: 'error', message: this.noGame(), requestId: msg.requestId ?? null });
      return;
    }
    if (this.stranded !== null) {
      this.send(clientId, { type: 'error', message: this.stranded, requestId: msg.requestId ?? null });
      return;
    }
    const seat = this.seatOf(clientId, msg.requestId);
    if (seat === undefined) return;
    const hostRequestId = String(this.nextRequest++);
    this.requestOrigin.set(hostRequestId, { clientId, loadId: msg.loadId, requestId: msg.requestId });
    try {
      await this.session.handleServerRequest(seat, hostRequestId, msg.op, msg.payload);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.deliverServerResponse(hostRequestId, {
        success: false,
        error: `The host could not run '${msg.op}' (${reason}). Check what the page sent with it.`,
      });
    } finally {
      this.requestOrigin.delete(hostRequestId);
    }
  }

  private noGame(): string {
    return this.starting ? STARTING : NO_GAME;
  }

  private seatOf(clientId: string, requestId: string | undefined): number | undefined {
    const seat =
      clientId === this.followerClientId ? this.effectiveActiveSeat() : this.clientSeat.get(clientId);
    if (seat === undefined) {
      this.send(clientId, { type: 'error', message: 'You are not seated in this game.', requestId: requestId ?? null });
    }
    return seat;
  }

  private handleGetState(
    clientId: string,
    msg: Extract<ClientInbound, { type: 'getState' }>,
  ): void {
    if (this.phase !== 'playing' || !this.session) {
      this.send(clientId, { type: 'error', message: this.noGame(), requestId: msg.requestId ?? null });
      return;
    }
    const seat = this.seatOf(clientId, msg.requestId);
    if (seat === undefined) return;
    const frame = this.gameStateFrame(this.session.viewForSeat(seat), this.session.meta());
    if (clientId === this.followerClientId) this.followerGate.recordSent(clientId, frame);
    this.send(clientId, { ...frame, requestId: msg.requestId ?? null });
  }

  private handleGetLobby(
    clientId: string,
    msg: Extract<ClientInbound, { type: 'getLobby' }>,
  ): void {
    const lobby = this.lobbyMessage(clientId);
    this.send(clientId, { ...lobby, requestId: msg.requestId ?? null });
  }

  private handleDebugToggle(): void {
    for (const cid of this.connected) this.send(cid, { type: 'debugToggle' });
  }

  private handleUiSwitch(msg: Extract<ClientInbound, { type: 'uiSwitch' }>): void {
    for (const cid of this.connected) this.send(cid, { type: 'uiSwitch', name: msg.name });
  }

  private assignSeat(clientId: string, seat: number, name?: string, color?: string): void {
    this.releaseSeat(clientId);
    const info = this.seats.get(seat);
    if (!info) return;
    // Drop the old holder's reservation too, or its next hello would take the reconnect branch and re-init it onto this seat.
    if (info.clientId && info.clientId !== clientId) {
      this.clientSeat.delete(info.clientId);
      info.color = undefined;
    }
    this.endGrace(seat);
    info.clientId = clientId;
    info.name = seatDisplayName(seat, name?.trim());
    info.color = color ?? this.seatColors()[seat - 1];
    info.connected = true;
    this.clientSeat.set(clientId, seat);
    this.removeBotSeat(seat);
  }

  private removeBotSeat(seat: number): void {
    const i = this.botSeats.findIndex((s) => s.seat === seat);
    if (i !== -1) this.botSeats.splice(i, 1);
  }

  private addBotSeat(seat: number): void {
    if (seat >= 1 && seat <= this.opts.playerCount && !this.botSeats.some((s) => s.seat === seat)) {
      this.botSeats.push({ seat, level: this.botLevel(seat) });
    }
  }

  private effectiveActiveSeat(): number {
    const due = this.session?.host.status?.turnBoundary.dueSeats[0];
    const own =
      this.followerClientId !== null ? this.clientSeat.get(this.followerClientId) : undefined;
    return due ?? own ?? 1;
  }

  // In a tutorial game the bot plays every seat but the learner's, so no page may hold one.
  private tutorialLearner(): number | undefined {
    return this.opts.tutorial?.learnerSeat;
  }

  private pinnedToBot(seat: number): boolean {
    const learner = this.tutorialLearner();
    return learner !== undefined && seat !== learner;
  }

  // The one rule for whether a human plays a seat; every bot decision reads it so they cannot drift apart (BUG-12).
  private heldByHuman(seat: number): boolean {
    const info = this.seats.get(seat);
    return Boolean(info?.clientId && (info.connected || this.reconnecting.has(seat)));
  }

  private startGrace(seat: number): void {
    this.endGrace(seat);
    const timer = this.opts.reconnectTimer ?? nodeReconnectTimer;
    const cancel = timer(RECONNECT_GRACE_MS, () =>
      (this.opts.hostWork ?? runsAtOnce).hold(() => {
        if (this.reconnecting.get(seat) !== cancel) return;
        this.reconnecting.delete(seat);
        this.coverAwaySeat(seat);
      }),
    );
    this.reconnecting.set(seat, cancel);
  }

  private endGrace(seat: number): void {
    this.reconnecting.get(seat)?.();
    this.reconnecting.delete(seat);
  }

  private coverAwaySeat(seat: number): void {
    if (!this.coverWithBot(seat)) return;
    this.announceRoster();
    if (this.phase !== 'playing') return;
    void this.session?.host.runBotTurns().catch((err: unknown) => {
      console.error(
        `[boardsmith dev] bot cover for away seat ${seat} failed: ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    });
  }

  private rebuildBotSeats(): void {
    this.botSeats.length = 0;
    for (let seat = 1; seat <= this.opts.playerCount; seat++) {
      if (!this.heldByHuman(seat)) this.botSeats.push({ seat, level: this.botLevel(seat) });
    }
  }

  // One frozen roster decides both what the store hands over and what the end commit may seal, so they cannot disagree.
  private injectPersistedStore(
    startGameOptions: Record<string, unknown>,
    humanSeats: Set<number>,
    playerCount: number,
  ): void {
    this.persistPlayers = Array.from({ length: playerCount }, (_, i) => ({
      seat: i + 1,
      // A bot seat owns no sealed row, as in production: a row sealed to an identity that does not outlive the session is unreachable.
      playerId: humanSeats.has(i + 1) ? devPlayerToken(i + 1) : null,
    }));
    const persistence = this.opts.persistence;
    if (!persistence) return;
    const sessionKey = `${persistence.runKey}-${++this.gamesStarted}`;
    const read = persistence.store.readForSession(sessionKey, this.persistPlayers);
    if (read.dropped.length > 0) {
      console.warn(
        `[boardsmith dev] Some saved rows could not be read and were left out of this game: ` +
          `${read.dropped.map((key) => `"${key}"`).join(', ')}. Each row needs a string "value" ` +
          `holding JSON and a number "writtenAt". Fix or remove these rows in .boardsmith-dev-store.json.`,
      );
    }
    startGameOptions[PERSIST_KEY] = read.payload;
  }

  // A refused commit refuses the ending op, as production does, so a game cannot finish here on a move production refuses.
  private async commitAtGameOver<R extends OpResult>(result: R): Promise<R | OpFailure> {
    const persistence = this.opts.persistence;
    const ended = endedGame(result);
    if (!persistence || !ended) return result;
    const outcome = persistence.store.commit({
      players: this.persistPlayers,
      commit: ended.persistCommit,
      gameVersion: persistence.gameVersion,
      now: persistence.now ?? Date.now,
    });
    if (!outcome.ok) return refusedCommit(outcome.reason);
    if (outcome.written > 0) await persistence.onChange?.();
    return result;
  }

  // fallow-ignore-next-line complexity
  private async startGame(seed?: string): Promise<void> {
    // Ignore a racing start: two near-simultaneous starts would each build a live session and the loser never stops.
    if (this.starting) return;
    this.starting = true;
    // Dispose the old session first, so its demo loop and late broadcasts cannot leak stale frames onto the new game.
    this.disarm();
    this.window = null;
    this.skippedMs = 0;
    this.session?.dispose();
    this.session = null;
    this.externalWork = null;
    const { playerCount } = this.opts;
    // Count only heldByHuman seats, never any claimed seat, or a gone tab's seat has no driver and the game waits forever (BUG-12).
    const humanSeats = new Set(
      [...this.seats.values()].filter((s) => this.heldByHuman(s.seat)).map((s) => s.seat),
    );
    const following = this.followerClientId !== null;
    if (this.followerClientId === null) this.rebuildBotSeats();
    else this.botSeats.length = 0;

    const colors = this.seatColors();
    for (const info of this.seats.values()) if (info.clientId) info.color = colors[info.seat - 1];
    const startGameOptions = {
      ...this.appliedGameOptions,
      playerCount,
      seed: seed ?? (this.opts.makeSeed ?? mintSeed)(),
      ...seatStartOptions(
        this.opts.playerOptions ?? {},
        Array.from({ length: playerCount }, (_, i) => {
          const seat = this.seats.get(i + 1);
          return {
            playerOptions: { ...seat?.playerOptions },
            color: colors[i],
            isBot: !following && !humanSeats.has(i + 1),
            botLevel: this.botLevel(i + 1),
            name: seatDisplayName(i + 1, seat?.name),
          };
        }),
        this.opts.colorPalette ?? [],
      ),
    };
    this.injectPersistedStore(startGameOptions, humanSeats, playerCount);

    const baseOptions = { playerCount };
    // These ride in hostOptions, not gameOptions: gameOptions persist into snapshots, and a game may declare its own teachingDisabled.
    const hostOptions = {
      teachingDisabled: this.opts.teachingDisabled,
      seedSnapshot: this.opts.seedSnapshot,
      ...(this.scenario !== null && { scenario: this.scenario }),
      fullHistory: true,
    };
    let startFailure = null as OpFailure | null;
    const executeOp: ExecuteOpAdapter = async (snapshot, pendingState, op) => {
      const raw = await this.executeOp(
        op.type === 'start' ? startGameOptions : baseOptions,
        snapshot,
        pendingState,
        op,
        { ...hostOptions, debug: this.debugOn(), now: this.now() },
      );
      if (op.type === 'start' && !raw.success) startFailure = raw;
      if (op.type === 'debugLoadState' && raw.success && 'snapshot' in raw) this.adoptLoadedGame(raw.snapshot);
      return isReadOnlyOp(op) ? raw : this.commitAtGameOver(raw);
    };

    const session = createDevSession({
      playerCount,
      botSeats: this.botSeats,
      teachingDisabled: this.opts.teachingDisabled,
      tutorial: this.opts.tutorial?.choice,
      debug: () => this.debugOn(),
      executeOp,
      hostWork: this.opts.hostWork ?? runsAtOnce,
      observeChange: (meta) => {
        this.observeBoundary(session, meta.turnBoundary);
        this.computeExternalWork(session);
        if (this.session === session) this.followActiveSeat(meta);
      },
      postGameState: (push, meta) => this.deliverGameState(push, meta),
      postServerResponse: (_seat, hostRequestId, result) => this.deliverServerResponse(hostRequestId, result),
    });

    try {
      await session.start();
    } catch (err) {
      this.starting = false;
      this.phase = 'lobby';
      const reason = err instanceof Error ? err.message : String(err);
      const why = startFailure?.errorCode === ErrorCode.ENGINE_ERROR
        ? " because of an error in the game's rules. The terminal running boardsmith dev shows where."
        : ` (${reason}).`;
      const next = this.initialLobby ? 'Start' : 'New game';
      const message = `The game could not start${why} Fix the problem, then press "${next}" or reload this page.`;
      if (startFailure !== null || !(err instanceof Error)) console.error(`[boardsmith dev] ${message}`);
      else console.error(`[boardsmith dev] ${message}`, err.stack);
      for (const clientId of this.connected) this.send(clientId, { type: 'error', message });
      return;
    }

    this.session = session;
    this.initialLobby = undefined;
    this.phase = 'playing';
    this.starting = false;
    this.stranded = null;
    this.dealtFrom = this.seedOf(startGameOptions.seed);

    // playerIsBot was computed before the await, so a seat whose holder left during start gets a bot or the flow stalls on it.
    for (const seat of humanSeats) {
      if (!this.heldByHuman(seat) && this.followerClientId === null) this.addBotSeat(seat);
    }

    this.announceRoster();
    this.broadcastLobby();
    // Reinit every seated client, not just humanSeats: a join during the await would otherwise get no init until some later broadcast.
    const seatsToReinit = new Set(humanSeats);
    for (const info of this.seats.values()) {
      if (info.clientId && info.connected) seatsToReinit.add(info.seat);
    }
    for (const seat of seatsToReinit) {
      const clientId = this.seats.get(seat)?.clientId;
      if (clientId === this.followerClientId) this.reinitFollower();
      else if (clientId) this.reinitSeat(clientId, seat);
    }
    await session.host.runBotTurns();
  }

  // A loaded state plays the options it was saved with, so the table shows those and New game deals with them.
  private adoptLoadedGame(snapshot: GameStateSnapshot): void {
    const declared = this.opts.declaredGameOptions ?? {};
    const saved = snapshot.gameOptions ?? {};
    this.appliedGameOptions = selectDesignerGameOptions(
      this.opts.declaredGameOptions,
      Object.fromEntries(Object.keys(declared).filter((name) => Object.hasOwn(saved, name)).map((name) => [name, saved[name]])),
    );
    this.scenario = null;
    this.broadcastLobby();
  }

  private seedOf(dealt: unknown): string | null {
    const recorded = this.opts.seedSnapshot;
    if (recorded === undefined) return typeof dealt === 'string' ? dealt : null;
    const seed = recorded.seed ?? recorded.gameOptions?.seed;
    return typeof seed === 'string' ? seed : null;
  }

  private reinitFollower(): void {
    if (this.followerClientId === null) return;
    const active = this.effectiveActiveSeat();
    this.lastFollowerSeat = active;
    this.reinitSeat(this.followerClientId, active);
  }

  async reloadRules(rules: TableRules): Promise<RulesReload | null> {
    const session = this.session;
    const fromScenario = this.scenario !== null;
    this.scenarioNames = rules.scenarios;
    if (this.scenario !== null && !rules.scenarios.includes(this.scenario)) this.scenario = null;
    this.broadcastLobby();
    if (this.phase !== 'playing' || session === null) {
      this.executeOp = rules.executeOp;
      return null;
    }
    const outcome = await session.host.adoptReloadedRules(async (snapshot) => {
      this.executeOp = rules.executeOp;
      const carried = await rules.carry(
        { playerCount: this.opts.playerCount },
        snapshot,
        {
          teachingDisabled: this.opts.teachingDisabled,
          now: this.now(),
          tutorial: this.opts.tutorial !== undefined,
          scenario: fromScenario,
        },
      );
      return carried;
    });
    if (outcome.kind === 'failed') {
      this.disarm();
      this.window = null;
      this.stranded =
        `This game cannot continue on your edited rules: ${outcome.reason}. ` +
        'Press "New game" to start a game on them.';
      console.error(`[boardsmith dev] ${this.stranded}`);
      for (const clientId of this.connected) this.send(clientId, { type: 'error', message: this.stranded });
    } else {
      this.stranded = null;
    }
    return outcome;
  }

  settled(): Promise<void> {
    return this.session?.host.settled() ?? Promise.resolve();
  }

  // fallow-ignore-next-line unused-class-member
  tellRulesReload(notice: RulesReloadNotice): void {
    for (const clientId of this.connected) this.send(clientId, { type: 'rules_reload', ...notice });
  }

  private reinitSeat(clientId: string, seat: number): void {
    this.send(clientId, { type: 'init', seat });
    const view = this.session?.viewForSeat(seat);
    if (view !== undefined && this.session) {
      const frame = this.gameStateFrame(view, this.session.meta());
      if (clientId === this.followerClientId) this.followerGate.recordSent(clientId, frame);
      this.send(clientId, frame);
    }
    if (this.stranded !== null) this.send(clientId, { type: 'error', message: this.stranded });
  }

  private releaseSeat(clientId: string): void {
    const seat = this.clientSeat.get(clientId);
    if (seat === undefined) return;
    this.clientSeat.delete(clientId);
    this.endGrace(seat);
    const info = this.seats.get(seat);
    if (info) {
      info.clientId = null;
      info.name = seatDisplayName(seat);
      info.color = undefined;
      info.connected = false;
    }
  }

  private deliverServerResponse(hostRequestId: string | null, result: Record<string, unknown>): void {
    if (hostRequestId === null) return;
    const origin = this.requestOrigin.get(hostRequestId);
    this.requestOrigin.delete(hostRequestId);
    if (origin && this.connected.has(origin.clientId) && this.pageLoad.get(origin.clientId) === origin.loadId) {
      this.send(origin.clientId, { type: 'server_response', requestId: origin.requestId, result });
    }
  }

  private deliverGameState(
    push: SeatPush,
    meta: { isComplete: boolean; winners: number[]; isDraw: boolean },
  ): void {
    const info = this.seats.get(push.seat);
    if (!info?.clientId || !info.connected || info.clientId === this.followerClientId) return;
    const { seat: _seat, ...content } = push;
    this.send(info.clientId, { ...this.gameStateFields(meta), ...content });
  }

  private followActiveSeat(meta: { isComplete: boolean; winners: number[]; isDraw: boolean }): void {
    const clientId = this.followerClientId;
    if (clientId === null || !this.connected.has(clientId)) return;
    const active = this.effectiveActiveSeat();
    const frame = this.gameStateFrame(this.session?.viewForSeat(active), meta);
    if (active !== this.lastFollowerSeat) {
      this.send(clientId, { type: 'init', seat: active });
      this.lastFollowerSeat = active;
      this.followerGate.recordSent(clientId, frame);
      this.send(clientId, frame);
      return;
    }
    const push = this.followerGate.toPush(clientId, frame);
    if (push) this.send(clientId, push);
  }

  private gameStateFrame(
    view: unknown,
    meta: { isComplete: boolean; winners: number[]; isDraw: boolean },
  ): GameStateFrame {
    return { ...this.gameStateFields(meta), view };
  }

  private gameStateFields(meta: { isComplete: boolean; winners: number[]; isDraw: boolean }): GameStateFields {
    return {
      type: 'game_state',
      isComplete: meta.isComplete,
      winners: meta.winners,
      isDraw: meta.isDraw,
      deadlineAt: this.window?.deadlineAt ?? null,
      watchEndsAt: this.window?.watchEndsAt ?? null,
      reofferAt: this.window === null ? null : skipTo(this.window),
      serverNow: this.now(),
      seed: this.dealtFrom,
    };
  }

  private observeBoundary(session: DevSession, boundary: TurnBoundary): void {
    const open = this.window;
    const timed = boundary.timed === true;
    if (
      open?.session === session &&
      open.boundary.key === boundary.key &&
      timed === (open.deadlineAt !== null)
    ) {
      const moved = open.boundary.reofferAt !== boundary.reofferAt;
      open.boundary = boundary;
      if (moved) this.armWindow(open);
      return;
    }
    const window: StepWindow = { session, boundary, ...(timed ? this.timedWindow(boundary) : { deadlineAt: null, watchEndsAt: null }) };
    this.window = window;
    this.armWindow(window);
  }

  private timedWindow({ watchSeconds }: TurnBoundary): { deadlineAt: number; watchEndsAt: number | null } {
    const { maxWatchSeconds } = this.opts;
    if (watchSeconds !== undefined && watchSeconds > (maxWatchSeconds ?? 0)) {
      this.reportTableFailure(
        `The open step reported ${watchSeconds} seconds of watch time, but boardsmith.json's "maxWatchSeconds" is ` +
          `${maxWatchSeconds ?? 'not declared'}, so the host gave ${maxWatchSeconds ?? 0}. ` +
          'Raise "maxWatchSeconds" to the longest watch time your steps can report, or report less.',
      );
    }
    return timedStepDeadline({
      openedAt: this.now(),
      timePerTurn: this.opts.defaultTimePerTurn ?? DEFAULT_TIME_PER_TURN,
      watchSeconds,
      maxWatchSeconds,
    });
  }

  private armWindow(window: StepWindow): void {
    const { deadlineAt } = window;
    const reofferAt = skipTo(window);
    if (deadlineAt === null) this.disarm();
    else if (reofferAt === null) this.armDeadline(window, deadlineAt);
    else this.clock.arm(Math.max(0, reofferAt - this.now()), () => void this.reoffer(window, deadlineAt));
  }

  private armDeadline(window: StepWindow, deadlineAt: number): void {
    this.clock.arm(Math.max(0, deadlineAt - this.now()), () => void this.closeWindow(window));
  }

  private async reoffer(window: StepWindow, deadlineAt: number): Promise<void> {
    if (this.window !== window) return;
    let failure: string | undefined;
    try {
      const result = await window.session.host.reoffer();
      if (!result.success) failure = result.error;
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err);
    }
    if (this.window !== window) return;
    if (failure === undefined) {
      this.armWindow(window);
      return;
    }
    this.reportTableFailure(
      `The time an action's rule waits for passed, but the actions could not be offered again: ${failure}. ` +
        'Each seat sees them as they were until the next move.',
    );
    this.armDeadline(window, deadlineAt);
  }

  private now(): number {
    return this.clock.now() + this.skippedMs;
  }

  private async handleSkipWait(clientId: string): Promise<void> {
    const open = this.window;
    const at = open === null ? null : skipTo(open);
    if (open === null || at === null) {
      this.send(clientId, {
        type: 'error',
        message: 'No greyed action is waiting on the step clock right now, so there is no wait to skip.',
      });
      return;
    }
    this.skippedMs += Math.max(0, at - this.now());
    await this.reoffer(open, open.deadlineAt!);
  }

  private disarm(): void {
    this.clock.arm(null, () => {});
  }

  private async handleFireDeadline(clientId: string): Promise<void> {
    const open = this.window;
    if (open === null || open.deadlineAt === null) {
      this.send(clientId, {
        type: 'error',
        message: 'No step deadline is open right now, so there is nothing to fire.',
      });
      return;
    }
    await this.closeWindow(open);
  }

  // Timer ops queue behind in-flight human moves, so a stale refusal is the ordinary race; any other refusal is reported.
  private async closeWindow(window: StepWindow): Promise<void> {
    if (this.window !== window || window.deadlineAt === null) return;
    this.disarm();
    const idle = this.opts.idleAction;
    if (idle === undefined) {
      this.reportTableFailure(
        'The step\'s time ran out, but boardsmith.json declares no "idleAction", so there is ' +
          'nothing to submit for the seats still due and the step stays open. Add the legal no-op ' +
          'action your rules register, e.g. "idleAction": { "name": "pass" }.',
      );
      return;
    }
    const humans = window.boundary.dueSeats.filter((seat) => !this.botSeats.some((bot) => bot.seat === seat));
    if (!(await this.submitIdleActions(window, idle, humans))) return;
    const bots = await this.botsStillDue(window);
    if (!(await this.submitIdleActions(window, idle, bots))) return;
    const seats = [...humans, ...bots];
    if (seats.length === 0) return;
    await window.session.host.settled();
    this.assertRoundMoved(window, idle.name, seats);
  }

  private async botsStillDue(window: StepWindow): Promise<number[]> {
    try {
      await window.session.host.runBotTurns();
    } catch (err) {
      console.error(
        `[boardsmith dev] The step's time ran out and the bots could not move: ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (this.window !== window) return [];
    return window.boundary.dueSeats.filter((seat) => this.botSeats.some((bot) => bot.seat === seat));
  }

  private async submitIdleActions(
    window: StepWindow,
    idle: { name: string; args?: Record<string, unknown> },
    seats: number[],
  ): Promise<boolean> {
    for (const seat of seats) {
      if (this.session !== window.session) return false;
      const result = await this.submitIdleAction(window, idle, seat);
      if (!result.success) {
        this.reportIdleRefusal(idle.name, seat, result);
        return false;
      }
    }
    return true;
  }

  private reportIdleRefusal(idleName: string, seat: number, refusal: { error?: string; errorCode?: ErrorCode }): void {
    if (refusal.errorCode === ErrorCode.STALE_SUBMISSION) {
      console.info(
        `[boardsmith dev] The step's time ran out just as the round moved on by itself, so the ` +
          `idle action for seat ${seat} was not needed.`,
      );
      return;
    }
    this.reportTableFailure(
      `The step's time ran out, and the idle action "${idleName}" was refused for seat ${seat}: ` +
        `${refusal.error ?? 'no reason given'}. "idleAction" in boardsmith.json must name an action ` +
        'every seat still due can always take.',
    );
  }

  private async submitIdleAction(
    window: StepWindow,
    idle: { name: string; args?: Record<string, unknown> },
    seat: number,
  ): Promise<OpResult> {
    try {
      return await window.session.host.handleOp(seat, {
        type: 'expireSeat',
        player: seat,
        idleAction: idle.name,
        args: idle.args ?? {},
        boundaryKey: window.boundary.key,
      });
    } catch (err) {
      return refusedOp(err instanceof Error ? err.message : String(err));
    }
  }

  private assertRoundMoved(window: StepWindow, idleName: string, seats: number[]): void {
    const now = this.window;
    if (now?.session !== window.session || now.boundary.key !== window.boundary.key) return;
    if (window.session.meta().isComplete) return;
    this.reportTableFailure(
      `The step's time ran out and the idle action "${idleName}" was submitted for seat ` +
        `${seats.join(', ')}, but the round did not move: seat ${now.boundary.dueSeats.join(', ')} ` +
        'still owes a move. "idleAction" must name an action that completes a seat\'s turn in ' +
        'every timed step.',
    );
  }

  // No seat here reports a result, so the dev host computes each one the trusted way, as the platform does when reports never come.
  private computeExternalWork(session: DevSession): void {
    const work = session.host.status?.external;
    if (!work || (this.externalWork?.session === session && this.externalWork.id === work.id)) return;
    const hand = { session, id: work.id };
    this.externalWork = hand;
    void this.advanceUntilApplied(hand, work.step);
  }

  // A new game drops the hand, so a loop left from the old game stops, even when the new one waits on the same work.
  private async advanceUntilApplied(hand: { session: DevSession; id: string }, step: string): Promise<void> {
    const failure = await this.advanceWhileInHand(hand).catch((err: unknown) => (err instanceof Error ? err.message : String(err)));
    if (this.externalWork === hand) this.externalWork = null;
    if (failure !== undefined && this.session === hand.session) {
      this.reportTableFailure(
        `Step '${step}' could not compute its result: ${failure}. The game waits on that step until the rules are fixed.`,
      );
    }
  }

  // The failure's message, or undefined once the work is applied, gone stale, or out of hand.
  private async advanceWhileInHand(hand: { session: DevSession; id: string }): Promise<string | undefined> {
    const { session, id } = hand;
    while (this.externalWork === hand && session.host.status?.external?.id === id) {
      const advanced = await session.host.advanceExternalWork(id);
      if (advanced.success) continue;
      return advanced.errorCode === ErrorCode.STALE_SUBMISSION ? undefined : advanced.error;
    }
    return undefined;
  }

  private reportTableFailure(message: string): void {
    console.error(`[boardsmith dev] ${message}`);
    for (const clientId of this.connected) this.send(clientId, { type: 'error', message });
  }

  private send(clientId: string, message: HostOutbound): void {
    this.opts.send(clientId, message);
  }

  private debugOn(): boolean {
    if (this.opts.debug === true) return true;
    const holders = new Set<string>();
    for (const info of this.seats.values()) if (info.clientId) holders.add(info.clientId);
    return holders.size <= 1;
  }

  private lobbyMessage(recipient: string): SeatsLobby {
    return {
      type: 'lobby',
      stage: 'seats',
      debug: this.debugOn(),
      phase: this.phase,
      seats: [...this.seats.values()].map(({ clientId, ...seat }) => ({
        ...seat,
        held: clientId !== null,
        mine: clientId === recipient,
        bot: this.phase === 'playing' && this.botSeats.some((b) => b.seat === seat.seat),
      })),
      minPlayers: this.opts.minPlayers,
      playerCount: this.opts.playerCount,
      gameOptions: this.appliedGameOptions,
      // A --seed or tutorial table already places the board, so its lobby offers none.
      scenarios: this.opts.seedSnapshot === undefined && this.opts.tutorial === undefined ? this.scenarioNames : [],
      scenario: this.scenario,
    };
  }

  private broadcastLobby(): void {
    if (this.initialLobby) return this.publishCheckIn(this.initialLobby);
    this.lobbyRoster = this.rosterKey();
    for (const clientId of this.connected) this.send(clientId, this.lobbyMessage(clientId));
  }
}
