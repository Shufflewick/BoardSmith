// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { framePage, type FramedPage } from './frame-page.js';
import { PAGE_FORMAT_VERSION, type FromHost, type FromPage } from './format.js';
import { joinHost, type Host } from './join.js';

const SITE = 'https://site.example';
const GAME = 'https://game.example';
const EVIL = 'https://evil.example';

const arrive = (data: unknown, source: unknown, origin: string) => window.dispatchEvent(new MessageEvent('message', { data, source: source as Window, origin }));
let errors: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  errors = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('a game page and the page that frames it (#2229)', () => {
  const host = { postMessage: vi.fn() };
  let joined: Host | null = null;
  const join = () => {
    host.postMessage.mockClear();
    vi.spyOn(window, 'parent', 'get').mockReturnValue(host as unknown as Window);
    const heard: FromHost[] = [];
    joined = joinHost((message) => heard.push(message));
    return { page: joined!, heard };
  };
  afterEach(() => joined?.stop());

  it('says only that it is ready until its host answers, then sends what waited, in order, to that origin alone', async () => {
    const { page, heard } = join();
    page.post({ type: 'game_over_shown' });
    page.post({ type: 'relay_request', requestId: 'r' });
    expect(host.postMessage.mock.calls).toEqual([[{ boardsmith: PAGE_FORMAT_VERSION, type: 'ready' }, '*']]);
    arrive({ boardsmith: PAGE_FORMAT_VERSION, type: 'init' }, host, SITE);
    await page.answered;
    page.post({ type: 'host_action', action: 'leave' });
    expect(host.postMessage.mock.calls.slice(1)).toEqual([
      [{ boardsmith: PAGE_FORMAT_VERSION, type: 'game_over_shown' }, SITE],
      [{ boardsmith: PAGE_FORMAT_VERSION, type: 'relay_request', requestId: 'r' }, SITE],
      [{ boardsmith: PAGE_FORMAT_VERSION, type: 'host_action', action: 'leave' }, SITE],
    ]);
    expect(heard).toEqual([{ type: 'init' }]);
  });

  it('takes only what the window that frames it sends as an answer, and hears no other origin after it', () => {
    const { page, heard } = join();
    page.post({ type: 'game_over_shown' });
    arrive({ boardsmith: PAGE_FORMAT_VERSION, type: 'init' }, { postMessage: () => {} }, EVIL);
    arrive({ hello: 'there' }, host, EVIL);
    arrive({ boardsmith: PAGE_FORMAT_VERSION, type: 'init', scheme: 'sepia' }, host, EVIL);
    expect(host.postMessage).toHaveBeenCalledTimes(1);
    arrive({ boardsmith: PAGE_FORMAT_VERSION, type: 'init' }, host, SITE);
    arrive({ boardsmith: PAGE_FORMAT_VERSION, type: 'solo_start' }, host, EVIL);
    expect(heard).toEqual([{ type: 'init' }]);
  });

  it('says why it passed over a message it cannot read, and hears nothing once stopped', () => {
    const { page, heard } = join();
    arrive({ boardsmith: PAGE_FORMAT_VERSION, type: 'host_chrome', items: 'all' }, host, SITE);
    expect(errors).toHaveBeenCalledWith("[boardsmith] The host's host_chrome message was ignored: items must be a list.");
    page.stop();
    arrive({ boardsmith: PAGE_FORMAT_VERSION, type: 'init' }, host, SITE);
    expect(heard).toEqual([]);
  });

  it('says it is ready again each second until a host answers, so a host that starts listening late still hears it', () => {
    vi.useFakeTimers();
    try {
      join();
      vi.advanceTimersByTime(2000);
      expect(host.postMessage.mock.calls).toEqual(Array.from({ length: 3 }, () => [{ boardsmith: PAGE_FORMAT_VERSION, type: 'ready' }, '*']));
      arrive({ boardsmith: PAGE_FORMAT_VERSION, type: 'init' }, host, SITE);
      vi.advanceTimersByTime(5000);
      expect(host.postMessage).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('hears an answer it cannot read as a refusal that says why, so its request does not wait for ever', () => {
    const { heard } = join();
    const unreadable = { boardsmith: PAGE_FORMAT_VERSION, type: 'relay_address', requestId: 'r', url: 'https://relay.example/' };
    arrive(unreadable, host, EVIL);
    expect(heard).toEqual([]);
    arrive({ boardsmith: PAGE_FORMAT_VERSION, type: 'init' }, host, SITE);
    arrive(unreadable, host, SITE);
    expect(heard.slice(1)).toEqual([{ type: 'answer', requestId: 'r', result: { ok: false, reason: expect.stringContaining("The host's relay_address message was ignored: url must be a ws:// or wss:// address") } }]);
  });

  it('refuses a host with no origin of its own, which nothing can be sent to privately, saying how to put it right', () => {
    const { page, heard } = join();
    page.post({ type: 'game_over_shown' });
    arrive({ boardsmith: PAGE_FORMAT_VERSION, type: 'init' }, host, 'null');
    expect(heard).toEqual([]);
    expect(host.postMessage).toHaveBeenCalledTimes(1);
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('allow-same-origin'));
  });

  it('has no host on a page nothing frames', () => {
    expect(joinHost(() => {})).toBeNull();
  });
});

describe('a host and the game page it frames (#2229)', () => {
  let framed: FramedPage | null = null;
  const frame = () => {
    const page = { postMessage: vi.fn() };
    const heard: FromPage[] = [];
    let shown: typeof page | null = page;
    framed = framePage(() => shown as unknown as Window | null, GAME, (message) => heard.push(message));
    return { page, heard, framed, remove: () => (shown = null) };
  };
  afterEach(() => framed?.stop());

  it('hears only the window it frames, on the origin the game is served from', () => {
    const { page, heard, remove } = frame();
    arrive({ boardsmith: PAGE_FORMAT_VERSION, type: 'ready' }, page, EVIL);
    arrive({ boardsmith: PAGE_FORMAT_VERSION, type: 'ready' }, { postMessage: () => {} }, GAME);
    expect(heard).toEqual([]);
    arrive({ boardsmith: PAGE_FORMAT_VERSION, type: 'ready' }, page, GAME);
    expect(heard).toEqual([{ type: 'ready' }]);
    remove();
    arrive({ boardsmith: PAGE_FORMAT_VERSION, type: 'ready' }, null, GAME);
    expect(heard).toHaveLength(1);
  });

  it.each(['null', '', '*', 'https://game.example/index.html'])('refuses %j, which is no origin a game can be served from', (origin) => {
    expect(() => framePage(() => null, origin, () => {})).toThrow('framePage takes the origin the game is served from');
  });

  it("posts to the game's origin alone, and to nothing once the frame is gone", () => {
    const { page, framed: { post }, remove } = frame();
    post({ type: 'init', scheme: 'dark' });
    expect(page.postMessage.mock.calls).toEqual([[{ boardsmith: PAGE_FORMAT_VERSION, type: 'init', scheme: 'dark' }, GAME]]);
    remove();
    expect(() => post({ type: 'init' })).not.toThrow();
    expect(page.postMessage).toHaveBeenCalledTimes(1);
  });

  it('says why it passed over a message it cannot read, and hears nothing once stopped', () => {
    const { page, heard, framed: { stop } } = frame();
    arrive({ boardsmith: PAGE_FORMAT_VERSION, type: 'host_action', action: 'navigate' }, page, GAME);
    expect(errors).toHaveBeenCalledWith(expect.stringContaining("[boardsmith] The game page's host_action message was ignored: action must be"));
    stop();
    arrive({ boardsmith: PAGE_FORMAT_VERSION, type: 'ready' }, page, GAME);
    expect(heard).toEqual([]);
  });
});
