// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { checkers } from '../examples/checkers.js';
import { mountTutorial } from './tutorial-page.js';

// The platform page that frames the tutorial.
function framedTutorial() {
  const host = { postMessage: vi.fn() };
  vi.spyOn(window, 'parent', 'get').mockReturnValue(host as unknown as Window);
  mountTutorial(checkers as never);
  const table = document.querySelector('iframe')!.contentWindow!;
  const toTable = vi.spyOn(table, 'postMessage');
  const fromHost = (data: object) => window.dispatchEvent(new MessageEvent('message', { data: { source: 'shufflewick', ...data }, source: host as unknown as Window }));
  const told = () => host.postMessage.mock.calls.map(([message]) => message as Record<string, unknown>);
  return { fromHost, told, toTable };
}

afterEach(() => {
  vi.restoreAllMocks();
  document.head.replaceChildren();
  document.body.replaceChildren();
});

describe("the host's bar on a tutorial page", () => {
  it('tells the host it draws the bar, and draws the items the host offers in its own top bar', async () => {
    const page = framedTutorial();
    expect(page.told()).toContainEqual({ source: 'shufflewick-game', type: 'game_ready', hostBar: true });
    expect(document.querySelector('nav[aria-label="Shufflewick"]')).toBeNull();

    page.fromHost({ type: 'host_chrome', items: ['home', 'leave'] });
    await nextTick();
    const bar = document.querySelector('header[aria-label="Tutorial"] nav[aria-label="Shufflewick"]')!;
    expect([...bar.querySelectorAll('button')].map((button) => button.getAttribute('aria-label'))).toEqual(['Back to Shufflewick', 'Leave table']);
    bar.querySelector<HTMLButtonElement>('button[aria-label="Leave table"]')!.click();
    expect(page.told().at(-1)).toEqual({ source: 'shufflewick-game', type: 'host_action', action: 'leave' });
  });

  it("does not pass the host's bar to the table page it frames, so the learner sees one bar", async () => {
    const page = framedTutorial();
    page.fromHost({ type: 'host_chrome', items: ['home'] });
    await nextTick();
    expect(page.toTable.mock.calls.map(([message]) => (message as { type: string }).type)).not.toContain('host_chrome');
  });

  it('keeps the bar it had and says why when a host_chrome message is malformed', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const page = framedTutorial();
    page.fromHost({ type: 'host_chrome', items: ['home'] });
    page.fromHost({ type: 'host_chrome', items: 'everything' });
    await nextTick();
    expect([...document.querySelectorAll('nav button')].map((button) => button.getAttribute('aria-label'))).toEqual(['Back to Shufflewick']);
    expect(errors).toHaveBeenCalledWith(expect.stringContaining("The host's host_chrome message was ignored"));
  });
});
