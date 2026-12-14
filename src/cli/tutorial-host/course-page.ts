import {
  TABLE_HOST_SOURCE,
  TABLE_PAGE_SOURCE,
  type TableHostMessage,
  type TableHostMessageOf,
  type TableLook,
  type TablePageMessage,
  type TutorialEnding,
  type TutorialHostMessage,
  type TutorialLessonEntry,
  type TutorialPageMessage,
  type Unchecked,
} from '../../ui/tableProtocol.js';
import { applyTheme } from '../../ui/theme.js';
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
  // The seat the worker gave this attempt's game, resent with each change of look.
  init?: TableHostMessageOf<'init'>;
  outcome?: TutorialEnding;
  playedBack: boolean;
};

type Posted = { source?: unknown; type?: unknown } | null;

const ENDING_TITLES: Record<TutorialEnding, string> = {
  completed: 'Lesson complete',
  defeated: 'The game ended before the lesson did',
  exited: 'You left the lesson',
};

// The lesson a message names: none for a single tutorial.
const lessonField = (lesson: TutorialLessonEntry | null) => (lesson === null ? {} : { lesson: lesson.id });

const SCHEMES: readonly unknown[] = ['light', 'dark', 'auto'] satisfies TableLook['scheme'][];

// The look a host's tutorial_theme message carries, or why the page ignores it.
function readLook({ theme, scheme }: Unchecked<TableLook>): TableLook | string {
  const ignored = "[boardsmith] The host's tutorial_theme message was ignored, so the page keeps the look it had: ";
  if (scheme !== undefined && !SCHEMES.includes(scheme)) return `${ignored}scheme must be 'light', 'dark' or 'auto', not ${JSON.stringify(scheme)}.`;
  if (theme !== undefined && (typeof theme !== 'object' || theme === null || Array.isArray(theme))) {
    return `${ignored}theme must be an object of --bsg-* tokens, e.g. { '--bsg-accent': '#00d9ff' }.`;
  }
  return { ...(theme !== undefined && { theme: theme as Record<string, string> }), ...(scheme !== undefined && { scheme: scheme as TableLook['scheme'] }) };
}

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
  let look: TableLook = {};

  const toHost = (message: TutorialPageMessage | TablePageMessage) => host?.postMessage(message, '*');
  const toGame = (message: TableHostMessage) => attempt?.frame.contentWindow?.postMessage(message, window.location.origin);
  const courseComplete = () => (lessons ?? []).every((lesson) => completed.has(lesson.id));
  const recommended = () => lessons?.find((lesson) => !completed.has(lesson.id));

  function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string): HTMLElementTagNameMap[K] {
    const made = document.createElement(tag);
    if (text !== undefined) made.textContent = text;
    return made;
  }

  // A view leads with at most one primary action: what the learner most likely does next.
  function action(label: string, kind: 'primary' | 'secondary', run: () => void): HTMLButtonElement {
    const made = element('button', label);
    made.type = 'button';
    made.className = `tutorial-${kind}`;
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
    const view = element('section');
    view.className = 'tutorial-view';
    view.append(notice);
    if (lessons !== undefined && failed !== null) view.append(action('Retry', 'primary', () => play(null)));
    show(view);
  }

  // Ends the running attempt, if any, and tells the host how it went; true when it finished the whole tutorial.
  function endAttempt(): boolean {
    const ended = attempt;
    if (ended === null) return false;
    attempt = null;
    ended.worker.terminate();
    const outcome = ended.outcome ?? 'exited';
    toHost({ source: TABLE_PAGE_SOURCE, type: 'tutorial_ended', attempt: ended.id, ...lessonField(ended.lesson), outcome });
    return outcome === 'completed' && earn(ended.lesson);
  }

  // Counts a completed lesson; true when that finished the whole tutorial.
  function earn(lesson: TutorialLessonEntry | null): boolean {
    const wasComplete = lesson !== null && courseComplete();
    if (lesson !== null) completed.add(lesson.id);
    const finished = !wasComplete && courseComplete();
    // A host takes game_over_shown from this page as the end of the whole tutorial, so one lesson's game never sends it.
    if (finished && !courseAnnounced) {
      courseAnnounced = true;
      toHost({ source: TABLE_PAGE_SOURCE, type: 'game_over_shown' });
    }
    return finished;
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
    const resuming = next !== undefined && completed.size > 0;
    if (resuming) start.append(action(`Continue: ${next.title}`, 'primary', () => play(next)));
    start.append(action('Start from the beginning', resuming ? 'secondary' : 'primary', () => play(lessons![0])));
    view.append(start);
    if (next === undefined) view.append(element('p', 'You have finished every lesson.'));
    appendChapters(view, next);
    show(view);
  }

  // A chapter's lessons sit next to each other in the course, so a new chapter starts a new list.
  function appendChapters(view: HTMLElement, next: TutorialLessonEntry | undefined): void {
    let list: HTMLOListElement | undefined;
    for (const [index, lesson] of lessons!.entries()) {
      if (list === undefined || lesson.chapter !== lessons![index - 1].chapter) {
        if (lesson.chapter !== undefined) view.append(element('h2', lesson.chapter));
        list = element('ol');
        view.append(list);
      }
      list.append(lessonItem(lesson, next));
    }
  }

  function lessonItem(lesson: TutorialLessonEntry, next: TutorialLessonEntry | undefined): HTMLLIElement {
    const item = element('li');
    item.dataset.lesson = lesson.id;
    item.append(action(lesson.title, 'secondary', () => play(lesson)));
    const status = completed.has(lesson.id) ? 'completed' : lesson === next ? 'recommended' : undefined;
    if (status === undefined) return item;
    const badge = element('span', status === 'completed' ? 'Completed' : 'Recommended');
    badge.className = `tutorial-badge tutorial-badge--${status}`;
    item.append(' ', badge);
    return item;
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
    listen(current);
    current.worker.postMessage({ type: 'tutorial-start', ...lessonField(lesson) });
    root.replaceChildren(lessonBar(current, tried), frame);
    toHost({ source: TABLE_PAGE_SOURCE, type: 'tutorial_started', attempt: current.id, ...lessonField(lesson) });
  }

  // Only the running attempt's worker is heard, so nothing late from a replaced one reaches the page.
  function listen(current: Attempt): void {
    current.worker.onmessage = ({ data }) => {
      if (attempt !== current) return;
      if (data.type === 'tutorial-failed') fail(data.message);
      else if (data.type === 'tutorial-outcome') {
        current.outcome = data.outcome;
        if (current.playedBack) finish(current);
      } else if (data.type === 'init') {
        current.init = data;
        toGame({ ...data, ...look });
      } else if (data.type !== 'tutorial-course') toGame(data);
    };
    current.worker.onerror = (event) => {
      if (attempt === current) fail(`The tutorial stopped: ${event.message}`);
    };
  }

  function lessonBar(current: Attempt, tried: number): HTMLElement {
    const { lesson } = current;
    const bar = element('header');
    bar.className = 'tutorial-bar';
    const where = lesson === null ? 'Tutorial' : [lesson.chapter, lesson.title].filter((part) => part !== undefined).join(': ');
    bar.append(element('span', `${where}. Attempt ${tried}`), action(lesson === null ? 'Leave tutorial' : 'Leave lesson', 'secondary', () => finish(current)));
    return bar;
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
    view.append(resultActions(lesson, outcome));
    show(view);
  }

  // After a win the primary action moves on, to the next lesson or else to a real game when a host offers one; after anything else it is a retry.
  function resultActions(lesson: TutorialLessonEntry | null, outcome: TutorialEnding): HTMLElement {
    const actions = element('p');
    actions.className = 'tutorial-actions';
    const next = lesson === null ? undefined : lessons![lessons!.indexOf(lesson) + 1];
    const lead = outcome !== 'completed' ? 'retry' : next !== undefined ? 'next' : 'real game';
    const kind = (offer: typeof lead) => (offer === lead ? 'primary' : 'secondary');
    if (next !== undefined) actions.append(action(`Next lesson: ${next.title}`, kind('next'), () => play(next)));
    actions.append(action('Retry', kind('retry'), () => play(lesson)));
    if (lesson !== null) actions.append(action('All lessons', 'secondary', () => showLessons()));
    if (host !== null) actions.append(action('Play a real game', kind('real game'), () => toHost({ source: TABLE_PAGE_SOURCE, type: 'tutorial_play_requested' })));
    return actions;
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
    if (message.type === 'safe_area') takeInsets(message);
    else if (message.type === 'tutorial_theme') takeLook(message);
    else if (message.type === 'tutorial_progress' && Array.isArray(message.completed)) takeProgress(message.completed);
    else if (message.type === 'tutorial_select' && typeof message.lesson === 'string') {
      requested = message.lesson;
      if (lessons) lessonNamed(message.lesson);
    }
  }

  function takeInsets(message: Partial<TableHostMessage>): void {
    const read = readSafeAreaInsets(message);
    if (typeof read === 'string') return console.error(read);
    insets = read;
    // The page's own bar takes the top edge, so the game below it is clear of the host there.
    for (const [side, inset] of Object.entries(insets)) root.style.setProperty(`--safe-${side}`, `${inset}px`);
    toGame({ source: TABLE_HOST_SOURCE, type: 'safe_area', ...insets, top: 0 });
  }

  // The lesson list shows before any game, so the page wears the look itself and hands it to every game it starts.
  function takeLook(message: Unchecked<TableLook>): void {
    const read = readLook(message);
    if (typeof read === 'string') return console.error(read);
    // applyTheme never removes a token, so the games get every token the page holds.
    const theme = { ...look.theme, ...read.theme };
    look = { ...look, ...read, ...(Object.keys(theme).length > 0 && { theme }) };
    applyTheme(read.theme, { scheme: read.scheme });
    if (attempt?.init !== undefined) toGame({ ...attempt.init, ...look });
  }

  function takeProgress(ids: unknown[]): void {
    completed = new Set(ids.filter((id): id is string => typeof id === 'string'));
    if (lessons && attempt === null && root.querySelector('[data-lesson]') !== null) showLessons();
  }

  const isFromGame = (event: MessageEvent<Posted>) =>
    attempt !== null && event.source === attempt.frame.contentWindow && event.origin === window.location.origin && event.data?.source === TABLE_PAGE_SOURCE;
  const isFromHost = (event: MessageEvent<Posted>) => host !== null && event.source === host && event.data?.source === TABLE_HOST_SOURCE;

  window.addEventListener('message', (event: MessageEvent<Posted>) => {
    if (isFromGame(event)) fromGame(event.data as TablePageMessage);
    else if (isFromHost(event)) fromHost(event.data as Partial<TutorialHostMessage | TableHostMessage>);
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
