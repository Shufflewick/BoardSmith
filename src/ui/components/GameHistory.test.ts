// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import GameHistory from './GameHistory.vue';

// jsdom does not provide navigator.clipboard.
let writeTextMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  writeTextMock = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: writeTextMock },
    writable: true,
    configurable: true,
  });
});

describe('GameHistory', () => {

  describe('un-clear fix (DEV-06)', () => {
    it('does not re-add pre-clear messages when new messages arrive', async () => {
      const wrapper = mount(GameHistory, {
        props: { messages: ['a', 'b'] },
      });
      await nextTick();
      expect(wrapper.findAll('.message')).toHaveLength(2);

      (wrapper.vm as any).clearHistory();
      await nextTick();
      expect(wrapper.findAll('.message')).toHaveLength(0);

      await wrapper.setProps({ messages: ['a', 'b', 'c'] });
      await nextTick();

      expect(wrapper.findAll('.message')).toHaveLength(1);
    });
  });

  describe('a source list that is not an append', () => {
    it('redraws from a shorter list, so a log that emptied is empty', async () => {
      const wrapper = mount(GameHistory, { props: { messages: ['a', 'b'] } });
      await nextTick();
      expect(wrapper.findAll('.message')).toHaveLength(2);

      await wrapper.setProps({ messages: [] });
      await nextTick();

      expect(wrapper.findAll('.message')).toHaveLength(0);
    });

    it('redraws when the lines already drawn have been replaced', async () => {
      const wrapper = mount(GameHistory, { props: { messages: ['You found a vest.', 'You are hidden.'] } });
      await nextTick();

      await wrapper.setProps({ messages: ['Nobody has been made on this seat.'] });
      await nextTick();

      const lines = wrapper.findAll('.message').map((line) => line.text());
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('Nobody has been made on this seat.');
    });

    it('appends a new line without re-reading the lines already drawn', async () => {
      let firstLineReads = 0;
      const first = { type: 'action' } as { text: string; type: string };
      Object.defineProperty(first, 'text', {
        enumerable: true,
        get: () => {
          firstLineReads++;
          return 'a';
        },
      });
      const wrapper = mount(GameHistory, { props: { messages: [first, 'b'] } });
      await nextTick();
      firstLineReads = 0;

      await wrapper.setProps({ messages: [first, 'b', 'c'] });

      expect(wrapper.findAll('.message')).toHaveLength(3);
      expect(firstLineReads).toBe(0);
    });

    it('still appends when the list simply grew', async () => {
      const wrapper = mount(GameHistory, { props: { messages: ['a'] } });
      await nextTick();
      await wrapper.setProps({ messages: ['a', 'b'] });
      await nextTick();
      expect(wrapper.findAll('.message')).toHaveLength(2);
    });
  });

  describe('a pruned log (#903)', () => {
    afterEach(() => vi.useRealTimers());

    it('drops the trimmed lines and keeps the others as drawn, so nothing is re-announced', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(2026, 0, 1, 10, 0));
      const wrapper = mount(GameHistory, { props: { messages: ['a', 'b', 'c'], messageOffset: 0 } });
      await nextTick();
      const [, b, c] = wrapper.findAll('.message').map((line) => line.element);

      vi.setSystemTime(new Date(2026, 0, 1, 10, 5));
      await wrapper.setProps({ messages: ['b', 'c', 'd'], messageOffset: 1 });
      await nextTick();

      const lines = wrapper.findAll('.message');
      expect(lines.map((line) => line.find('.text').text())).toEqual(['b', 'c', 'd']);
      // The same nodes: a role="log" region announces inserted nodes, not kept ones.
      expect(lines[0].element).toBe(b);
      expect(lines[1].element).toBe(c);
      expect(lines.map((line) => line.find('.timestamp').text())).toEqual(['10:00', '10:00', '10:05']);
    });

    it('shows a new line after Clear when the log is at its cap', async () => {
      const wrapper = mount(GameHistory, { props: { messages: ['a', 'b'], messageOffset: 0 } });
      await nextTick();
      (wrapper.vm as any).clearHistory();
      await nextTick();

      await wrapper.setProps({ messages: ['b', 'c'], messageOffset: 1 });
      await nextTick();

      expect(wrapper.findAll('.message .text').map((line) => line.text())).toEqual(['c']);
    });

    it('redraws when an undo replaced a line inside the window', async () => {
      const wrapper = mount(GameHistory, { props: { messages: ['b', 'c'], messageOffset: 1 } });
      await nextTick();

      await wrapper.setProps({ messages: ['b', 'x'], messageOffset: 1 });
      await nextTick();

      expect(wrapper.findAll('.message .text').map((line) => line.text())).toEqual(['b', 'x']);
    });

    it('shows only the new window when a trim passed every line already drawn', async () => {
      const wrapper = mount(GameHistory, { props: { messages: ['a', 'b', 'c'], messageOffset: 0 } });
      await nextTick();

      await wrapper.setProps({ messages: ['x', 'y', 'z'], messageOffset: 40 });
      await nextTick();

      expect(wrapper.findAll('.message .text').map((line) => line.text())).toEqual(['x', 'y', 'z']);
    });
  });

  describe('log header', () => {
    it('has a copy-log button but no clear button (clear lives in DebugPanel)', () => {
      const wrapper = mount(GameHistory, {
        props: { messages: [] },
      });

      expect(wrapper.find('.history-copy').exists()).toBe(true);
      expect(wrapper.find('.clear-btn').exists()).toBe(false);
    });

    it('the copy button is disabled when the log is empty', () => {
      const wrapper = mount(GameHistory, { props: { messages: [] } });
      expect(wrapper.find('.history-copy').attributes('disabled')).toBeDefined();
    });
  });

  describe('copyHistory (exposed)', () => {
    it('calls navigator.clipboard.writeText with the formatted history lines', async () => {
      const wrapper = mount(GameHistory, {
        props: { messages: ['Hello', 'World'] },
      });
      await nextTick();

      await (wrapper.vm as any).copyHistory();

      expect(writeTextMock).toHaveBeenCalledOnce();
      const [text] = writeTextMock.mock.calls[0] as [string];
      expect(text).toContain('Hello');
      expect(text).toContain('World');
    });
  });

  // WebKit refuses navigator.clipboard in a cross-origin iframe, so execCommand is tried first.

  describe('clipboard fallbacks', () => {
    // jsdom has no execCommand; each test installs its own, and a leaked stub would change other tests' path.
    afterEach(() => {
      delete (document as unknown as { execCommand?: unknown }).execCommand;
    });

    function stubExecCommand(result: boolean) {
      const spy = vi.fn().mockReturnValue(result);
      (document as unknown as { execCommand: unknown }).execCommand = spy;
      return spy;
    }

    it('prefers the synchronous selection copy and never touches the async API', async () => {
      const exec = stubExecCommand(true);
      const wrapper = mount(GameHistory, { props: { messages: ['Hello', 'World'] } });
      await nextTick();

      await (wrapper.vm as any).copyHistory();

      expect(exec).toHaveBeenCalledWith('copy');
      expect(writeTextMock).not.toHaveBeenCalled();
      expect(wrapper.find('.history-copy').attributes('title')).toBe('Copied!');
    });

    it('falls back to the async API when the selection copy is unavailable', async () => {
      stubExecCommand(false);
      const wrapper = mount(GameHistory, { props: { messages: ['Hello'] } });
      await nextTick();

      await (wrapper.vm as any).copyHistory();

      expect(writeTextMock).toHaveBeenCalledOnce();
      expect(wrapper.find('.history-copy').attributes('title')).toBe('Copied!');
    });

    it('reports failure visibly when BOTH paths are refused', async () => {
      stubExecCommand(false);
      writeTextMock.mockRejectedValue(
        new DOMException('The request is not allowed by the user agent', 'NotAllowedError'),
      );
      const wrapper = mount(GameHistory, { props: { messages: ['Hello'] } });
      await nextTick();

      await (wrapper.vm as any).copyHistory();
      await nextTick();

      const button = wrapper.find('.history-copy');
      expect(button.classes()).toContain('history-copy--failed');
      expect(button.attributes('title')).toContain('Copy failed');
      expect(button.attributes('aria-label')).toContain('Copy failed');
      expect(wrapper.find('[role="status"]').text()).toContain('failed');
    });
  });

});

describe('per-line type reaches the DOM (#21)', () => {
  it('puts a game-supplied type on the entry as a namespaced class', async () => {
    const wrapper = mount(GameHistory, {
      props: {
        messages: [
          { text: 'The day leaves you 4 hungrier.', type: 'notice' },
          { text: 'You do not get up again.', type: 'alert' },
        ],
      },
    });
    await nextTick();

    const entries = wrapper.findAll('.message');
    expect(entries).toHaveLength(2);
    expect(entries[0].classes()).toContain('log-type-notice');
    expect(entries[1].classes()).toContain('log-type-alert');
    expect(entries[0].classes()).not.toContain('log-type-alert');
  });

  it('accepts a taxonomy the shell has never heard of', async () => {
    const wrapper = mount(GameHistory, {
      props: { messages: [{ text: 'A shout goes up.', type: 'shout' }] },
    });
    await nextTick();
    expect(wrapper.find('.message').classes()).toContain('log-type-shout');
  });

  it('slugifies a type so an arbitrary string is still a usable class', async () => {
    const wrapper = mount(GameHistory, {
      props: { messages: [{ text: 'Mail arrives.', type: 'Clan Mail' }] },
    });
    await nextTick();
    expect(wrapper.find('.message').classes()).toContain('log-type-clan-mail');
  });

  it('falls back to action for an unclassified line', async () => {
    const wrapper = mount(GameHistory, {
      props: { messages: ['Round 4.'] },
    });
    await nextTick();
    expect(wrapper.find('.message').classes()).toContain('log-type-action');
  });
});

describe('a log line is nameable from outside', () => {
  it('marks every line with the shell-stable bs-log-line testid', async () => {
    const wrapper = mount(GameHistory, {
      props: { messages: ['The fire gutters.', { text: 'Rook says hello.', type: 'shout' }] },
    });
    await nextTick();

    const lines = wrapper.findAll('[data-testid="bs-log-line"]');
    expect(lines).toHaveLength(2);
    expect(lines[0].text()).toContain('The fire gutters.');
    expect(lines[1].text()).toContain('Rook says hello.');
  });

  it('leaves an empty log with no lines to find, so [] is a real answer', async () => {
    const wrapper = mount(GameHistory, { props: { messages: [] } });
    await nextTick();
    expect(wrapper.findAll('[data-testid="bs-log-line"]')).toHaveLength(0);
  });
});

describe('GameHistory unmount (#749)', () => {
  it('clears the copy-status reset timer on unmount', async () => {
    vi.useFakeTimers();
    try {
      const wrapper = mount(GameHistory, { props: { messages: ['Hello'] } });
      await (wrapper.vm as any).copyHistory();
      expect(vi.getTimerCount()).toBe(1);

      wrapper.unmount();

      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
