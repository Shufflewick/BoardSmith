import {
  executeOp,
  type ExecuteOpHostOptions,
  type GameDefinitionLike,
  type PublishMeta,
  type SeatPush,
  type SnapshotHostState,
} from '../../session/index.js';
import { ErrorCode } from '../../types/protocol.js';
import { TABLE_HOST_SOURCE, TABLE_PAGE_SOURCE, type TableHostMessage, type TablePageMessage } from '../../ui/tableProtocol.js';
import type { RunOutcome, TutorialChoice } from '../../engine/index.js';
import type { GameStateSnapshot } from '../../engine/utils/snapshot.js';
import { createDevSession, type DevSession } from '../dev-host/bridge.js';
import { ExternalWorkDriver } from '../dev-host/external-work-driver.js';

export type BrowserStartOptions = { playerCount: number } & Record<string, unknown>;

// The page holds the whole game, seed and hidden cards included, so it may only play: no debug, hint or demo op.
const PLAY_OPS = new Set(['action', 'selection_step', 'resolve_choices', 'cancel_action', 'undo']);

function isTutorialSnapshotStart(tutorial: TutorialChoice | undefined, opType: string, result: { success: boolean }): boolean {
  return tutorial === undefined && opType === 'start' && result.success && 'status' in result && (result as { status?: { tutorial?: unknown } }).status?.tutorial !== undefined;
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
      if (isTutorialSnapshotStart(tutorial, op.type, result)) {
        return { success: false, error: 'That snapshot is from a tutorial, not a solo game. Start a new solo run instead.', category: 'protocol' };
      }
      return result;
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
