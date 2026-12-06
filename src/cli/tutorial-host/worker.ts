import { executeOp, type GameDefinitionLike, type PublishMeta, type SeatPush } from '../../session/index.js';
import { ErrorCode } from '../../types/protocol.js';
import { TABLE_HOST_SOURCE, TABLE_PAGE_SOURCE, type TableHostMessage } from '../../ui/tableProtocol.js';
import { mintSeed } from '../../utils/random.js';
import { createDevSession } from '../dev-host/bridge.js';

export type TutorialStartOptions = { playerCount: number } & Record<string, unknown>;

export type TutorialWorkerMessage = TableHostMessage | { type: 'tutorial-failed'; message: string };

export interface TutorialWorkerScope {
  postMessage(message: TutorialWorkerMessage): void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

// The page holds the whole game, seed and hidden cards included, so it may only play the lesson: no debug, hint or demo op.
const PLAY_OPS = new Set(['action', 'selection_step', 'resolve_choices', 'cancel_action', 'undo']);

// Runs one tutorial-mode game inside a browser worker; nothing it plays is recorded or leaves the page.
export function serveTutorial(definition: GameDefinitionLike, startOptions: TutorialStartOptions, scope: TutorialWorkerScope): void {
  const learnerSeat = definition.tutorial?.learnerSeat;
  if (learnerSeat === undefined) {
    scope.postMessage({ type: 'tutorial-failed', message: 'This game has no tutorial, so there is nothing to play here.' });
    return;
  }
  const { playerCount } = startOptions;
  const startGameOptions = { ...startOptions, seed: mintSeed() };
  const frame = (content: { view: unknown } | Omit<SeatPush, 'seat'>, meta: { winners: number[]; isDraw: boolean }) =>
    ({ source: TABLE_HOST_SOURCE, type: 'game_state', winners: meta.winners, isDraw: meta.isDraw, ...content }) as TableHostMessage;

  // A view before the page says it is ready would reach it before init names its seat.
  let pageReady = false;
  const session = createDevSession({
    playerCount,
    botSeats: Array.from({ length: playerCount }, (_, i) => ({ seat: i + 1 })).filter(({ seat }) => seat !== learnerSeat),
    tutorial: true,
    debug: () => false,
    executeOp: (snapshot, pendingState, op) =>
      executeOp(definition, op.type === 'start' ? startGameOptions : { playerCount }, snapshot, pendingState, op, { now: Date.now() }),
    postGameState: (push: SeatPush, meta: PublishMeta) => {
      if (!pageReady || push.seat !== learnerSeat) return;
      const { seat: _seat, ...content } = push;
      scope.postMessage(frame(content, meta));
    },
    postServerResponse: (_seat, requestId, result) => {
      if (requestId !== null) scope.postMessage({ source: TABLE_HOST_SOURCE, type: 'server_response', requestId, result });
    },
  });

  const started = session.start().then(
    () => true,
    (error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      scope.postMessage({ type: 'tutorial-failed', message: `The tutorial could not start: ${reason}` });
      return false;
    },
  );

  scope.onmessage = ({ data }) => {
    void started.then((ok) => {
      if (!ok || typeof data !== 'object' || data === null || (data as { source?: unknown }).source !== TABLE_PAGE_SOURCE) return;
      const message = data as { type?: unknown; requestId?: unknown; op?: unknown; payload?: unknown };
      if (message.type === 'game_ready' || message.type === 'request-state') {
        pageReady = true;
        scope.postMessage({ source: TABLE_HOST_SOURCE, type: 'init', seat: learnerSeat });
        scope.postMessage(frame({ view: session.viewForSeat(learnerSeat) }, session.meta()));
        return;
      }
      if (message.type !== 'server_request' || typeof message.requestId !== 'string' || typeof message.op !== 'string') return;
      if (!PLAY_OPS.has(message.op)) {
        scope.postMessage({
          source: TABLE_HOST_SOURCE,
          type: 'server_response',
          requestId: message.requestId,
          result: { success: false, error: `A tutorial in the browser only plays the lesson, so it does not offer '${message.op}'.`, errorCode: ErrorCode.UNKNOWN_OP },
        });
        return;
      }
      void session.handleServerRequest(learnerSeat, message.requestId, message.op, (message.payload ?? {}) as Record<string, unknown>);
    });
  };
}
