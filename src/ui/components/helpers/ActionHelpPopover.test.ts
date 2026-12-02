// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import ActionHelpPopover from './ActionHelpPopover.vue';

// jsdom lacks matchMedia
vi.stubGlobal(
  'matchMedia',
  vi.fn(() => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })),
);

function mountPopover(props: {
  actionName: string;
  triggerLabel: string;
  helpText?: string;
}) {
  return mount(ActionHelpPopover, {
    props,
    global: {
      stubs: { Teleport: true },
    },
    attachTo: document.body,
  });
}

describe('ActionHelpPopover', () => {
  afterEach(() => {
    document
      .querySelectorAll('[data-test-popover]')
      .forEach((el) => el.parentNode?.removeChild(el));
  });

  describe('trigger button', () => {
    it('renders .action-help-btn with aria-label "Help for {triggerLabel}"', () => {
      const wrapper = mountPopover({
        actionName: 'move',
        triggerLabel: 'Move Piece',
        helpText: 'Click a square to move.',
      });
      const btn = wrapper.find('.action-help-btn');
      expect(btn.exists()).toBe(true);
      expect(btn.attributes('aria-label')).toBe('Help for Move Piece');
      wrapper.unmount();
    });

    it('trigger has aria-expanded="false" when popover is closed', () => {
      const wrapper = mountPopover({
        actionName: 'move',
        triggerLabel: 'Move Piece',
        helpText: 'Click a square to move.',
      });
      const btn = wrapper.find('.action-help-btn');
      expect(btn.attributes('aria-expanded')).toBe('false');
      wrapper.unmount();
    });

    it('trigger has aria-controls naming its action', () => {
      const wrapper = mountPopover({
        actionName: 'move',
        triggerLabel: 'Move Piece',
        helpText: 'Click a square to move.',
      });
      const btn = wrapper.find('.action-help-btn');
      expect(btn.attributes('aria-controls')).toMatch(/^move-help-tip-/);
      wrapper.unmount();
    });

    it('two popovers for one action, open at once, each point at their own tooltip (#1460)', async () => {
      // The open action's "?" can open while its button's "?" popover is still fading out.
      const wrapper = mount(
        {
          components: { ActionHelpPopover },
          template: `<div>
            <ActionHelpPopover action-name="play" trigger-label="Play" help-text="Play a card." />
            <ActionHelpPopover action-name="play" trigger-label="Play" help-text="Play a card." />
          </div>`,
        },
        { global: { stubs: { Teleport: true } }, attachTo: document.body },
      );
      for (const btn of wrapper.findAll('.action-help-btn')) await btn.trigger('click');
      await nextTick();

      const ids = wrapper.findAll('[role="tooltip"]').map((tip) => tip.attributes('id'));
      expect(ids).toHaveLength(2);
      expect(new Set(ids).size).toBe(2);
      expect(wrapper.findAll('.action-help-btn').map((btn) => btn.attributes('aria-describedby'))).toEqual(ids);
      expect(wrapper.findAll('.action-help-btn').map((btn) => btn.attributes('aria-controls'))).toEqual(ids);
      wrapper.unmount();
    });

    it('trigger does NOT have aria-describedby when popover is closed', () => {
      const wrapper = mountPopover({
        actionName: 'move',
        triggerLabel: 'Move Piece',
        helpText: 'Click a square to move.',
      });
      const btn = wrapper.find('.action-help-btn');
      expect(btn.attributes('aria-describedby')).toBeUndefined();
      wrapper.unmount();
    });
  });

  describe('open/close behavior', () => {
    it('clicking trigger opens tooltip with role="tooltip" and correct id', async () => {
      const wrapper = mountPopover({
        actionName: 'attack',
        triggerLabel: 'Attack',
        helpText: 'Strike an adjacent enemy.',
      });
      await wrapper.find('.action-help-btn').trigger('click');
      await nextTick();

      const tooltip = wrapper.find('[role="tooltip"]');
      expect(tooltip.exists()).toBe(true);
      expect(tooltip.attributes('id')).toMatch(/^attack-help-tip-/);
      wrapper.unmount();
    });

    it('clicking trigger sets aria-expanded to "true"', async () => {
      const wrapper = mountPopover({
        actionName: 'attack',
        triggerLabel: 'Attack',
        helpText: 'Strike an adjacent enemy.',
      });
      await wrapper.find('.action-help-btn').trigger('click');
      await nextTick();

      expect(wrapper.find('.action-help-btn').attributes('aria-expanded')).toBe('true');
      wrapper.unmount();
    });

    it('trigger gains aria-describedby when popover is open', async () => {
      const wrapper = mountPopover({
        actionName: 'attack',
        triggerLabel: 'Attack',
        helpText: 'Strike an adjacent enemy.',
      });
      await wrapper.find('.action-help-btn').trigger('click');
      await nextTick();

      expect(wrapper.find('.action-help-btn').attributes('aria-describedby')).toBe(wrapper.find('[role="tooltip"]').attributes('id'));
      wrapper.unmount();
    });

    it('clicking trigger again closes the popover (toggle)', async () => {
      const wrapper = mountPopover({
        actionName: 'defend',
        triggerLabel: 'Defend',
        helpText: 'Reduce incoming damage.',
      });
      await wrapper.find('.action-help-btn').trigger('click');
      await nextTick();
      await wrapper.find('.action-help-btn').trigger('click');
      await nextTick();

      expect(wrapper.find('[role="tooltip"]').exists()).toBe(false);
      expect(wrapper.find('.action-help-btn').attributes('aria-expanded')).toBe('false');
      wrapper.unmount();
    });
  });

  describe('content rendering', () => {
    it('shows the help text', async () => {
      const wrapper = mountPopover({
        actionName: 'build',
        triggerLabel: 'Build',
        helpText: 'Place a structure on an empty tile.',
      });
      await wrapper.find('.action-help-btn').trigger('click');
      await nextTick();

      const tooltip = wrapper.find('[role="tooltip"]');
      expect(tooltip.text()).toContain('Place a structure on an empty tile.');
      wrapper.unmount();
    });

  });

  describe('dismiss behavior', () => {
    it('Escape key closes the popover', async () => {
      const wrapper = mountPopover({
        actionName: 'flee',
        triggerLabel: 'Flee',
        helpText: 'Escape from combat.',
      });
      await wrapper.find('.action-help-btn').trigger('click');
      await nextTick();
      expect(wrapper.find('[role="tooltip"]').exists()).toBe(true);

      const escEvent = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true });
      document.dispatchEvent(escEvent);
      await nextTick();

      expect(wrapper.find('[role="tooltip"]').exists()).toBe(false);
      wrapper.unmount();
    });

    it('marks the Escape that closes it as handled, and leaves one with nothing open unmarked', async () => {
      const wrapper = mountPopover({ actionName: 'flee', triggerLabel: 'Flee', helpText: 'Escape from combat.' });
      const seen: boolean[] = [];
      const listener = (event: KeyboardEvent) => seen.push(event.defaultPrevented);
      window.addEventListener('keydown', listener);
      await wrapper.find('.action-help-btn').trigger('click');
      await nextTick();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await nextTick();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      window.removeEventListener('keydown', listener);

      expect(seen).toEqual([true, false]);
      wrapper.unmount();
    });

    it('a touch-only tap outside the trigger closes the popover', async () => {
      const wrapper = mountPopover({
        actionName: 'flee',
        triggerLabel: 'Flee',
        helpText: 'Escape from combat.',
      });
      await wrapper.find('.action-help-btn').trigger('click');
      await nextTick();
      expect(wrapper.find('[role="tooltip"]').exists()).toBe(true);

      // A touch sends no mousedown when a pointerdown handler cancels the compatibility mouse events, as drag does.
      const outsideEl = document.createElement('div');
      document.body.appendChild(outsideEl);
      outsideEl.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }));
      await nextTick();

      expect(wrapper.find('[role="tooltip"]').exists()).toBe(false);
      outsideEl.remove();
      wrapper.unmount();
    });

    it('a mouse moving onto the trigger shows the popover, and moving off hides it', async () => {
      const wrapper = mountPopover({
        actionName: 'move',
        triggerLabel: 'Move',
        helpText: 'Move to an adjacent square.',
      });
      const btn = wrapper.find('.action-help-btn');

      await btn.trigger('pointerenter', { pointerType: 'mouse' });
      await nextTick();
      expect(wrapper.find('[role="tooltip"]').exists()).toBe(true);

      await btn.trigger('pointerleave', { pointerType: 'mouse' });
      await nextTick();
      expect(wrapper.find('[role="tooltip"]').exists()).toBe(false);
      wrapper.unmount();
    });

    it('the mouse can move from the trigger into the popover to scroll it, and leaving the popover hides it (#1454)', async () => {
      const wrapper = mountPopover({ actionName: 'move', triggerLabel: 'Move', helpText: 'Move.' });
      const btn = wrapper.find('.action-help-btn');

      await btn.trigger('pointerenter', { pointerType: 'mouse' });
      await nextTick();
      const popover = wrapper.find('[role="tooltip"]');
      btn.element.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse', relatedTarget: popover.element }));
      await nextTick();
      expect(wrapper.find('[role="tooltip"]').exists()).toBe(true);

      popover.element.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse', relatedTarget: btn.element }));
      await nextTick();
      expect(wrapper.find('[role="tooltip"]').exists()).toBe(true);

      // Dragging the popover's scrollbar presses the mouse inside it.
      popover.element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }));
      await nextTick();
      expect(wrapper.find('[role="tooltip"]').exists()).toBe(true);

      popover.element.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse', relatedTarget: document.body }));
      await nextTick();
      expect(wrapper.find('[role="tooltip"]').exists()).toBe(false);
      wrapper.unmount();
    });

    it('scroll keys on the trigger keep their usual job when the help has nothing to scroll (#1454)', async () => {
      const wrapper = mountPopover({ actionName: 'move', triggerLabel: 'Move', helpText: 'Move.' });
      const btn = wrapper.find('.action-help-btn');
      await btn.trigger('click');
      await nextTick();

      const key = new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true, cancelable: true });
      btn.element.dispatchEvent(key);
      expect(key.defaultPrevented).toBe(false);
      wrapper.unmount();
    });

    it('a click after a mouse hover leaves the popover open, and a second click closes it (#1451)', async () => {
      const wrapper = mountPopover({ actionName: 'move', triggerLabel: 'Move', helpText: 'Move.' });
      const btn = wrapper.find('.action-help-btn');

      await btn.trigger('pointerenter', { pointerType: 'mouse' });
      await nextTick();
      expect(wrapper.find('[role="tooltip"]').exists()).toBe(true);
      btn.element.dispatchEvent(new MouseEvent('click', { detail: 1, bubbles: true }));
      await nextTick();
      expect(wrapper.find('[role="tooltip"]').exists()).toBe(true);

      btn.element.dispatchEvent(new MouseEvent('click', { detail: 1, bubbles: true }));
      await nextTick();
      expect(wrapper.find('[role="tooltip"]').exists()).toBe(false);
      wrapper.unmount();
    });

    it('Enter or Space closes help a hover opened, with the mouse still on the trigger (#1451)', async () => {
      const wrapper = mountPopover({ actionName: 'move', triggerLabel: 'Move', helpText: 'Move.' });
      const btn = wrapper.find('.action-help-btn');

      await btn.trigger('pointerenter', { pointerType: 'mouse' });
      await nextTick();
      // A keyboard press activates a button as a click with no pointer presses (detail 0).
      btn.element.dispatchEvent(new MouseEvent('click', { detail: 0, bubbles: true }));
      await nextTick();
      expect(wrapper.find('[role="tooltip"]').exists()).toBe(false);
      wrapper.unmount();
    });

    it('a tap opens the popover: the touch pointer entering does not, so the tap\'s click is what opens it (#1451)', async () => {
      const wrapper = mountPopover({ actionName: 'move', triggerLabel: 'Move', helpText: 'Move.' });
      const btn = wrapper.find('.action-help-btn');

      await btn.trigger('pointerenter', { pointerType: 'touch' });
      await btn.trigger('mouseenter');
      await nextTick();
      expect(wrapper.find('[role="tooltip"]').exists()).toBe(false);

      await btn.trigger('click');
      await nextTick();
      expect(wrapper.find('[role="tooltip"]').exists()).toBe(true);
      wrapper.unmount();
    });
  });

  describe('security: no v-html', () => {
    it('help text reaches DOM as text content, not parsed HTML', async () => {
      const xssAttempt = '<script>alert("xss")</script>';
      const wrapper = mountPopover({
        actionName: 'attack',
        triggerLabel: 'Attack',
        helpText: xssAttempt,
      });
      await wrapper.find('.action-help-btn').trigger('click');
      await nextTick();

      const tooltip = wrapper.find('[role="tooltip"]');
      expect(tooltip.text()).toContain('<script>');
      expect(tooltip.find('script').exists()).toBe(false);
      wrapper.unmount();
    });

  });

  describe('reduced-motion', () => {
    it('renders and shows content without throwing in a reduced-motion environment', async () => {
      vi.stubGlobal(
        'matchMedia',
        vi.fn((query: string) => ({
          matches: query.includes('reduce'),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        })),
      );

      const wrapper = mountPopover({
        actionName: 'skip',
        triggerLabel: 'Skip',
        helpText: 'Skip your turn.',
      });

      expect(() => wrapper.find('.action-help-btn')).not.toThrow();

      await wrapper.find('.action-help-btn').trigger('click');
      await nextTick();

      const tooltip = wrapper.find('[role="tooltip"]');
      expect(tooltip.exists()).toBe(true);
      expect(tooltip.text()).toContain('Skip your turn.');

      wrapper.unmount();

      vi.stubGlobal(
        'matchMedia',
        vi.fn(() => ({
          matches: false,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        })),
      );
    });
  });

  describe('parity: custom-UI-like div vs AutoUI-like td host', () => {
    it('renders identical tooltip content in a custom-UI-like plain div host', async () => {
      const wrapper = mount(ActionHelpPopover, {
        props: {
          actionName: 'move',
          triggerLabel: 'Move Piece',
          helpText: 'Click a square to move.',
        },
        global: { stubs: { Teleport: true } },
        attachTo: (() => {
          const host = document.createElement('div');
          host.className = 'custom-ui-panel';
          document.body.appendChild(host);
          return host;
        })(),
      });

      await wrapper.find('.action-help-btn').trigger('click');
      await nextTick();
      const tooltipA = wrapper.find('[role="tooltip"]');
      const textA = tooltipA.text();

      wrapper.unmount();

      const wrapper2 = mount(ActionHelpPopover, {
        props: {
          actionName: 'move',
          triggerLabel: 'Move Piece',
          helpText: 'Click a square to move.',
        },
        global: { stubs: { Teleport: true } },
        attachTo: (() => {
          const table = document.createElement('table');
          const tbody = document.createElement('tbody');
          const tr = document.createElement('tr');
          const td = document.createElement('td');
          td.className = 'auto-action-cell';
          tr.appendChild(td);
          tbody.appendChild(tr);
          table.appendChild(tbody);
          document.body.appendChild(table);
          return td;
        })(),
      });

      await wrapper2.find('.action-help-btn').trigger('click');
      await nextTick();
      const tooltipB = wrapper2.find('[role="tooltip"]');
      const textB = tooltipB.text();

      wrapper2.unmount();

      expect(textA).toContain('Click a square to move.');
      expect(textB).toContain('Click a square to move.');

      expect(textA).toBe(textB);

      document.querySelectorAll('.custom-ui-panel').forEach(el => el.remove());
      document.querySelectorAll('table').forEach(el => el.remove());
    });
  });

  describe('positioning (WR-01: actual height, WR-02: caret offset)', () => {
    it('WR-01: popover renders below trigger when there is enough viewport space', async () => {
      Object.defineProperty(window, 'innerHeight', { value: 768, configurable: true, writable: true });

      const wrapper = mountPopover({
        actionName: 'move',
        triggerLabel: 'Move',
        helpText: 'Move to an adjacent tile.',
      });

      await wrapper.find('.action-help-btn').trigger('pointerenter', { pointerType: 'mouse' });
      await nextTick();
      await nextTick(); // second tick for Phase 2 position update

      const tooltip = wrapper.find('[role="tooltip"]');
      expect(tooltip.exists()).toBe(true);
      expect(wrapper.find('.ahp-caret--top').exists()).toBe(true);
      expect(wrapper.find('.ahp-caret--bottom').exists()).toBe(false);

      wrapper.unmount();
    });

    it('WR-01: popover flips above trigger when viewport has no room below (mocked offsetHeight)', async () => {
      const originalInnerHeight = window.innerHeight;
      Object.defineProperty(window, 'innerHeight', { value: 200, configurable: true, writable: true });

      const wrapper = mountPopover({
        actionName: 'cast',
        triggerLabel: 'Cast',
        helpText: 'Cast a powerful spell.',
      });

      const triggerEl = wrapper.find('.action-help-btn').element as HTMLButtonElement;
      const origRect = triggerEl.getBoundingClientRect.bind(triggerEl);
      vi.spyOn(triggerEl, 'getBoundingClientRect').mockReturnValue({
        top: 180, bottom: 190, left: 50, right: 74, width: 24, height: 10,
        x: 50, y: 180, toJSON: origRect().toJSON ?? (() => ({})),
      } as DOMRect);

      await wrapper.find('.action-help-btn').trigger('pointerenter', { pointerType: 'mouse' });
      await nextTick();

      const popoverEl = document.querySelector('.action-help-popover') as HTMLElement | null;
      if (popoverEl) {
        Object.defineProperty(popoverEl, 'offsetHeight', { value: 200, configurable: true });
      }

      await nextTick();

      const tooltip = wrapper.find('[role="tooltip"]');
      expect(tooltip.exists()).toBe(true);
      expect(wrapper.find('.ahp-caret--bottom').exists()).toBe(true);
      expect(wrapper.find('.ahp-caret--top').exists()).toBe(false);

      Object.defineProperty(window, 'innerHeight', { value: originalInnerHeight, configurable: true, writable: true });
      wrapper.unmount();
    });

    it('caps the popover to the room on its side, so help taller than the room scrolls instead of covering the "?" (#1454)', async () => {
      Object.defineProperty(window, 'innerHeight', { value: 768, configurable: true, writable: true });
      const wrapper = mountPopover({ actionName: 'move', triggerLabel: 'Move', helpText: 'Move.' });

      await wrapper.find('.action-help-btn').trigger('pointerenter', { pointerType: 'mouse' });
      await nextTick();
      await nextTick();

      // jsdom's trigger rect is all zeros, so the popover sits below it with 768 - 16 - 4 px of room.
      const popover = wrapper.find('[role="tooltip"]').element as HTMLElement;
      expect(popover.style.maxHeight).toBe('748px');
      wrapper.unmount();
    });

    it('a narrow popover by a "?" near the right edge still spans the "?", so the mouse can move straight into it (#1454)', async () => {
      Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true, writable: true });
      const wrapper = mountPopover({ actionName: 'move', triggerLabel: 'Move', helpText: 'Move.' });
      const triggerEl = wrapper.find('.action-help-btn').element as HTMLButtonElement;
      vi.spyOn(triggerEl, 'getBoundingClientRect').mockReturnValue({
        top: 100, bottom: 124, left: 970, right: 994, width: 24, height: 24, x: 970, y: 100, toJSON: () => ({}),
      } as DOMRect);

      const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(130);
      await wrapper.find('.action-help-btn').trigger('pointerenter', { pointerType: 'mouse' });
      await nextTick();
      await nextTick();
      width.mockRestore();

      expect((wrapper.find('.action-help-popover').element as HTMLElement).style.left).toBe(`${1000 - 130 - 8}px`);
      wrapper.unmount();
    });

    it('WR-02: caret --ahp-caret-left style is set on the caret span', async () => {
      const wrapper = mountPopover({
        actionName: 'defend',
        triggerLabel: 'Defend',
        helpText: 'Reduce incoming damage.',
      });

      // jsdom lays nothing out, so give the popover its real width.
      const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(240);
      await wrapper.find('.action-help-btn').trigger('pointerenter', { pointerType: 'mouse' });
      await nextTick();
      await nextTick();
      width.mockRestore();

      const caret = wrapper.find('.ahp-caret');
      expect(caret.exists()).toBe(true);
      const caretLeft = (caret.element as HTMLElement).style.getPropertyValue('--ahp-caret-left');
      // jsdom's getBoundingClientRect returns zeros, so caretLeft clamps to 12px.
      expect(caretLeft).toBe('12px');

      wrapper.unmount();
    });
  });
});
