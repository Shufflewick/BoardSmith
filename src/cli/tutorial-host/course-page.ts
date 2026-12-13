import {
  TABLE_HOST_SOURCE,
  TABLE_PAGE_SOURCE,
  type TableHostMessage,
  type TablePageMessage,
  type TutorialEnding,
  type TutorialHostMessage,
  type TutorialLessonEntry,
  type TutorialPageMessage,
} from '../../ui/tableProtocol.js';
import { readSafeAreaInsets, type SafeAreaInsets } from '../../ui/safe-area.js';
import type { TutorialWorkerCommand, TutorialWorkerMessage } from './worker.js';

const HEARTBEAT_MS = 3000;

export interface TutorialWorkerLike {
  postMessage(message: TutorialWorkerCommand | TablePageMessage): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<TutorialWorkerMessage>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
}

export interface TutorialPageEnv {
  root: HTMLElement;
  window: Window;
  search: string;
  // The page that frames tutorial.html, or null when it is opened on its own.
  host: Window | null;
  createWorker(): TutorialWorkerLike;
}

// One attempt at a lesson, in a worker and game frame of its own; `lesson` is null for a single tutorial.
type Attempt = {
  id: number;
  lesson: TutorialLessonEntry | null;
  worker: TutorialWorkerLike;
  frame: HTMLIFrameElement;
  outcome?: TutorialEnding;
  playedBack: boolean;
};

type Posted = { source?: unknown; type?: unknown } | null;

const ENDING_TITLES: Record<TutorialEnding, string> = {
  completed: 'Lesson complete',
  defeated: 'The game ended before the lesson did',
  exited: 'You left the lesson',
};

// The page a learner plays a game's tutorial on: it lists a course's lessons, plays each in a fresh game, and reports to the host that frames it.
export function mountTutorialPage(env: TutorialPageEnv): void {
  const { root, window, host } = env;
  const document = root.ownerDocument;
  let lessons: TutorialLessonEntry[] | null | undefined;
  let requested = new URLSearchParams(env.search).get('lesson');
  let completed = new Set<string>();
  let courseAnnounced = false;
  let attempts = 0;
  const tries = new Map<string, number>();
  let attempt: Attempt | null = null;
  let insets: SafeAreaInsets = { top: 0, right: 0, bottom: 0, left: 0 };
  let readyTold = false;

  const toHost = (message: TutorialPageMessage | TablePageMessage) => host?.postMessage(message, '*');
  const toGame = (message: TableHostMessage) => attempt?.frame.contentWindow?.postMessage(message, window.location.origin);
  const courseComplete = () => (lessons ?? []).every((lesson) => completed.has(lesson.id));
  const recommended = () => lessons?.find((lesson) => !completed.has(lesson.id));

  function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string): HTMLElementTagNameMap[K] {
    const made = document.createElement(tag);
    if (text !== undefined) made.textContent = text;
    return made;
  }

  function action(label: string, run: () => void): HTMLButtonElement {
    const made = element('button', label);
    made.type = 'button';
    made.addEventListener('click', run);
    return made;
  }

  function show(...children: HTMLElement[]): void {
    root.replaceChildren(...children);
    root.querySelector<HTMLElement>('h1')?.focus();
  }

  function heading(text: string): HTMLHeadingElement {
    const made = element('h1', text);
    made.tabIndex = -1;
    return made;
  }

  function fail(message: string): void {
    const failed = attempt;
    endAttempt();
    if (lessons) return showLessons(message);
    const notice = element('p', message);
    notice.setAttribute('role', 'alert');
    if (lessons === undefined || failed === null) return show(notice);
    const view = element('section');
    view.className = 'tutorial-view';
    view.append(notice, action('Retry', () => play(null)));
    show(view);
  }

  // Ends the running attempt, if any, and tells the host how it went; true when it finished the whole tutorial.
  function endAttempt(): boolean {
    const ended = attempt;
    if (ended === null) return false;
    attempt = null;
    ended.worker.terminate();
    const { lesson } = ended;
    const outcome = ended.outcome ?? 'exited';
    const wasComplete = lesson === null ? false : courseComplete();
    if (outcome === 'completed' && lesson !== null) completed.add(lesson.id);
    toHost({ source: TABLE_PAGE_SOURCE, type: 'tutorial_ended', attempt: ended.id, ...(lesson !== null && { lesson: lesson.id }), outcome });
    const finishedCourse = outcome === 'completed' && (lesson === null || (!wasComplete && courseComplete()));
    // A host takes game_over_shown from this page as the end of the whole tutorial, so one lesson's game never sends it.
    if (finishedCourse && !courseAnnounced) {
      courseAnnounced = true;
      toHost({ source: TABLE_PAGE_SOURCE, type: 'game_over_shown' });
    }
    return finishedCourse;
  }

  function showLessons(notice?: string): void {
    endAttempt();
    const view = element('section');
    view.className = 'tutorial-view';
    view.append(heading('Lessons'));
    if (notice !== undefined) {
      const alert = element('p', notice);
      alert.setAttribute('role', 'alert');
      view.append(alert);
    }
    const next = recommended();
    const start = element('p');
    start.className = 'tutorial-actions';
    start.append(action('Start from the beginning', () => play(lessons![0])));
    if (next !== undefined && completed.size > 0) start.append(action(`Continue: ${next.title}`, () => play(next)));
    view.append(start);
    if (next === undefined) view.append(element('p', 'You have finished every lesson.'));
    let list: HTMLOListElement | undefined;
    let chapter: string | undefined;
    for (const lesson of lessons!) {
      if (list === undefined || lesson.chapter !== chapter) {
        chapter = lesson.chapter;
        if (chapter !== undefined) view.append(element('h2', chapter));
        list = element('ol');
        view.append(list);
      }
      const item = element('li');
      item.dataset.lesson = lesson.id;
      item.append(action(lesson.title, () => play(lesson)));
      const status = completed.has(lesson.id) ? 'Completed' : lesson === next ? 'Recommended' : undefined;
      if (status !== undefined) item.append(' ', element('span', status));
      list.append(item);
    }
    show(view);
  }

  function lessonNamed(id: string): void {
    const lesson = lessons?.find((entry) => entry.id === id);
    if (lesson === undefined) showLessons(`This tutorial has no lesson '${id}'. Choose one of its lessons below.`);
    else play(lesson);
  }

  function play(lesson: TutorialLessonEntry | null, worker?: TutorialWorkerLike): void {
    endAttempt();
    const frame = element('iframe');
    frame.src = './index.html';
    frame.title = document.title;
    const tried = (tries.get(lesson?.id ?? '') ?? 0) + 1;
    tries.set(lesson?.id ?? '', tried);
    const current: Attempt = { id: ++attempts, lesson, worker: worker ?? env.createWorker(), frame, playedBack: false };
    attempt = current;
    current.worker.onmessage = ({ data }) => {
      if (attempt !== current) return;
      if (data.type === 'tutorial-failed') fail(data.message);
      else if (data.type === 'tutorial-outcome') {
        current.outcome = data.outcome;
        if (current.playedBack) finish(current);
      } else if (data.type !== 'tutorial-course') toGame(data);
    };
    current.worker.onerror = (event) => {
      if (attempt === current) fail(`The tutorial stopped: ${event.message}`);
    };
    current.worker.postMessage({ type: 'tutorial-start', ...(lesson !== null && { lesson: lesson.id }) });

    const bar = element('header');
    bar.className = 'tutorial-bar';
    const where = lesson === null ? 'Tutorial' : [lesson.chapter, lesson.title].filter((part) => part !== undefined).join(': ');
    bar.append(element('span', `${where}. Attempt ${tried}`), action(lesson === null ? 'Leave tutorial' : 'Leave lesson', () => finish(current)));
    root.replaceChildren(bar, frame);
    toHost({ source: TABLE_PAGE_SOURCE, type: 'tutorial_started', attempt: current.id, ...(lesson !== null && { lesson: lesson.id }) });
  }

  // Leaving once the lesson is won still counts it: the worker has said how it ended, and only the reveal was left.
  function finish(ended: Attempt): void {
    if (attempt !== ended) return;
    const { lesson } = ended;
    const outcome = ended.outcome ?? 'exited';
    const finishedCourse = endAttempt();

    const view = element('section');
    view.className = 'tutorial-view';
    view.append(heading(lesson === null && outcome === 'completed' ? 'Tutorial complete' : ENDING_TITLES[outcome]));
    if (lesson !== null) view.append(element('p', lesson.title));
    if (lesson !== null && finishedCourse) view.append(element('p', 'You have finished every lesson.'));
    const actions = element('p');
    actions.className = 'tutorial-actions';
    actions.append(action('Retry', () => play(lesson)));
    const next = lesson === null ? undefined : lessons![lessons!.indexOf(lesson) + 1];
    if (next !== undefined) actions.append(action(`Next lesson: ${next.title}`, () => play(next)));
    if (lesson !== null) actions.append(action('All lessons', () => showLessons()));
    if (host !== null) actions.append(action('Play a real game', () => toHost({ source: TABLE_PAGE_SOURCE, type: 'tutorial_play_requested' })));
    view.append(actions);
    show(view);
  }

  function fromGame(message: TablePageMessage): void {
    const current = attempt!;
    current.worker.postMessage(message);
    if (message.type === 'game_ready') {
      toGame({ source: TABLE_HOST_SOURCE, type: 'heartbeat' });
      toGame({ source: TABLE_HOST_SOURCE, type: 'safe_area', ...insets, top: 0 });
      // The host hears the tutorial is ready once; each attempt's game is this page's business.
      if (!readyTold) toHost(message);
      readyTold = true;
    } else if (message.type === 'game_over_shown') {
      current.playedBack = true;
      if (current.outcome !== undefined) finish(current);
    }
  }

  function fromHost(message: Partial<TutorialHostMessage | TableHostMessage>): void {
    if (message.type === 'safe_area') {
      const read = readSafeAreaInsets(message);
      if (typeof read === 'string') return console.error(read);
      insets = read;
      // The page's own bar takes the top edge, so the game below it is clear of the host there.
      for (const [side, inset] of Object.entries(insets)) root.style.setProperty(`--safe-${side}`, `${inset}px`);
      toGame({ source: TABLE_HOST_SOURCE, type: 'safe_area', ...insets, top: 0 });
    } else if (message.type === 'tutorial_progress' && Array.isArray(message.completed)) {
      completed = new Set(message.completed.filter((id): id is string => typeof id === 'string'));
      if (lessons && attempt === null && root.querySelector('[data-lesson]') !== null) showLessons();
    } else if (message.type === 'tutorial_select' && typeof message.lesson === 'string') {
      requested = message.lesson;
      if (lessons) lessonNamed(message.lesson);
    }
  }

  window.addEventListener('message', (event: MessageEvent<Posted>) => {
    const { data } = event;
    if (attempt !== null && event.source === attempt.frame.contentWindow && event.origin === window.location.origin && data?.source === TABLE_PAGE_SOURCE) {
      fromGame(data as TablePageMessage);
    } else if (host !== null && event.source === host && data?.source === TABLE_HOST_SOURCE) {
      fromHost(data as Partial<TutorialHostMessage | TableHostMessage>);
    }
  });

  // The first worker says what the tutorial is; a single tutorial, or the lesson asked for, plays in it.
  const first = env.createWorker();
  first.onerror = (event) => fail(`The tutorial stopped: ${event.message}`);
  first.onmessage = ({ data }) => {
    if (data.type === 'tutorial-failed') {
      first.terminate();
      fail(data.message);
      return;
    }
    if (data.type !== 'tutorial-course') return;
    lessons = data.lessons;
    if (lessons === null) return play(null, first);
    toHost({ source: TABLE_PAGE_SOURCE, type: 'tutorial_course', lessons });
    const lesson = requested === null ? undefined : lessons.find((entry) => entry.id === requested);
    if (lesson !== undefined) return play(lesson, first);
    first.terminate();
    if (requested === null) showLessons();
    else lessonNamed(requested);
  };

  window.setInterval(() => toGame({ source: TABLE_HOST_SOURCE, type: 'heartbeat' }), HEARTBEAT_MS);
}
