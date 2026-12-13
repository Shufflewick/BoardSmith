import { executeOp, type GameDefinitionLike, type PublishMeta, type SeatPush } from '../../session/index.js';
import { ErrorCode } from '../../types/protocol.js';
import { TABLE_HOST_SOURCE, TABLE_PAGE_SOURCE, type TableHostMessage, type TablePageMessage } from '../../ui/tableProtocol.js';
import { mintSeed } from '../../utils/random.js';
import { createDevSession } from '../dev-host/bridge.js';
import { tutorialProblem, tutorialToPlay } from '../../engine/tutorial/start.js';
import type { GameTutorial, TutorialChoice, TutorialDefinition } from '../../engine/tutorial/types.js';

export type TutorialStartOptions = { playerCount: number } & Record<string, unknown>;

export type TutorialLessonEntry = { id: string; title: string; chapter?: string };

export type TutorialWorkerMessage =
  | TableHostMessage
  | { type: 'tutorial-failed'; message: string }
  | { type: 'tutorial-lessons'; lessons: TutorialLessonEntry[] };

export interface TutorialWorkerScope {
  postMessage(message: TutorialWorkerMessage): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  // The page starts the worker at `tutorial-worker.js?lesson=<id>` to play one lesson of a course.
  location?: { search: string };
}

// The page holds the whole game, seed and hidden cards included, so it may only play the lesson: no debug, hint or demo op.
const PLAY_OPS = new Set(['action', 'selection_step', 'resolve_choices', 'cancel_action', 'undo']);

// Runs one tutorial-mode game inside a browser worker; nothing it plays is recorded or leaves the page.
// startOptions holds the table for each seat a learner may play, keyed by that seat.
export function serveTutorial(definition: GameDefinitionLike, startOptionsBySeat: Record<number, TutorialStartOptions>, scope: TutorialWorkerScope): void {
  const served = definition.tutorial === undefined
    ? { type: 'tutorial-failed' as const, message: 'This game has no tutorial, so there is nothing to play here.' }
    : lessonToServe(definition.tutorial, scope.location?.search ?? '');
  if ('type' in served) {
    scope.postMessage(served);
    return;
  }
  const { choice, lesson: { learnerSeat } } = served;
  const startOptions = startOptionsBySeat[learnerSeat];
  const { playerCount } = startOptions;
  const startGameOptions = { ...startOptions, seed: mintSeed() };
  const frame = (content: { view: unknown } | Omit<SeatPush, 'seat'>, meta: { winners: number[]; isDraw: boolean }) =>
    ({ source: TABLE_HOST_SOURCE, type: 'game_state', winners: meta.winners, isDraw: meta.isDraw, ...content }) as TableHostMessage;

  // A view before the page says it is ready would reach it before init names its seat.
  let pageReady = false;
  const session = createDevSession({
    playerCount,
    botSeats: Array.from({ length: playerCount }, (_, i) => ({ seat: i + 1 })).filter(({ seat }) => seat !== learnerSeat),
    tutorial: choice,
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

  const showSeat = (): void => {
    pageReady = true;
    scope.postMessage({ source: TABLE_HOST_SOURCE, type: 'init', seat: learnerSeat });
    scope.postMessage(frame({ view: session.viewForSeat(learnerSeat) }, session.meta()));
  };

  const serve = (requestId: string, op: string, payload: unknown): void => {
    if (PLAY_OPS.has(op)) {
      void session.handleServerRequest(learnerSeat, requestId, op, (payload ?? {}) as Record<string, unknown>);
      return;
    }
    const error = `A tutorial in the browser only plays the lesson, so it does not offer '${op}'.`;
    scope.postMessage({ source: TABLE_HOST_SOURCE, type: 'server_response', requestId, result: { success: false, error, errorCode: ErrorCode.UNKNOWN_OP } });
  };

  scope.onmessage = ({ data }) => {
    const message = pageMessage(data);
    if (message === undefined) return;
    void started.then((ok) => {
      if (!ok) return;
      if (message.type === 'server_request') serve(message.requestId, message.op, message.payload);
      else if (message.type === 'game_ready' || message.type === 'request-state') showSeat();
    });
  };
}

// A course with no lesson named is listed for the learner to pick from.
function lessonToServe(tutorial: GameTutorial, search: string): { choice: TutorialChoice; lesson: TutorialDefinition } | TutorialWorkerMessage {
  const lessonId = new URLSearchParams(search).get('lesson');
  if (lessonId === null && 'lessons' in tutorial) {
    const problem = tutorialProblem(tutorial);
    if (problem !== undefined) return { type: 'tutorial-failed', message: problem };
    return { type: 'tutorial-lessons', lessons: tutorial.lessons.map(({ id, title, chapter }) => ({ id, title, ...(chapter !== undefined && { chapter }) })) };
  }
  const choice: TutorialChoice = lessonId === null ? true : { lesson: lessonId };
  const chosen = tutorialToPlay(tutorial, choice);
  return typeof chosen === 'string' ? { type: 'tutorial-failed', message: chosen } : { choice, lesson: chosen.lesson };
}

// Only the table page's own messages reach the table; anything else posted to the worker is ignored.
function pageMessage(data: unknown): TablePageMessage | undefined {
  if (typeof data !== 'object' || data === null || (data as { source?: unknown }).source !== TABLE_PAGE_SOURCE) return undefined;
  const message = data as TablePageMessage;
  if (message.type !== 'server_request') return message;
  return typeof message.requestId === 'string' && typeof message.op === 'string' ? message : undefined;
}
