// @vitest-environment jsdom

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { defineComponent } from 'vue';
import { mount } from '@vue/test-utils';
import { vDisabledReason } from '../directives/vDisabledReason.js';
import { useDisabledReasonTooltip, hideDisabledReason } from './useDisabledReasonTooltip.js';

const tooltip = useDisabledReasonTooltip();

let frame: HTMLIFrameElement;
let frameDoc: Document;

function mountInFrame(reason: string) {
  return mount(
    defineComponent({
      directives: { disabledReason: vDisabledReason },
      props: { reason: { type: String, required: true } },
      template: `<button v-disabled-reason="reason">march</button>`,
    }),
    { props: { reason }, attachTo: frameDoc.body }
  );
}

function tabTo(el: HTMLElement): void {
  frameDoc.dispatchEvent(new (frameDoc.defaultView as Window & typeof globalThis).KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
  el.dispatchEvent(new FocusEvent('focus'));
}

describe('disabled-reason tooltip across the GameShell iframe boundary', () => {
  beforeEach(() => {
    hideDisabledReason();
    frame = document.createElement('iframe');
    document.body.appendChild(frame);
    frameDoc = frame.contentDocument as Document;
  });

  afterEach(() => {
    hideDisabledReason();
    frame.remove();
  });

  it('closes when the player clicks the page outside the frame', () => {
    const wrapper = mountInFrame('A ravine blocks your way.');
    const btn = wrapper.find('button').element as HTMLElement;

    tabTo(btn);
    expect(tooltip.text.value).toBe('A ravine blocks your way.');

    // The parent's pointerdown never reaches the frame; only the frame window's own blur crosses (#266).
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    (frame.contentWindow as Window).dispatchEvent(new FocusEvent('blur'));

    expect(tooltip.text.value).toBe(null);
    wrapper.unmount();
  });

  it('leaves the bubble up while the player is still inside the frame', () => {
    const wrapper = mountInFrame('The sea blocks your way.');
    const btn = wrapper.find('button').element as HTMLElement;

    tabTo(btn);
    btn.dispatchEvent(new Event('pointerdown', { bubbles: true }));

    expect(tooltip.text.value).toBe('The sea blocks your way.');
    wrapper.unmount();
  });

  it('stops listening to a frame it no longer describes a control in', () => {
    const wrapper = mountInFrame('Blocked.');
    const btn = wrapper.find('button').element as HTMLElement;

    tabTo(btn);
    hideDisabledReason();
    expect(tooltip.text.value).toBe(null);

    // A stale listener from the old frame would dismiss bubbles that have nothing to do with it.
    const top = document.createElement('button');
    document.body.appendChild(top);
    const topWrapper = mount(
      defineComponent({
        directives: { disabledReason: vDisabledReason },
        template: `<button v-disabled-reason="'Still blocked.'">rest</button>`,
      }),
      { attachTo: document.body }
    );
    (topWrapper.find('button').element as HTMLElement).dispatchEvent(
      new Event('mouseenter', { bubbles: true })
    );
    expect(tooltip.text.value).toBe('Still blocked.');

    (frame.contentWindow as Window).dispatchEvent(new FocusEvent('blur'));

    expect(tooltip.text.value).toBe('Still blocked.');
    top.remove();
    topWrapper.unmount();
    wrapper.unmount();
  });
});
