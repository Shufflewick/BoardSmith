// Mirrors ShufflewickPub games/src/game-session.ts; change both together so dev and prod stay in lockstep.

import {
  SnapshotSessionHost,
  debuggingOffMessage,
  type ExecuteOpAdapter,
  type Op,
  type OpFailure,
  type OpResult,
  type OpResultFor,
  type SnapshotSessionAdapters,
  type PublishMeta,
  type SeatPush,
  type BotSeat,
  type SeatOp,
} from '../../session/index.js';
import { record, getEntries } from './log-capture.js';
import { pageText } from './socket-message.js';
import type { RunOutcome } from '../../engine/index.js';
import type { TutorialChoice } from '../../engine/tutorial/types.js';
import { ErrorCode, type WarningEntry } from '../../types/protocol.js';

function warningsOf(result: OpResult): readonly WarningEntry[] {
  return result.success && 'warnings' in result ? (result.warnings ?? []) : [];
}

type WireOp =
  | 'action'
  | 'resolve_choices'
  | 'selection_step'
  | 'cancel_action'
  | 'undo'
  | 'hint'
  | 'heatmap-toggle'
  | 'demo-start'
  | 'demo-stop'
  | 'demo-control'
  | 'debug:history'
  | 'debug:state-at'
  | 'debug:state-diff'
  | 'debug:action-traces'
  | 'debug:flow-state'
  | 'debug:custom-data'
  | 'debug:rewind'
  | 'debug:move-to-top'
  | 'debug:reorder-card'
  | 'debug:transfer-card'
  | 'debug:shuffle-deck'
  | 'debug:deck-view'
  | 'debug:deck-view-at'
  | 'debug:set-attribute'
  | 'debug:edit-options'
  | 'debug:save-state'
  | 'debug:load-state'
  | 'debug:logs';

export interface DevSessionOptions {
  playerCount: number;
  botSeats?: BotSeat[];
  teachingDisabled?: boolean;
  tutorial?: TutorialChoice;
  // Asked per request since who sits at the table can change mid-game; executeOp's hostOptions.debug must get the same answer.
  debug: () => boolean;
  executeOp: ExecuteOpAdapter;
  hostWork?: SnapshotSessionAdapters['hostWork'];
  persist?: SnapshotSessionAdapters['persist'];
  onBackgroundError?: (error: unknown) => void;
  observeChange?: (meta: PublishMeta) => void;
  postGameState: (push: SeatPush, meta: PublishMeta) => void;
  postServerResponse: (
    seat: number,
    requestId: string | null,
    result: Record<string, unknown>,
  ) => void;
}

export interface DevSession {
  readonly host: SnapshotSessionHost;
  start(): Promise<void>;
  handleServerRequest(
    seat: number,
    requestId: string | null,
    wireOp: string,
    payload: Record<string, unknown>,
  ): Promise<void>;
  viewForSeat(seat: number): unknown;
  meta(): { isComplete: boolean; winners: number[]; isDraw: boolean; outcome?: RunOutcome };
  dispose(): void;
}

// Not a session Op: handleServerRequest answers debug:logs from the ring buffer before host.handleOp would see it.
export interface DebugLogsMarker {
  type: 'debugLogs';
}

// Forwarded verbatim, never defaulted or repaired: a missing or malformed key cannot match, so the engine refuses it.
function clientBoundaryKey(payload: Record<string, unknown>): string {
  return payload.boundaryKey as string;
}

export function translateOp(
  wireOp: string,
  seat: number,
  payload: Record<string, unknown>,
): SeatOp | DebugLogsMarker | undefined {
  if (Object.hasOwn(DEBUG_WIRE_OPS, wireOp)) return DEBUG_WIRE_OPS[wireOp as keyof typeof DEBUG_WIRE_OPS](seat, payload);
  switch (wireOp) {
    case 'action':
      return {
        type: 'action',
        actionName: payload.actionName as string,
        player: seat,
        args: (payload.args as Record<string, unknown>) ?? {},
        boundaryKey: clientBoundaryKey(payload),
      };
    case 'resolve_choices':
      return {
        type: 'resolveChoices',
        actionName: payload.actionName as string,
        player: seat,
        selectionName: payload.selectionName as string,
        args: (payload.args as Record<string, unknown>) ?? {},
      };
    case 'selection_step':
      return {
        type: 'selectionStep',
        player: seat,
        selectionName: payload.selectionName as string,
        // A value the client left out arrives undefined, and executeOp refuses it (#594).
        value: payload.value as {} | null,
        actionName: payload.actionName as string | undefined,
        initialArgs: payload.initialArgs as Record<string, unknown> | undefined,
        boundaryKey: clientBoundaryKey(payload),
      };
    case 'cancel_action':
      return { type: 'cancelAction', player: seat };
    case 'undo':
      return { type: 'undo', player: seat };
    // A payload never names the seat, so no seat can ask for another's suggestions.
    case 'hint':
      return { type: 'hint', seat };
    case 'heatmap-toggle':
      return { type: 'heatmapToggle', seat, visible: payload.visible as boolean };
    case 'demo-start':
      return { type: 'demoStart', delay: payload.delay as number | undefined };
    case 'demo-stop':
      return { type: 'demoStop' };
    case 'demo-control':
      return {
        type: 'demoControl',
        control: payload.control as 'pause' | 'play' | 'step' | 'back',
        delay: payload.delay as number | undefined,
      };
    default:
      return undefined;
  }
}

const DEBUG_WIRE_OPS: Record<
  Extract<WireOp, `debug:${string}`>,
  (seat: number, payload: Record<string, unknown>) => SeatOp | DebugLogsMarker
> = {
  'debug:history': () => ({ type: 'debugHistory' }),
  // Always the connection's own seat (#481): a payload never names one, so no seat can ask for another's view.
  'debug:state-at': (seat, payload) => ({ type: 'debugStateAt', actionIndex: payload.actionIndex as number, player: seat }),
  'debug:state-diff': (seat, payload) => ({
    type: 'debugStateDiff',
    fromIndex: payload.fromIndex as number,
    toIndex: payload.toIndex as number,
    player: seat,
  }),
  'debug:action-traces': (seat) => ({ type: 'debugActionTraces', player: seat }),
  'debug:flow-state': (seat) => ({ type: 'debugFlowState', player: seat }),
  'debug:custom-data': (seat) => ({ type: 'debugCustomData', player: seat }),
  'debug:rewind': (_seat, payload) => ({ type: 'debugRewind', actionIndex: payload.actionIndex as number }),
  'debug:move-to-top': (_seat, payload) => ({ type: 'debugReorder', cardId: payload.cardId as number, targetIndex: 0 }),
  'debug:reorder-card': (_seat, payload) => ({
    type: 'debugReorder',
    cardId: payload.cardId as number,
    targetIndex: payload.targetIndex as number,
  }),
  'debug:transfer-card': (_seat, payload) => ({
    type: 'debugTransfer',
    cardId: payload.cardId as number,
    targetDeckId: payload.targetDeckId as number,
    position: (payload.position as 'first' | 'last') ?? 'first',
  }),
  'debug:shuffle-deck': (_seat, payload) => ({ type: 'debugShuffle', deckId: payload.deckId as number }),
  'debug:deck-view': () => ({ type: 'debugDeckView' }),
  'debug:deck-view-at': (_seat, payload) => ({ type: 'debugDeckViewAt', actionIndex: payload.actionIndex as number }),
  'debug:set-attribute': (_seat, payload) => ({
    type: 'debugSetAttribute',
    elementId: payload.elementId as number,
    attribute: payload.attribute as string,
    value: payload.value,
  }),
  'debug:edit-options': () => ({ type: 'debugEditOptions' }),
  'debug:save-state': () => ({ type: 'debugSaveState' }),
  'debug:load-state': (_seat, payload) => ({ type: 'debugLoadState', state: payload.state }),
  'debug:logs': () => ({ type: 'debugLogs' }),
};

type Reply = Record<string, unknown>;

function refusal(result: OpFailure): Reply {
  return { success: false, error: result.error, errorCode: result.errorCode };
}

function outcomeOnly(result: { success: boolean; error?: string }): Reply {
  return { success: result.success, error: result.error };
}

const SHAPERS: { [T in Op['type']]: (result: OpResultFor<T>) => Reply } = {
  start: outcomeOnly,
  action: (r) =>
    r.success
      ? {
          success: true,
          followUp: r.followUp,
          data: r.data,
          message: r.message,
        }
      : refusal(r),
  expireSeat: outcomeOnly,
  reoffer: outcomeOnly,
  resolveChoices: (r) =>
    r.success
      ? {
          success: true,
          choices: r.choices,
          validElements: r.validElements,
          multiSelect: r.multiSelect,
          orderedList: r.orderedList,
          optional: r.optional,
          warnings: r.warnings,
        }
      : refusal(r),
  selectionStep: (r) =>
    r.success
      ? {
          success: true,
          actionComplete: r.actionComplete,
          followUp: r.followUp,
          data: r.data,
          message: r.message,
        }
      : refusal(r),
  cancelAction: outcomeOnly,
  undo: outcomeOnly,
  exitTutorial: outcomeOnly,
  hint: outcomeOnly,
  heatmapToggle: outcomeOnly,
  botSuggest: outcomeOnly,
  botPosition: outcomeOnly,
  externalCheck: outcomeOnly,
  externalApply: outcomeOnly,
  externalAdvance: outcomeOnly,
  demoStart: outcomeOnly,
  demoStop: outcomeOnly,
  demoControl: outcomeOnly,
  convertSeatToBot: outcomeOnly,
  restoreEarlier: outcomeOnly,
  debugHistory: (r) =>
    r.success ? { success: true, actionHistory: r.actionHistory, actionHistoryBase: r.actionHistoryBase } : refusal(r),
  debugStateAt: (r) => (r.success ? { success: true, state: r.historicalState } : refusal(r)),
  debugStateDiff: (r) => (r.success ? { success: true, diff: r.diff } : refusal(r)),
  debugActionTraces: (r) =>
    r.success ? { success: true, traces: r.traces, flowContext: r.flowContext } : refusal(r),
  debugFlowState: (r) =>
    r.success
      ? { success: true, flowDebugInfo: r.flowDebugInfo, pendingAction: r.pendingAction }
      : refusal(r),
  debugCustomData: (r) => (r.success ? { success: true, customDebug: r.customDebug } : refusal(r)),
  debugRewind: outcomeOnly,
  debugReorder: outcomeOnly,
  debugTransfer: outcomeOnly,
  debugShuffle: outcomeOnly,
  debugSetAttribute: outcomeOnly,
  debugEditOptions: (r) => (r.success ? { success: true, editable: r.editable, seats: r.seats } : refusal(r)),
  debugSaveState: (r) => (r.success ? { success: true, state: r.state } : refusal(r)),
  debugLoadState: outcomeOnly,
  debugDeckView: (r) => (r.success ? { success: true, view: r.view } : refusal(r)),
  debugDeckViewAt: (r) => (r.success ? { success: true, view: r.view } : refusal(r)),
};

export function shapeResult<T extends Op['type']>(type: T, result: OpResultFor<T>): Reply {
  const shape: (result: OpResultFor<T>) => Reply = SHAPERS[type];
  return shape(result);
}

// The broadcast fires inside host.handleOp, so each response is posted after its game_state, as in production.
export function createDevSession(opts: DevSessionOptions): DevSession {
  let lastPlayerViews: unknown[] | null = null;
  let isComplete = false;
  let winners: number[] = [];
  let isDraw = false;
  let outcome: RunOutcome | undefined;

  const host = new SnapshotSessionHost({
    playerCount: opts.playerCount,
    teachingDisabled: opts.teachingDisabled,
    get debug() {
      return opts.debug();
    },
    executeOp: opts.executeOp,
    hostWork: opts.hostWork,
    persist: opts.persist,
    // The bot run a move wakes goes on after the move's reply (#698), so its failure reaches the ring buffer here.
    onBackgroundError: (error) => {
      record('error', error instanceof Error ? error.message : String(error), 'bot');
      opts.onBackgroundError?.(error);
    },
    record: (views, meta) => {
      lastPlayerViews = views.players;
      isComplete = meta.isComplete;
      winners = meta.winners;
      isDraw = meta.isDraw;
      outcome = meta.outcome;
      opts.observeChange?.(meta);
    },
    push: (changed, meta) => {
      // The dev host has no spectators: seat 0 has no iframe to post to.
      for (const push of changed) if (push.seat > 0) opts.postGameState(push, meta);
    },
  });

  host.setBotSeats(opts.botSeats ?? []);

  async function handleServerRequest(
    seat: number,
    requestId: string | null,
    wireOp: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const op = translateOp(wireOp, seat, payload);
    if (!op) {
      opts.postServerResponse(seat, requestId, {
        success: false,
        error: `Unknown server op: '${wireOp}'`,
        errorCode: ErrorCode.UNKNOWN_OP,
      });
      return;
    }
    if (op.type === 'debugLogs') {
      if (!opts.debug()) {
        opts.postServerResponse(seat, requestId, { success: false, error: debuggingOffMessage(wireOp) });
        return;
      }
      opts.postServerResponse(seat, requestId, { success: true, entries: getEntries() });
      return;
    }
    try {
      const result = await host.handleOp(seat, op);
      for (const w of warningsOf(result)) record('warning', w.message, wireOp);
      opts.postServerResponse(seat, requestId, shapeResult(op.type, result));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // Logs the message, not the error object, whose stack would leak into the log (#240).
      console.error(`[boardsmith dev] server_request '${wireOp}' failed: ${pageText(message)}`);
      record('error', message, wireOp);
      opts.postServerResponse(seat, requestId, { success: false, error: message });
    }
  }

  return {
    host,
    start: () => host.start(opts.tutorial === undefined ? {} : { tutorial: opts.tutorial }),
    handleServerRequest,
    viewForSeat: (seat: number) => lastPlayerViews?.[seat - 1],
    meta: () => ({ isComplete, winners, isDraw, ...(outcome !== undefined ? { outcome } : {}) }),
    dispose: () => host.dispose(),
  };
}
