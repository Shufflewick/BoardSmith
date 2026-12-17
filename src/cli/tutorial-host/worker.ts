import { executeOp, type GameDefinitionLike, type PublishMeta, type SeatPush } from '../../session/index.js';
import { ErrorCode } from '../../types/protocol.js';
import { TABLE_HOST_SOURCE, TABLE_PAGE_SOURCE, type TableHostMessage, type TablePageMessage, type TutorialEnding, type TutorialLessonEntry } from '../../ui/tableProtocol.js';
import { mintSeed } from '../../utils/random.js';
import { createDevSession } from '../dev-host/bridge.js';
import { ExternalWorkDriver } from '../dev-host/external-work-driver.js';
import { tutorialProblem, tutorialToPlay } from '../../engine/tutorial/start.js';
import type { RunOutcome } from '../../engine/index.js';
import type { TutorialChoice } from '../../engine/tutorial/types.js';

export type TutorialStartOptions = { playerCount: number } & Record<string, unknown>;

export type TutorialWorkerMessage =
  | TableHostMessage
  | { type: 'tutorial-failed'; message: string }
  // `lessons` is null for a single tutorial, which has none to list.
  | { type: 'tutorial-course'; lessons: TutorialLessonEntry[] | null }
  | { type: 'tutorial-outcome'; outcome: TutorialEnding };

// What the page sends the worker besides the table page's own messages: the one lesson this worker plays.
export type TutorialWorkerCommand = { type: 'tutorial-start'; lesson?: string };

export interface TutorialWorkerScope {
  postMessage(message: TutorialWorkerMessage): void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

// The page holds the whole game, seed and hidden cards included, so it may only play the lesson: no debug, hint or demo op.
const PLAY_OPS = new Set(['action', 'selection_step', 'resolve_choices', 'cancel_action', 'undo']);

// Lists the game's tutorial, then plays the one lesson the page starts; nothing it plays is recorded or leaves the page.
export function serveTutorial(definition: GameDefinitionLike, startOptionsBySeat: Record<number, TutorialStartOptions>, scope: TutorialWorkerScope): void {
  const { tutorial } = definition;
  const problem = tutorial === undefined ? 'This game has no tutorial, so there is nothing to play here.' : tutorialProblem(tutorial);
  if (tutorial === undefined || problem !== undefined) {
    scope.postMessage({ type: 'tutorial-failed', message: problem! });
    return;
  }
  scope.postMessage({
    type: 'tutorial-course',
    lessons: 'lessons' in tutorial ? tutorial.lessons.map(({ id, title, chapter }) => ({ id, title, ...(chapter !== undefined && { chapter }) })) : null,
  });

  let lesson: ((message: TablePageMessage) => void) | undefined;
  scope.onmessage = ({ data }) => {
    const command = data as Partial<TutorialWorkerCommand> | null;
    if (lesson === undefined && command?.type === 'tutorial-start') {
      const choice: TutorialChoice = typeof command.lesson === 'string' ? { lesson: command.lesson } : true;
      lesson = playLesson(definition, startOptionsBySeat, choice, scope);
      return;
    }
    const message = pageMessage(data);
    if (message !== undefined) lesson?.(message);
  };
}

// A worker plays one lesson: a retry starts a fresh worker, so nothing from an earlier attempt can reach the new one.
function playLesson(
  definition: GameDefinitionLike,
  startOptionsBySeat: Record<number, TutorialStartOptions>,
  choice: TutorialChoice,
  scope: TutorialWorkerScope,
): (message: TablePageMessage) => void {
  const chosen = tutorialToPlay(definition.tutorial!, choice);
  if (typeof chosen === 'string') {
    scope.postMessage({ type: 'tutorial-failed', message: chosen });
    return () => {};
  }
  const { learnerSeat } = chosen.lesson;
  const startOptions = startOptionsBySeat[learnerSeat];
  const { playerCount } = startOptions;
  const startGameOptions = { ...startOptions, seed: mintSeed() };
  const frame = (content: { view: unknown } | Omit<SeatPush, 'seat'>, meta: { winners: number[]; isDraw: boolean; outcome?: RunOutcome }) =>
    ({ source: TABLE_HOST_SOURCE, type: 'game_state', winners: meta.winners, isDraw: meta.isDraw, ...(meta.outcome !== undefined ? { outcome: meta.outcome } : {}), ...content }) as TableHostMessage;
  const externalWork = new ExternalWorkDriver((_host, message) => scope.postMessage({ type: 'tutorial-failed', message }));
  let ended = false;

  // A view before the page says it is ready would reach it before init names its seat.
  let pageReady = false;
  const session = createDevSession({
    playerCount,
    botSeats: Array.from({ length: playerCount }, (_, i) => ({ seat: i + 1 })).filter(({ seat }) => seat !== learnerSeat),
    tutorial: choice,
    debug: () => false,
    executeOp: (snapshot, pendingState, op) =>
      executeOp(definition, op.type === 'start' ? startGameOptions : { playerCount }, snapshot, pendingState, op, { now: Date.now() }),
    observeChange: () => {
      externalWork.observe(session.host);
      const outcome = session.host.status?.tutorial?.outcome;
      if (ended || outcome === undefined || outcome === 'running') return;
      ended = true;
      scope.postMessage({ type: 'tutorial-outcome', outcome });
    },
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

  return (message) => {
    void started.then((ok) => {
      if (!ok) return;
      if (message.type === 'server_request') serve(message.requestId, message.op, message.payload);
      else if (message.type === 'game_ready' || message.type === 'request-state') showSeat();
    });
  };
}

// Only the table page's own messages reach the table; anything else posted to the worker is ignored.
function pageMessage(data: unknown): TablePageMessage | undefined {
  if (typeof data !== 'object' || data === null || (data as { source?: unknown }).source !== TABLE_PAGE_SOURCE) return undefined;
  const message = data as TablePageMessage;
  if (message.type !== 'server_request') return message;
  return typeof message.requestId === 'string' && typeof message.op === 'string' ? message : undefined;
}
