// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { mountTutorialPage, type TutorialWorkerLike } from './course-page.js';
import type { TutorialWorkerCommand, TutorialWorkerMessage } from './worker.js';
import { TABLE_HOST_SOURCE, TABLE_PAGE_SOURCE, type TutorialLessonEntry } from '../../ui/tableProtocol.js';
import type { GameStateSnapshot } from '../../engine/utils/snapshot.js';

const COURSE: TutorialLessonEntry[] = [
  { id: 'basics', title: 'Your first move', chapter: 'Moving' },
  { id: 'capture', title: 'Capturing', chapter: 'Moving' },
  { id: 'endgame', title: 'Winning the game', chapter: 'Winning' },
];

type FakeWorker = TutorialWorkerLike & { sent: unknown[]; terminated: boolean; emit(message: TutorialWorkerMessage): void };

let workers: FakeWorker[];
let root: HTMLElement;
let hostFrame: HTMLIFrameElement;
let toHost: unknown[];

function fakeWorker(lessons: TutorialLessonEntry[] | null): FakeWorker {
  const worker: FakeWorker = {
    sent: [],
    terminated: false,
    onmessage: null,
    onerror: null,
    postMessage(message: TutorialWorkerCommand) {
      this.sent.push(message);
    },
    terminate() {
      this.terminated = true;
    },
    emit(message) {
      worker.onmessage?.(new MessageEvent('message', { data: message }));
    },
  };
  queueMicrotask(() => worker.emit({ type: 'tutorial-course', lessons }));
  return worker;
}

beforeEach(() => {
  document.body.replaceChildren();
  workers = [];
  toHost = [];
  root = document.createElement('main');
  hostFrame = document.createElement('iframe');
  document.body.append(root, hostFrame);
  vi.spyOn(hostFrame.contentWindow!, 'postMessage').mockImplementation((message: unknown) => void toHost.push(message));
});

async function mount(options: { lessons?: TutorialLessonEntry[] | null; search?: string; framed?: boolean } = {}) {
  const { lessons = COURSE, search = '', framed = true } = options;
  mountTutorialPage({
    root,
    window,
    search,
    host: framed ? hostFrame.contentWindow : null,
    createWorker: () => {
      const worker = fakeWorker(lessons);
      workers.push(worker);
      return worker;
    },
  });
  await settle();
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const current = () => workers.at(-1)!;
const frame = () => root.querySelector('iframe')!;
const button = (name: string | RegExp) => {
  const found = [...root.querySelectorAll('button')].find((b) => (typeof name === 'string' ? b.textContent === name : name.test(b.textContent ?? '')));
  if (found === undefined) throw new Error(`No button ${String(name)} among: ${[...root.querySelectorAll('button')].map((b) => b.textContent).join(' | ')}`);
  return found;
};
// A lesson's status, as its badge's class names it and its text says it.
const badge = (id: string) => {
  const shown = root.querySelector(`[data-lesson="${id}"] .tutorial-badge`);
  if (shown === null) return undefined;
  const kind = [...shown.classList].find((name) => name.startsWith('tutorial-badge--'))?.slice('tutorial-badge--'.length);
  return kind === shown.textContent?.toLowerCase() ? shown.textContent : `class ${kind} but text ${shown.textContent}`;
};
const primary = () => [...root.querySelectorAll('button.tutorial-primary')].map((b) => b.textContent);
const startCommand = () => current().sent.find((m) => (m as { type?: string }).type === 'tutorial-start');
const sentToHost = (type: string) => toHost.filter((m) => (m as { type?: string }).type === type);

function fromGame(type: 'game_ready' | 'game_over_shown', source: Window | null = frame().contentWindow) {
  const data = type === 'game_ready' ? { source: TABLE_PAGE_SOURCE, type, revealsGameOver: true } : { source: TABLE_PAGE_SOURCE, type };
  window.dispatchEvent(new MessageEvent('message', { data, origin: window.location.origin, source }));
}

function fromHost(data: Record<string, unknown>) {
  window.dispatchEvent(new MessageEvent('message', { data: { source: TABLE_HOST_SOURCE, ...data }, source: hostFrame.contentWindow }));
}

async function finishLesson(outcome: 'completed' | 'defeated') {
  current().emit({ type: 'tutorial-outcome', outcome });
  fromGame('game_over_shown');
  await settle();
}

describe('the browser tutorial page for a course of lessons (#1997)', () => {
  it('lists the lessons by chapter, recommends the first, and tells the host which lessons there are', async () => {
    await mount();

    expect([...root.querySelectorAll('h2')].map((h) => h.textContent)).toEqual(['Moving', 'Winning']);
    expect(badge('basics')).toBe('Recommended');
    expect(button('Start from the beginning')).toBeDefined();
    expect(sentToHost('tutorial_course')).toEqual([{ source: TABLE_PAGE_SOURCE, type: 'tutorial_course', lessons: COURSE, hostBar: true }]);
  });

  it('starts the lesson a link names, ahead of the progress the host restores', async () => {
    await mount({ search: '?lesson=endgame' });
    fromHost({ type: 'tutorial_progress', completed: ['basics'] });

    expect(startCommand()).toEqual({ type: 'tutorial-start', lesson: 'endgame' });
    expect(frame()).not.toBeNull();
    expect(sentToHost('tutorial_started')).toEqual([{ source: TABLE_PAGE_SOURCE, type: 'tutorial_started', attempt: 1, lesson: 'endgame' }]);
  });

  it('explains a lesson id the course lacks, and offers the list', async () => {
    await mount({ search: '?lesson=nope' });

    expect(root.querySelector('[role="alert"]')?.textContent).toContain("no lesson 'nope'");
    expect(button('Your first move')).toBeDefined();
    expect(workers.every((w) => w.terminated)).toBe(true);
  });

  it('shows a lesson\'s result only once its game has played back, tied to that attempt', async () => {
    await mount({ search: '?lesson=basics' });
    current().emit({ type: 'tutorial-outcome', outcome: 'completed' });
    await settle();

    expect(frame()).not.toBeNull();
    fromGame('game_over_shown');
    await settle();

    expect(root.querySelector('h1')?.textContent).toBe('Lesson complete');
    expect(sentToHost('tutorial_ended')).toEqual([{ source: TABLE_PAGE_SOURCE, type: 'tutorial_ended', attempt: 1, lesson: 'basics', outcome: 'completed' }]);
    expect(sentToHost('game_over_shown')).toEqual([]);
    expect(button('Next lesson: Capturing')).toBeDefined();
    expect(button('Retry')).toBeDefined();
    expect(button('All lessons')).toBeDefined();
  });

  it('tells a defeat and leaving apart from success, and earns no completion for either', async () => {
    await mount({ search: '?lesson=basics' });
    await finishLesson('defeated');
    expect(root.querySelector('h1')?.textContent).toBe('The game ended before the lesson did');

    button('Retry').click();
    await settle();
    button(/Leave lesson/).click();
    await settle();
    expect(root.querySelector('h1')?.textContent).toBe('You left the lesson');

    button('All lessons').click();
    expect(badge('basics')).not.toBe('Completed');
    expect(sentToHost('tutorial_ended').map((m) => (m as { outcome: string }).outcome)).toEqual(['defeated', 'exited']);
  });

  it('runs a retry in a fresh worker and frame, where nothing late from the replaced attempt can end it', async () => {
    await mount({ search: '?lesson=basics' });
    const first = current();
    const oldFrame = frame().contentWindow;
    await finishLesson('defeated');

    button('Retry').click();
    await settle();
    expect(first.terminated).toBe(true);
    expect(current()).not.toBe(first);

    first.emit({ type: 'tutorial-outcome', outcome: 'completed' });
    fromGame('game_over_shown', oldFrame);
    await settle();

    expect(frame()).not.toBeNull();
    expect(sentToHost('tutorial_started').map((m) => (m as { attempt: number }).attempt)).toEqual([1, 2]);
    expect(root.textContent).toContain('Attempt 2');
  });

  it('completes the course only when every lesson is done, in any order, and says so to the host once', async () => {
    await mount({ search: '?lesson=endgame' });
    await finishLesson('completed');
    expect(sentToHost('game_over_shown')).toEqual([]);

    button('All lessons').click();
    expect(badge('basics')).toBe('Recommended');
    expect(badge('endgame')).toBe('Completed');
    button(/^Continue/).click();
    await settle();
    expect(startCommand()).toEqual({ type: 'tutorial-start', lesson: 'basics' });
    await finishLesson('completed');
    button('Next lesson: Capturing').click();
    await settle();
    await finishLesson('completed');

    expect(root.textContent).toContain('You have finished every lesson');
    expect(sentToHost('game_over_shown')).toEqual([{ source: TABLE_PAGE_SOURCE, type: 'game_over_shown' }]);
  });

  it('marks the lessons the host restores as completed, recommends the earliest unfinished one, and starts the lesson the host selects', async () => {
    await mount();
    fromHost({ type: 'tutorial_progress', completed: ['basics', 'retired-lesson'] });

    expect(badge('basics')).toBe('Completed');
    expect(badge('capture')).toBe('Recommended');

    fromHost({ type: 'tutorial_select', lesson: 'endgame' });
    await settle();
    expect(startCommand()).toEqual({ type: 'tutorial-start', lesson: 'endgame' });
  });

  it('leads each view with one primary action: the lesson to play next, or a retry after a loss', async () => {
    await mount();
    expect(primary()).toEqual(['Start from the beginning']);

    fromHost({ type: 'tutorial_progress', completed: ['basics'] });
    expect(primary()).toEqual(['Continue: Capturing']);

    button('Continue: Capturing').click();
    await settle();
    expect(primary()).toEqual([]);
    await finishLesson('completed');
    expect(primary()).toEqual(['Next lesson: Winning the game']);

    button('Next lesson: Winning the game').click();
    await settle();
    await finishLesson('defeated');
    expect(primary()).toEqual(['Retry']);
    expect([...root.querySelectorAll('button')].filter((b) => !b.matches('.tutorial-primary, .tutorial-secondary'))).toEqual([]);
  });

  it('asks the host for a real game when the learner wants one, and offers none standalone', async () => {
    await mount({ search: '?lesson=basics' });
    await finishLesson('completed');
    button('Play a real game').click();
    expect(sentToHost('tutorial_play_requested')).toHaveLength(1);

    root.replaceChildren();
    await mount({ search: '?lesson=basics', framed: false });
    await finishLesson('completed');
    expect(() => button('Play a real game')).toThrow();
  });

  it('passes the game\'s game_ready up and the host\'s safe area down to the game', async () => {
    await mount({ search: '?lesson=basics' });
    const toGame = vi.spyOn(frame().contentWindow!, 'postMessage');
    fromGame('game_ready');
    fromHost({ type: 'safe_area', top: 10, right: 0, bottom: 20, left: 0 });

    expect(sentToHost('game_ready')).toHaveLength(1);
    expect(toGame).toHaveBeenCalledWith(expect.objectContaining({ type: 'safe_area', bottom: 20 }), window.location.origin);
    expect(current().sent).toContainEqual(expect.objectContaining({ type: 'game_ready' }));
  });
});

describe('the browser tutorial page keeps the host and the learner in step (#1997 review)', () => {
  it('counts a lesson the learner finished, even when they leave while its end is still showing', async () => {
    await mount({ search: '?lesson=basics' });
    current().emit({ type: 'tutorial-outcome', outcome: 'completed' });
    await settle();

    button('Leave lesson').click();

    expect(root.querySelector('h1')?.textContent).toBe('Lesson complete');
    expect(sentToHost('tutorial_ended')).toEqual([expect.objectContaining({ attempt: 1, outcome: 'completed' })]);
  });

  it('ends the running attempt for the host before it starts the lesson the host selects', async () => {
    await mount({ search: '?lesson=basics' });

    fromHost({ type: 'tutorial_select', lesson: 'capture' });
    await settle();

    expect(sentToHost('tutorial_ended')).toEqual([{ source: TABLE_PAGE_SOURCE, type: 'tutorial_ended', attempt: 1, lesson: 'basics', outcome: 'exited' }]);
    expect(sentToHost('tutorial_started').map((m) => (m as { attempt: number }).attempt)).toEqual([1, 2]);
  });

  it('shows a lesson that fails over the lesson list, so the learner can pick another', async () => {
    await mount({ search: '?lesson=basics' });

    current().emit({ type: 'tutorial-failed', message: 'The battle could not be computed.' });

    expect(root.querySelector('[role="alert"]')?.textContent).toBe('The battle could not be computed.');
    expect(button('Capturing')).toBeDefined();
    expect(sentToHost('tutorial_ended')).toEqual([expect.objectContaining({ attempt: 1, outcome: 'exited' })]);
  });

  it('offers a retry when a single tutorial fails', async () => {
    await mount({ lessons: null });

    current().emit({ type: 'tutorial-failed', message: 'The battle could not be computed.' });

    expect(root.querySelector('[role="alert"]')?.textContent).toBe('The battle could not be computed.');
    expect(button('Retry')).toBeDefined();
  });

  it('ignores safe area insets that are not pixel counts of 0 or more', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await mount({ search: '?lesson=basics' });
    const toGame = vi.spyOn(frame().contentWindow!, 'postMessage');

    fromHost({ type: 'safe_area', top: Number.NaN, right: -5, bottom: 0, left: 0 });

    expect(root.style.getPropertyValue('--safe-top')).toBe('');
    expect(toGame).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('top, right must each be a number'));
  });

  it('tells the host the tutorial is ready once, not once per attempt', async () => {
    await mount({ search: '?lesson=basics' });
    fromGame('game_ready');
    await finishLesson('defeated');
    button('Retry').click();
    await settle();

    fromGame('game_ready');

    expect(sentToHost('game_ready')).toHaveLength(1);
  });
});

describe('the browser tutorial page for a single tutorial (#1997)', () => {
  it('starts the tutorial at once and tells the host it is complete, as before', async () => {
    await mount({ lessons: null });
    expect(startCommand()).toEqual({ type: 'tutorial-start' });

    await finishLesson('completed');

    expect(root.querySelector('h1')?.textContent).toBe('Tutorial complete');
    expect(sentToHost('game_over_shown')).toHaveLength(1);
    expect(() => button('All lessons')).toThrow();
  });

  it('offers a retry after a defeat, and does not call it complete', async () => {
    await mount({ lessons: null });
    await finishLesson('defeated');

    expect(sentToHost('game_over_shown')).toEqual([]);
    expect(button('Retry')).toBeDefined();
  });
});

describe('the browser tutorial page saves and resumes a lesson part way through (#2025)', () => {
  const snapshot = { gameType: 'lesson', stands: 'part way' } as unknown as GameStateSnapshot;

  it('passes each snapshot of the running lesson to the host, naming the attempt and lesson it is from', async () => {
    await mount({ search: '?lesson=capture' });

    current().emit({ type: 'tutorial-snapshot', actionCount: 3, snapshot });

    expect(sentToHost('tutorial_snapshot')).toEqual([{ source: TABLE_PAGE_SOURCE, type: 'tutorial_snapshot', attempt: 1, lesson: 'capture', actionCount: 3, snapshot }]);
  });

  it('resumes the lesson the host names from the snapshot it saved, ending the attempt that was running', async () => {
    await mount({ search: '?lesson=basics' });

    fromHost({ type: 'tutorial_resume', lesson: 'capture', snapshot });
    await settle();

    expect(startCommand()).toEqual({ type: 'tutorial-start', lesson: 'capture', snapshot });
    expect(sentToHost('tutorial_ended')).toEqual([expect.objectContaining({ attempt: 1, lesson: 'basics', outcome: 'exited' })]);
    expect(sentToHost('tutorial_started').at(-1)).toEqual({ source: TABLE_PAGE_SOURCE, type: 'tutorial_started', attempt: 2, lesson: 'capture' });
  });

  it('resumes from the snapshot a host sends before the page knows its lessons, in the first game it plays', async () => {
    const mounting = mount({ lessons: null });
    fromHost({ type: 'tutorial_resume', snapshot });
    await mounting;

    expect(workers).toHaveLength(1);
    expect(startCommand()).toEqual({ type: 'tutorial-start', snapshot });
  });

  it('says a resume sent before the page knew its lessons named none, once it turns out to be a course', async () => {
    const mounting = mount({ search: '?lesson=basics' });
    fromHost({ type: 'tutorial_resume', snapshot });
    await mounting;

    expect(root.querySelector('[role="alert"]')?.textContent).toContain('without naming it');
    expect(workers.every((w) => w.terminated)).toBe(true);
  });

  it('starts a retry of a resumed lesson from the beginning', async () => {
    await mount({ lessons: null });
    fromHost({ type: 'tutorial_resume', snapshot });
    await settle();
    await finishLesson('defeated');

    button('Retry').click();
    await settle();

    expect(startCommand()).toEqual({ type: 'tutorial-start' });
  });

  it('names a lesson to resume that the course lacks, or none at all, and shows the list', async () => {
    await mount();

    fromHost({ type: 'tutorial_resume', lesson: 'nope', snapshot });

    expect(root.querySelector('[role="alert"]')?.textContent).toContain("no lesson 'nope'");
    expect(workers.every((w) => w.terminated)).toBe(true);

    fromHost({ type: 'tutorial_resume', snapshot });

    expect(root.querySelector('[role="alert"]')?.textContent).toContain('without naming it');
    expect(workers.every((w) => w.terminated)).toBe(true);
  });
});

describe('the browser tutorial page wears the host\'s theme and colour scheme (#2001)', () => {
  const html = document.documentElement;
  const init = (seat: number) => current().emit({ source: TABLE_HOST_SOURCE, type: 'init', seat });

  beforeEach(() => {
    html.removeAttribute('data-theme');
    html.removeAttribute('style');
  });

  it('paints the lesson list in the host\'s theme and scheme, and starts each game in them at the learner\'s seat', async () => {
    await mount();
    fromHost({ type: 'tutorial_theme', theme: { '--bsg-accent': '#123456' }, scheme: 'light' });

    expect(html.getAttribute('data-theme')).toBe('light');
    expect(html.style.getPropertyValue('--bsg-accent')).toBe('#123456');

    button('Start from the beginning').click();
    const toGame = vi.spyOn(frame().contentWindow!, 'postMessage');
    init(2);

    expect(toGame).toHaveBeenCalledWith(
      { source: TABLE_HOST_SOURCE, type: 'init', seat: 2, theme: { '--bsg-accent': '#123456' }, scheme: 'light' },
      window.location.origin,
    );
  });

  it('re-themes the running game at once, keeping its seat, and keeps the look for the next attempt', async () => {
    await mount({ search: '?lesson=basics' });
    init(1);
    const toGame = vi.spyOn(frame().contentWindow!, 'postMessage');

    fromHost({ type: 'tutorial_theme', scheme: 'dark' });

    expect(html.getAttribute('data-theme')).toBe('dark');
    expect(toGame).toHaveBeenCalledWith({ source: TABLE_HOST_SOURCE, type: 'init', seat: 1, scheme: 'dark' }, window.location.origin);

    await finishLesson('defeated');
    button('Retry').click();
    const retried = vi.spyOn(frame().contentWindow!, 'postMessage');
    init(1);

    expect(retried).toHaveBeenCalledWith({ source: TABLE_HOST_SOURCE, type: 'init', seat: 1, scheme: 'dark' }, window.location.origin);
  });

  it('keeps every token the host has sent, as the page does, so a later game wears the same theme as the page (#2001 review F1)', async () => {
    await mount({ search: '?lesson=basics' });
    fromHost({ type: 'tutorial_theme', theme: { '--bsg-accent': '#111111', '--bsg-bg': '#222222' } });
    fromHost({ type: 'tutorial_theme', theme: { '--bsg-accent': '#333333' } });
    await finishLesson('defeated');
    button('Retry').click();
    const toGame = vi.spyOn(frame().contentWindow!, 'postMessage');
    init(1);

    expect(html.style.getPropertyValue('--bsg-bg')).toBe('#222222');
    expect(toGame).toHaveBeenCalledWith(
      { source: TABLE_HOST_SOURCE, type: 'init', seat: 1, theme: { '--bsg-accent': '#333333', '--bsg-bg': '#222222' } },
      window.location.origin,
    );
  });

  it('ignores a scheme it does not know or a theme that is not a map of tokens, and says why', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await mount({ search: '?lesson=basics' });
    init(1);
    const toGame = vi.spyOn(frame().contentWindow!, 'postMessage');

    fromHost({ type: 'tutorial_theme', scheme: 'sepia' });
    fromHost({ type: 'tutorial_theme', theme: '--bsg-accent: red' });

    expect(html.hasAttribute('data-theme')).toBe(false);
    expect(toGame).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining("scheme must be 'light', 'dark' or 'auto'"));
    expect(error).toHaveBeenCalledWith(expect.stringContaining('theme must be an object of --bsg-* tokens'));
  });
});

describe('the browser tutorial page passes the host\'s bar down and its games\' bar actions up (#2083)', () => {
  const CHROME = { items: ['home', 'help', 'copy_lesson_link'], helpUrl: 'https://shufflewick.pub/games/hex', connection: 'good' };
  const gameSays = (data: Record<string, unknown>) =>
    window.dispatchEvent(new MessageEvent('message', { data: { source: TABLE_PAGE_SOURCE, ...data }, origin: window.location.origin, source: frame().contentWindow }));

  it('passes the host\'s bar to the running game, and to each later game once it is ready', async () => {
    await mount({ search: '?lesson=basics' });
    const toGame = vi.spyOn(frame().contentWindow!, 'postMessage');

    fromHost({ type: 'host_chrome', ...CHROME });

    expect(toGame).toHaveBeenCalledWith({ source: TABLE_HOST_SOURCE, type: 'host_chrome', ...CHROME }, window.location.origin);
    await finishLesson('defeated');
    button('Retry').click();
    const retried = vi.spyOn(frame().contentWindow!, 'postMessage');
    fromGame('game_ready');
    expect(retried).toHaveBeenCalledWith({ source: TABLE_HOST_SOURCE, type: 'host_chrome', ...CHROME }, window.location.origin);
  });

  it('sends a game no bar when the host has sent none, as when tutorial.html is opened on its own', async () => {
    await mount({ search: '?lesson=basics', framed: false });
    const toGame = vi.spyOn(frame().contentWindow!, 'postMessage');

    fromGame('game_ready');

    expect(toGame.mock.calls.map(([message]) => (message as { type: string }).type)).not.toContain('host_chrome');
  });

  it('keeps the bar it had when the host sends one it cannot read, and says why', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await mount({ search: '?lesson=basics' });
    fromHost({ type: 'host_chrome', ...CHROME });
    const toGame = vi.spyOn(frame().contentWindow!, 'postMessage');

    fromHost({ type: 'host_chrome', items: ['navigate'] });
    fromGame('game_ready');

    expect(error).toHaveBeenCalledWith(expect.stringContaining("The host's host_chrome message was ignored"));
    expect(toGame.mock.calls.filter(([message]) => (message as { type: string }).type === 'host_chrome')).toEqual([
      [{ source: TABLE_HOST_SOURCE, type: 'host_chrome', ...CHROME }, window.location.origin],
    ]);
  });

  it('passes a game\'s bar action up to the host, and says it draws the bar itself, since the lessons and results draw it too (#2085)', async () => {
    await mount({ search: '?lesson=basics' });

    gameSays({ type: 'game_ready', revealsGameOver: true, hostBar: true, extra: 'x' });
    gameSays({ type: 'host_action', action: 'copy_lesson_link' });

    expect(sentToHost('game_ready')).toEqual([{ source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true, hostBar: true }]);
    expect(sentToHost('host_action')).toEqual([{ source: TABLE_PAGE_SOURCE, type: 'host_action', action: 'copy_lesson_link' }]);
  });

  it('passes no action up that is not one of the host\'s, and says why', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await mount({ search: '?lesson=basics' });

    gameSays({ type: 'host_action', action: 'https://evil.example' });
    gameSays({ type: 'host_action', action: 'leave', url: 'https://evil.example' });

    expect(sentToHost('host_action')).toEqual([{ source: TABLE_PAGE_SOURCE, type: 'host_action', action: 'leave' }]);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('A host_action message was not passed to the host'));
  });
});

describe('the browser tutorial page draws the host\'s bar over its lessons and results (#2085)', () => {
  const hostBar = () => root.querySelector<HTMLElement>('nav.tutorial-host-bar');
  const hostItems = () => [...(hostBar()?.querySelectorAll('button, a') ?? [])].map((item) => item.getAttribute('aria-label') ?? item.textContent);

  it('draws no host items until the host offers some', async () => {
    await mount();
    expect(hostItems()).toEqual([]);
    expect(root.hasAttribute('data-bs-host-bar')).toBe(false);
  });

  it('lists the host\'s items over the lessons, redrawn as they change, and sends the one picked to the host', async () => {
    await mount();
    fromHost({ type: 'host_chrome', items: ['home', 'copy_lesson_link', 'leave'] });
    expect(hostItems()).toEqual(['Back to Shufflewick', 'Copy lesson link', 'Leave table']);
    expect(root.hasAttribute('data-bs-host-bar')).toBe(true);

    fromHost({ type: 'host_chrome', items: ['home', 'chat'], unread: { chat: 2 } });
    expect(hostItems()).toEqual(['Back to Shufflewick', 'Table chat, 2 unread']);
    hostBar()!.querySelector<HTMLButtonElement>('[aria-label="Table chat, 2 unread"]')!.click();
    expect(sentToHost('host_action')).toEqual([{ source: TABLE_PAGE_SOURCE, type: 'host_action', action: 'chat' }]);
  });

  it('opens Help at the host\'s helpUrl in a new tab instead of asking the host', async () => {
    await mount();
    fromHost({ type: 'host_chrome', items: ['help'], helpUrl: 'https://shufflewick.pub/games/hex' });
    const help = hostBar()!.querySelector('a')!;
    expect([help.textContent, help.href, help.target, help.rel]).toEqual(['Rules and tutorials', 'https://shufflewick.pub/games/hex', '_blank', 'noopener']);
  });

  it('shows the host\'s notice, its waiting update and its lost connection over the lessons, in the bar\'s own theme (#2085 review F1)', async () => {
    await mount();
    fromHost({ type: 'host_chrome', items: ['reload_update'], notice: 'Bots are taking their turns', connection: 'lost', theme: { '--bsg-surface': '#fff8e7' } });
    const bar = hostBar()!;
    expect(bar.hidden).toBe(false);
    expect([...bar.querySelectorAll('[role="status"] span')].map((line) => line.textContent)).toEqual([
      'Bots are taking their turns',
      'A new version of the game is ready.',
      'Your connection was lost. Reconnecting...',
    ]);
    expect(bar.style.getPropertyValue('--bsg-surface')).toBe('#fff8e7');
    button('Reload').click();
    expect(sentToHost('host_action')).toEqual([{ source: TABLE_PAGE_SOURCE, type: 'host_action', action: 'reload_update' }]);

    fromHost({ type: 'host_chrome', items: ['home'], connection: 'good' });
    expect(bar.querySelector('[role="status"]')).toBeNull();
    expect(bar.style.getPropertyValue('--bsg-surface')).toBe('');
  });

  it('leaves the bar to the game during a lesson, and draws it again over the result', async () => {
    await mount();
    fromHost({ type: 'host_chrome', items: ['home'] });
    button('Start from the beginning').click();
    expect(hostBar()).toBeNull();
    await finishLesson('defeated');
    expect(hostItems()).toEqual(['Back to Shufflewick']);
  });
});
