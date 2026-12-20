// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { mountSoloPage, type SoloWorkerLike } from './solo-page.js';
import type { SoloWorkerCommand, SoloWorkerMessage } from './worker.js';
import { TABLE_HOST_SOURCE, TABLE_PAGE_SOURCE } from '../../ui/tableProtocol.js';
import type { GameStateSnapshot } from '../../engine/utils/snapshot.js';

type FakeWorker = SoloWorkerLike & { sent: unknown[]; terminated: boolean; emit(message: SoloWorkerMessage): void };

let workers: FakeWorker[];
let root: HTMLElement;
let hostFrame: HTMLIFrameElement;
let toHost: unknown[];

function fakeWorker(): FakeWorker {
  const worker: FakeWorker = {
    sent: [],
    terminated: false,
    onmessage: null,
    onerror: null,
    postMessage(message: SoloWorkerCommand) {
      this.sent.push(message);
    },
    terminate() {
      this.terminated = true;
    },
    emit(message) {
      worker.onmessage?.(new MessageEvent('message', { data: message }));
    },
  };
  return worker;
}

beforeEach(() => {
  document.body.replaceChildren();
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.removeAttribute('style');
  workers = [];
  toHost = [];
  root = document.createElement('main');
  hostFrame = document.createElement('iframe');
  document.body.append(root, hostFrame);
  vi.spyOn(hostFrame.contentWindow!, 'postMessage').mockImplementation((message: unknown) => void toHost.push(message));
});

function mount(options: { search?: string; framed?: boolean } = {}) {
  const { search = '', framed = true } = options;
  mountSoloPage({
    root,
    window,
    search,
    host: framed ? hostFrame.contentWindow : null,
    createWorker: () => {
      const worker = fakeWorker();
      workers.push(worker);
      return worker;
    },
  });
}

const current = () => workers.at(-1)!;
const frame = () => root.querySelector('iframe')!;
const sentToHost = (type: string) => toHost.filter((m) => (m as { type?: string }).type === type);

function fromGame(type: 'game_ready' | 'game_over_shown' | 'help_requested', source: Window | null = frame().contentWindow) {
  const data = type === 'game_ready' ? { source: TABLE_PAGE_SOURCE, type, revealsGameOver: true } : { source: TABLE_PAGE_SOURCE, type };
  window.dispatchEvent(new MessageEvent('message', { data, origin: window.location.origin, source }));
}

function fromHost(data: Record<string, unknown>) {
  window.dispatchEvent(new MessageEvent('message', { data: { source: TABLE_HOST_SOURCE, ...data }, source: hostFrame.contentWindow }));
}

const FAKE_SNAPSHOT = { version: 1, gameType: 'demo' } as unknown as GameStateSnapshot;

describe('the browser solo page (#2022)', () => {
  it('announces solo_ready when framed and waits for solo_start before creating a worker or frame', () => {
    mount();

    expect(sentToHost('solo_ready')).toEqual([{ source: TABLE_PAGE_SOURCE, type: 'solo_ready' }]);
    expect(workers).toHaveLength(0);
    expect(root.querySelector('iframe')).toBeNull();
  });

  it('starts a run with seed and snapshot from solo_start and forwards lifecycle, snapshot, completion, and game signals to the host', () => {
    mount();

    fromHost({ type: 'solo_start', seed: 'pint-1', snapshot: FAKE_SNAPSHOT });

    expect(workers).toHaveLength(1);
    expect(current().sent).toEqual([{ type: 'solo-start', seed: 'pint-1', snapshot: FAKE_SNAPSHOT }]);

    const toGame = vi.spyOn(frame().contentWindow!, 'postMessage');
    fromHost({ type: 'safe_area', top: 12, right: 4, bottom: 20, left: 4 });
    fromGame('game_ready');
    fromGame('help_requested');

    expect(toGame).toHaveBeenCalledWith({ source: TABLE_HOST_SOURCE, type: 'safe_area', top: 12, right: 4, bottom: 20, left: 4 }, window.location.origin);
    expect(sentToHost('game_ready')).toHaveLength(1);
    expect(sentToHost('help_requested')).toEqual([{ source: TABLE_PAGE_SOURCE, type: 'help_requested' }]);

    current().emit({ type: 'solo-started', seed: 'pint-1', restored: true });
    current().emit({ type: 'solo-snapshot', seed: 'pint-1', actionCount: 3, snapshot: FAKE_SNAPSHOT });
    current().emit({ type: 'solo-ended', seed: 'pint-1', winners: [1], isDraw: false, places: [[1]], outcome: { score: 42, summary: '42 points' } });
    fromGame('game_over_shown');

    expect(sentToHost('solo_started')).toEqual([{ source: TABLE_PAGE_SOURCE, type: 'solo_started', seed: 'pint-1', restored: true }]);
    expect(sentToHost('solo_snapshot')).toEqual([{ source: TABLE_PAGE_SOURCE, type: 'solo_snapshot', seed: 'pint-1', actionCount: 3, snapshot: FAKE_SNAPSHOT }]);
    expect(sentToHost('solo_ended')).toEqual([
      { source: TABLE_PAGE_SOURCE, type: 'solo_ended', seed: 'pint-1', winners: [1], isDraw: false, places: [[1]], outcome: { score: 42, summary: '42 points' } },
    ]);
    expect(sentToHost('game_over_shown')).toEqual([{ source: TABLE_PAGE_SOURCE, type: 'game_over_shown' }]);
  });

  it('passes firstTurnTip, helpUrl, helpAction, gameId, and theme into init and preserves them when solo_theme updates the look', () => {
    mount();
    fromHost({
      type: 'solo_start',
      seed: 'tip-seed',
      gameId: 'cursed',
      firstTurnTip: 'Draw cards without busting.',
      helpUrl: 'https://shufflewick.pub/help/cursed',
      helpAction: true,
      theme: { '--bsg-accent': '#123456' },
      scheme: 'dark',
    });

    const toGame = vi.spyOn(frame().contentWindow!, 'postMessage');
    current().emit({ source: TABLE_HOST_SOURCE, type: 'init', seat: 1 });

    expect(toGame).toHaveBeenCalledWith(
      {
        source: TABLE_HOST_SOURCE,
        type: 'init',
        seat: 1,
        gameId: 'cursed',
        firstTurnTip: 'Draw cards without busting.',
        helpUrl: 'https://shufflewick.pub/help/cursed',
        helpAction: true,
        theme: { '--bsg-accent': '#123456' },
        scheme: 'dark',
      },
      window.location.origin,
    );

    toGame.mockClear();
    fromHost({ type: 'solo_theme', scheme: 'light' });

    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(toGame).toHaveBeenCalledWith(
      {
        source: TABLE_HOST_SOURCE,
        type: 'init',
        seat: 1,
        gameId: 'cursed',
        firstTurnTip: 'Draw cards without busting.',
        helpUrl: 'https://shufflewick.pub/help/cursed',
        helpAction: true,
        theme: { '--bsg-accent': '#123456' },
        scheme: 'light',
      },
      window.location.origin,
    );
  });

  it('terminates the previous worker on a new solo_start and ignores stale messages from the replaced run', () => {
    mount();
    fromHost({ type: 'solo_start', seed: 'run-1' });
    const first = current();
    const oldFrame = frame().contentWindow;

    fromHost({ type: 'solo_start', seed: 'run-2' });
    expect(first.terminated).toBe(true);
    expect(current()).not.toBe(first);

    first.emit({ type: 'solo-ended', seed: 'run-1', winners: [1], isDraw: false, places: [[1]] });
    fromGame('game_over_shown', oldFrame);

    expect(sentToHost('solo_ended')).toEqual([]);
    expect(sentToHost('game_over_shown')).toEqual([]);
  });

  it('reports worker failures to the host and lets the host recover with a fresh solo_start', () => {
    mount();
    fromHost({ type: 'solo_start', snapshot: FAKE_SNAPSHOT });
    const failed = current();
    failed.emit({ type: 'solo-failed', message: 'Corrupt snapshot' });

    expect(failed.terminated).toBe(true);
    expect(sentToHost('solo_failed')).toEqual([{ source: TABLE_PAGE_SOURCE, type: 'solo_failed', message: 'Corrupt snapshot' }]);
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('Corrupt snapshot');
    expect(root.querySelector('button')).toBeNull();

    fromHost({ type: 'solo_start', seed: 'fresh' });
    expect(frame()).not.toBeNull();
    expect(current().sent).toEqual([{ type: 'solo-start', seed: 'fresh' }]);
  });

  it('starts immediately with ?seed= when opened standalone, preserves the seed on Retry, and treats empty ?seed= as no seed (#2022 review F5)', () => {
    mount({ framed: false, search: '?seed=7KDM' });

    expect(workers).toHaveLength(1);
    expect(current().sent).toEqual([{ type: 'solo-start', seed: '7KDM' }]);

    current().emit({ type: 'solo-failed', message: 'Boom' });
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('Boom');
    const retry = root.querySelector('button')!;
    expect(retry.textContent).toBe('Retry');

    retry.click();
    expect(workers).toHaveLength(2);
    expect(current().sent).toEqual([{ type: 'solo-start', seed: '7KDM' }]);

    root.replaceChildren();
    mount({ framed: false, search: '?seed=' });
    expect(current().sent).toEqual([{ type: 'solo-start' }]);
  });
});

describe('the browser solo page passes the host\'s bar down and its game\'s bar actions up (#2083)', () => {
  const CHROME = { items: ['home', 'help', 'report_bug'], notice: 'Bots are taking their turns' };

  it('holds a bar sent before the run starts and gives it to the game once it is ready', () => {
    mount();
    fromHost({ type: 'host_chrome', ...CHROME });
    fromHost({ type: 'solo_start', seed: 'pint-1' });
    const toGame = vi.spyOn(frame().contentWindow!, 'postMessage');

    fromGame('game_ready');

    expect(toGame).toHaveBeenCalledWith({ source: TABLE_HOST_SOURCE, type: 'host_chrome', ...CHROME }, window.location.origin);
  });

  it('tells the host the game draws its bar only when the game says hostBar: true, and passes nothing else it adds (#2083 review F4)', () => {
    mount();
    fromHost({ type: 'solo_start', seed: 'pint-1' });
    const ready = (extra: Record<string, unknown>) =>
      window.dispatchEvent(new MessageEvent('message', {
        data: { source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true, ...extra },
        origin: window.location.origin,
        source: frame().contentWindow,
      }));

    ready({ hostBar: 'yes', url: 'https://evil.example' });
    ready({ hostBar: true });

    expect(sentToHost('game_ready')).toEqual([
      { source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true },
      { source: TABLE_PAGE_SOURCE, type: 'game_ready', revealsGameOver: true, hostBar: true },
    ]);
  });

  it('passes a game\'s bar action up to the host, built from the action alone', () => {
    mount();
    fromHost({ type: 'solo_start', seed: 'pint-1' });

    window.dispatchEvent(new MessageEvent('message', {
      data: { source: TABLE_PAGE_SOURCE, type: 'host_action', action: 'report_bug', note: 'extra' },
      origin: window.location.origin,
      source: frame().contentWindow,
    }));

    expect(sentToHost('host_action')).toEqual([{ source: TABLE_PAGE_SOURCE, type: 'host_action', action: 'report_bug' }]);
    expect(current().sent).not.toContainEqual(expect.objectContaining({ type: 'host_action' }));
  });
});
