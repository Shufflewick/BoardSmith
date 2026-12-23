import type { GameRules } from '../moves.js';
import type { Json } from '../state.js';
import { createLesson } from '../tutorial.js';
import type { FramePageMessage } from './frame.js';

type Lesson = ReturnType<typeof createLesson<unknown, unknown>>;
type Shown = ReturnType<Lesson['shown']>;
type Request = Extract<FramePageMessage, { type: 'server_request' }> extends infer R ? (R extends unknown ? Omit<R, 'source' | 'type'> : never) : never;

/** What the tutorial page sends a lesson's worker: the lesson to start, once, then the table page's requests. */
export type ToLesson = { readonly type: 'start'; readonly lesson: string } | ({ readonly type: 'request' } & Request);

/** What a lesson's worker sends the tutorial page: the view after a start, move or undo, why the lesson cannot go on, and each request's answer. */
export type FromLesson =
  | { readonly type: 'shown'; readonly shown: Shown; readonly events?: readonly Json[] }
  | { readonly type: 'broke'; readonly reason: string }
  | { readonly type: 'answer'; readonly requestId: string; readonly result: { readonly ok: true; readonly next?: unknown } | { readonly ok: false; readonly reason: string } };

/** The worker's side of the page's channel to it; a browser worker's own global scope is one. */
export interface LessonPort {
  postMessage(message: FromLesson): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<ToLesson>) => void): void;
}

export const lessonBroke = (error: unknown): string => `This lesson cannot go on: ${(error as Error).message}`;

function answer(lesson: Lesson, request: Request, send: (message: FromLesson) => void): void {
  const { requestId } = request;
  if (request.op === 'nextPick') {
    send({ type: 'answer', requestId, result: lesson.nextPick(request.payload) });
    return;
  }
  const done = request.op === 'undo' ? lesson.undo(request.payload) : lesson.play(request.payload);
  if (done.ok) send({ type: 'shown', shown: lesson.shown(), ...('events' in done && { events: done.events as readonly Json[] }) });
  send({ type: 'answer', requestId, result: done.ok ? { ok: true } : done });
}

// A lesson's rules, its work and its bot run here, apart from the page, so the page still answers while the bot searches.
export function serveLesson(game: GameRules<unknown>, port: LessonPort): void {
  let lesson: Lesson | null = null;
  const send = (message: FromLesson): void => {
    port.postMessage(message);
  };
  port.addEventListener('message', ({ data }) => {
    try {
      if (data.type === 'start') {
        lesson = createLesson(game, data.lesson);
        send({ type: 'shown', shown: lesson.shown() });
        return;
      }
      if (lesson === null) throw new Error('the tutorial page asked the lesson for a move before it had started.');
      answer(lesson, data, send);
    } catch (error) {
      const reason = lessonBroke(error);
      send({ type: 'broke', reason });
      if (data.type === 'request') send({ type: 'answer', requestId: data.requestId, result: { ok: false, reason } });
    }
  });
}
