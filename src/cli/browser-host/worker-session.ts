import {
  executeOp,
  type ExecuteOpHostOptions,
  type GameDefinitionLike,
  type GameStatus,
  type PublishMeta,
  type SeatPush,
  type SnapshotHostState,
} from '../../session/index.js';
import { ErrorCode } from '../../types/protocol.js';
import { TABLE_HOST_SOURCE, TABLE_PAGE_SOURCE, type TableHostMessage, type TablePageMessage } from '../../ui/tableProtocol.js';
import type { RunOutcome, TutorialChoice } from '../../engine/index.js';
import type { GameStateSnapshot } from '../../engine/utils/snapshot.js';
import { isRecord } from '../../utils/is-record.js';
import { createDevSession, type DevSession } from '../dev-host/bridge.js';
import { ExternalWorkDriver } from '../dev-host/external-work-driver.js';

export type BrowserStartOptions = { playerCount: number } & Record<string, unknown>;

// The page holds the whole game, seed and hidden cards included, so it may only play: no debug, hint or demo op.
const PLAY_OPS = new Set(['action', 'selection_step', 'resolve_choices', 'cancel_action', 'undo']);

function isSnapshotShape(value: unknown): value is Record<string, unknown> & { gameOptions: Record<string, unknown> } {
  if (!isRecord(value) || !isRecord(value.gameOptions)) return false;
  if (!Array.isArray(value.actionHistory) || value.randomState === undefined) return false;
  return value.state !== undefined || value.actionCheckpoints !== undefined;
}

// Why a snapshot a host saved cannot resume a game of this type and table size; `kind` names what the page plays.
export function snapshotProblem(value: unknown, gameType: string, playerCount: number, kind: 'solo run' | 'tutorial'): string | undefined {
  if (!isSnapshotShape(value)) {
    return `That saved snapshot is missing required game state. Start a new ${kind} instead.`;
  }
  if (value.gameType !== gameType) {
    return `That snapshot is from ${JSON.stringify(value.gameType)}, not ${JSON.stringify(gameType)}.`;
  }
  if (value.gameOptions.playerCount !== playerCount) {
    return `That snapshot is from a ${String(value.gameOptions.playerCount)}-player game, not a ${playerCount}-player ${kind}.`;
  }
  return undefined;
}

type SavedState = Extract<SnapshotHostState, { snapshot: GameStateSnapshot }>;

// Hands `save` the game once per change worth keeping: a pick that only moves the learner's selection along is skipped.
export function snapshotSaver(save: (state: SavedState, actionCount: number) => void): (state: SnapshotHostState) => void {
  let lastSnapshot: GameStateSnapshot | undefined;
  let lastActionCount = -1;
  let lastBoundary: string | undefined;
  return (state) => {
    if (state.snapshot === null || state.snapshot === lastSnapshot) return;
    const actionCount = state.status.history.base + state.status.history.kept;
    const midSelection = Object.keys(state.pendingStates).length > 0 && !state.status.isComplete;
    if (midSelection && actionCount === lastActionCount && state.status.turnBoundary.key === lastBoundary) return;
    lastSnapshot = state.snapshot;
    lastActionCount = actionCount;
    lastBoundary = state.status.turnBoundary.key;
    save(state, actionCount);
  };
}

export interface BrowserSessionConfig {
  definition: GameDefinitionLike;
  startOptions: BrowserStartOptions;
  humanSeat: number;
  seed: string;
  seedSnapshot?: GameStateSnapshot;
  tutorial?: TutorialChoice;
  teachingDisabled?: boolean;
  label: string;
  // Why the game the start op made cannot be played here, such as a snapshot of the wrong kind of game.
  startRefusal: (status: GameStatus) => string | undefined;
  refuseOpMessage: (op: string) => string;
  postTableMessage: (message: TableHostMessage) => void;
  onFailed: (message: string) => void;
  onChange?: (session: DevSession, meta: PublishMeta) => void;
  onPersist?: (state: SnapshotHostState) => void;
}

export function startBrowserSession(config: BrowserSessionConfig): (message: TablePageMessage) => void {
  const { definition, startOptions, humanSeat, seed, seedSnapshot, tutorial, teachingDisabled, label } = config;
  const { playerCount } = startOptions;
  const startGameOptions = { ...startOptions, seed };
  const frame = (content: { view: unknown } | Omit<SeatPush, 'seat'>, meta: { winners: number[]; isDraw: boolean; outcome?: RunOutcome }) =>
    ({ source: TABLE_HOST_SOURCE, type: 'game_state', winners: meta.winners, isDraw: meta.isDraw, ...(meta.outcome !== undefined ? { outcome: meta.outcome } : {}), ...content }) as TableHostMessage;
  const externalWork = new ExternalWorkDriver((_host, message) => config.onFailed(message));

  // A view before the page says it is ready would reach it before init names its seat.
  let pageReady = false;
  const session = createDevSession({
    playerCount,
    botSeats: Array.from({ length: playerCount }, (_, i) => ({ seat: i + 1 })).filter(({ seat }) => seat !== humanSeat),
    tutorial,
    teachingDisabled,
    debug: () => false,
    executeOp: async (snapshot, pendingState, op) => {
      const hostOptions: ExecuteOpHostOptions = {
        now: Date.now(),
        ...(op.type === 'start' && seedSnapshot !== undefined ? { seedSnapshot } : {}),
      };
      const result = await executeOp(definition, op.type === 'start' ? startGameOptions : { playerCount }, snapshot, pendingState, op, hostOptions);
      const refusal = op.type === 'start' && result.success && 'status' in result ? config.startRefusal(result.status) : undefined;
      return refusal === undefined ? result : { success: false, error: refusal, category: 'protocol' };
    },
    observeChange: (meta) => {
      externalWork.observe(session.host);
      config.onChange?.(session, meta);
    },
    persist: config.onPersist,
    onBackgroundError: (error) => {
      config.onFailed(error instanceof Error ? error.message : String(error));
    },
    postGameState: (push: SeatPush, meta: PublishMeta) => {
      if (!pageReady || push.seat !== humanSeat) return;
      const { seat: _seat, ...content } = push;
      config.postTableMessage(frame(content, meta));
    },
    postServerResponse: (_seat, requestId, result) => {
      if (requestId !== null) config.postTableMessage({ source: TABLE_HOST_SOURCE, type: 'server_response', requestId, result });
    },
  });

  const started = session.start().then(
    () => {
      void session.host.runBotTurns().catch((error: unknown) => {
        config.onFailed(error instanceof Error ? error.message : String(error));
      });
      return true;
    },
    (error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      config.onFailed(`The ${label} could not start: ${reason}`);
      return false;
    },
  );

  const showSeat = (): void => {
    pageReady = true;
    config.postTableMessage({ source: TABLE_HOST_SOURCE, type: 'init', seat: humanSeat });
    config.postTableMessage(frame({ view: session.viewForSeat(humanSeat) }, session.meta()));
  };

  const serve = (requestId: string, op: string, payload: unknown): void => {
    if (PLAY_OPS.has(op)) {
      void session.handleServerRequest(humanSeat, requestId, op, (payload ?? {}) as Record<string, unknown>);
      return;
    }
    const error = config.refuseOpMessage(op);
    config.postTableMessage({ source: TABLE_HOST_SOURCE, type: 'server_response', requestId, result: { success: false, error, errorCode: ErrorCode.UNKNOWN_OP } });
  };

  return (message) => {
    void started.then((ok) => {
      if (!ok) return;
      if (message.type === 'server_request') serve(message.requestId, message.op, message.payload);
      else if (message.type === 'game_ready' || message.type === 'request-state') showSeat();
    });
  };
}

// Only the table page's own messages reach the table; anything else posted to the worker is ignored.
export function pageMessage(data: unknown): TablePageMessage | undefined {
  if (typeof data !== 'object' || data === null || (data as { source?: unknown }).source !== TABLE_PAGE_SOURCE) return undefined;
  const message = data as TablePageMessage;
  if (message.type !== 'server_request') return message;
  return typeof message.requestId === 'string' && typeof message.op === 'string' ? message : undefined;
}
