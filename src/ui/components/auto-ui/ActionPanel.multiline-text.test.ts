// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { nextTick } from 'vue';

import {
  mountPanelAt as panelAt,
  panelRuleFor as ruleFor,
  submitNumber,
  submitText as submit,
} from './action-panel-editor.test-helper.js';
import type { EnrichedActionMetadata } from '../../composables/useActionControllerTypes.js';

const setDescription: EnrichedActionMetadata = {
  name: 'setDescription',
  prompt: 'Describe your empire',
  selections: [
    {
      name: 'description',
      type: 'text',
      prompt: 'Empire description',
      maxLength: 1000,
      multiline: true,
    },
  ],
};

const setCreed: EnrichedActionMetadata = {
  name: 'setCreed',
  prompt: 'Set your creed',
  selections: [
    {
      name: 'creed',
      type: 'text',
      prompt: 'Your creed',
      minLength: 20,
      maxLength: 200,
      multiline: true,
    },
  ],
};

const setNickname: EnrichedActionMetadata = {
  name: 'setNickname',
  prompt: 'Pick a nickname',
  selections: [
    { name: 'nickname', type: 'text', prompt: 'Your nickname', maxLength: 20 },
  ],
};


describe('the multiline text editor (#229)', () => {
  it('draws a textarea instead of a single-line input', async () => {
    const { wrapper } = await panelAt(setDescription);
    expect(wrapper.find('.text-input textarea').exists()).toBe(true);
    expect(wrapper.find('.text-input input[type="text"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('leaves a field that did not ask for it on one line', async () => {
    const { wrapper } = await panelAt(setNickname);
    expect(wrapper.find('.text-input input[type="text"]').exists()).toBe(true);
    expect(wrapper.find('.text-input textarea').exists()).toBe(false);
    wrapper.unmount();
  });

  it('binds the prompt to the textarea as a real label', async () => {
    const { wrapper } = await panelAt(setDescription);
    const area = wrapper.find('.text-input textarea');
    const label = wrapper.find('.text-input label');
    expect(label.text()).toContain('Empire description');
    expect(label.attributes('for')).toBe(area.attributes('id'));
    expect(area.attributes('id')).toBeTruthy();
    wrapper.unmount();
  });

  it('carries the engine bound onto the control, so the limit is real', async () => {
    const { wrapper } = await panelAt(setDescription);
    expect(wrapper.find('.text-input textarea').attributes('maxlength')).toBe('1000');
    wrapper.unmount();
  });

  it('states the maximum through the count, with no hint repeating it', async () => {
    const { wrapper } = await panelAt(setDescription);
    expect(wrapper.find('.text-input .input-hint').exists()).toBe(false);
    expect(wrapper.find('.text-input .char-count').text()).toBe('0 of 1000 characters');
    wrapper.unmount();
  });

  it('fixes that hint for the single-line field too', async () => {
    const { wrapper } = await panelAt(setNickname);
    const hint = wrapper.find('.text-input .input-hint');
    expect(hint.text()).toContain('up to 20 characters');
    expect(hint.text()).not.toContain('?');
    wrapper.unmount();
  });

  it('still states a floor the count cannot express', async () => {
    const { wrapper } = await panelAt(setCreed);
    const hint = wrapper.find('.text-input .input-hint');
    expect(hint.text()).toContain('at least 20 characters');
    expect(hint.text()).not.toContain('?');
    expect(wrapper.find('.text-input .char-count').text()).toBe('0 of 200 characters');
    wrapper.unmount();
  });

  it('describes the field with its hint, so the rule is not sight-only', async () => {
    const { wrapper } = await panelAt(setCreed);
    const area = wrapper.find('.text-input textarea');
    const hintId = wrapper.find('.text-input .input-hint').attributes('id');
    expect(hintId).toBeTruthy();
    expect(area.attributes('aria-describedby')?.split(/\s+/)).toContain(hintId);
    wrapper.unmount();
  });

  it('counts characters, and describes the field with the count', async () => {
    const { wrapper } = await panelAt(setDescription);
    const area = wrapper.find('.text-input textarea');
    const count = wrapper.find('.text-input .char-count');
    expect(count.text()).toBe('0 of 1000 characters');
    await area.setValue('Ancient and long-lived.');
    expect(count.text()).toBe('23 of 1000 characters');
    const row = wrapper.find('.text-input .input-row');
    expect(row.element.querySelector('.char-count')).not.toBeNull();
    expect(area.attributes('aria-describedby')?.split(/\s+/)).toContain(count.attributes('id'));
    wrapper.unmount();
  });

  it('announces the limit at the moment a keystroke stops working', async () => {
    const { wrapper } = await panelAt(setCreed);
    const area = wrapper.find('.text-input textarea');
    const live = wrapper.find('.text-input [role="status"]');
    expect(live.exists()).toBe(true);
    expect(live.text()).toBe('');
    await area.setValue('x'.repeat(200));
    expect(live.text()).toContain('200 character limit');
    await area.setValue('x'.repeat(199));
    expect(live.text()).toBe('');
    wrapper.unmount();
  });

  it('reports a value the rules refuse, instead of doing nothing', async () => {
    const { wrapper, controller } = await panelAt(setCreed);
    await submit(wrapper, 'textarea', 'Too short.');
    const error = wrapper.find('.text-input .selection-error');
    expect(error.exists()).toBe(true);
    expect(error.text()).toContain('at least 20 characters');
    expect(controller.currentArgs.value.creed).toBeUndefined();
    wrapper.unmount();
  });

  it('scrolls the refusal into view inside the capped bar, in both editors (#1159)', async () => {
    // The bar caps its height and the message lands below Done, so it must be scrolled into view.
    const scroll = vi.mocked(Element.prototype.scrollIntoView);
    const recycle: EnrichedActionMetadata = {
      name: 'recycle',
      prompt: 'Recycle waste',
      selections: [{ name: 'waste', type: 'number', prompt: 'Waste', min: 3 }],
    };
    for (const press of [
      async () => {
        const { wrapper } = await panelAt(setCreed);
        await submit(wrapper, 'textarea', 'Too short.');
        return wrapper;
      },
      async () => {
        const { wrapper } = await panelAt(recycle);
        await submitNumber(wrapper, 1);
        return wrapper;
      },
    ]) {
      scroll.mockClear();
      const wrapper = await press();
      await nextTick();
      expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
      expect(scroll.mock.contexts[0]).toBe(wrapper.find('.selection-error').element);
      await wrapper.find('.done-button').trigger('click');
      await nextTick();
      expect(scroll).toHaveBeenCalledTimes(2);
      wrapper.unmount();
    }
  });

  it('associates that error with the field and marks it invalid', async () => {
    const { wrapper } = await panelAt(setCreed);
    await submit(wrapper, 'textarea', 'Too short.');
    const area = wrapper.find('.text-input textarea');
    const errorId = wrapper.find('.text-input .selection-error').attributes('id');
    expect(errorId).toBeTruthy();
    expect(area.attributes('aria-describedby')?.split(/\s+/)).toContain(errorId);
    expect(area.attributes('aria-invalid')).toBe('true');
    expect(wrapper.find('.text-input .selection-error').attributes('role')).toBe('alert');
    wrapper.unmount();
  });

  it('clears the error as soon as the player starts fixing it', async () => {
    const { wrapper } = await panelAt(setCreed);
    await submit(wrapper, 'textarea', 'Too short.');
    expect(wrapper.find('.text-input .selection-error').exists()).toBe(true);
    const area = wrapper.find('.text-input textarea');
    await area.setValue('Too short, but getting longer now.');
    expect(wrapper.find('.text-input .selection-error').exists()).toBe(false);
    expect(area.attributes('aria-invalid')).toBeUndefined();
    wrapper.unmount();
  });

  it('reports a refused single-line value the same way', async () => {
    const short: EnrichedActionMetadata = {
      name: 'setTag',
      prompt: 'Tag it',
      selections: [
        { name: 'tag', type: 'text', prompt: 'Tag', minLength: 4, maxLength: 8 },
      ],
    };
    const { wrapper } = await panelAt(short);
    await submit(wrapper, 'input[type="text"]', 'ab');
    expect(wrapper.find('.text-input .selection-error').text()).toContain('at least 4 characters');
    wrapper.unmount();
  });

  it('lets Enter insert a newline rather than submitting', async () => {
    const { wrapper, controller } = await panelAt(setDescription);
    const area = wrapper.find('.text-input textarea');
    await area.setValue('First line.');
    await area.trigger('keyup', { key: 'Enter' });
    await area.trigger('keydown', { key: 'Enter' });
    await nextTick();
    expect(controller.currentArgs.value.description).toBeUndefined();
    wrapper.unmount();
  });

  it('preserves the line breaks in the value it submits', async () => {
    const { wrapper, controller } = await panelAt(setDescription);
    const written = 'The first age.\n\nThe second age.\nAnd after that, nothing.';
    await submit(wrapper, 'textarea', written);
    expect(controller.currentArgs.value.description).toBe(written);
    wrapper.unmount();
  });

  it('declares a box with room to write in and a handle to resize it', () => {
    // jsdom lays nothing out, so this holds the CSS the file declares.
    const rule = ruleFor('.text-input textarea');
    expect(rule, 'the box is as wide as the editor').toMatch(/width:\s*100%/);
    expect(rule, 'the box is more than one line tall').toMatch(/min-height:\s*/);
    expect(rule, 'the player can make it taller').toMatch(/resize:\s*vertical/);
    expect(rule, 'the box claims a whole flex line').toMatch(/flex:\s*1 1 100%/);
    expect(ruleFor('.text-input-multiline .input-row')).toMatch(/flex-wrap:\s*wrap/);
  });

  it('gives the editor a whole row of the action bar to sit in', () => {
    // ActionPanel's wrappers are display: contents, so only this box's own flex basis makes it take the row.
    expect(ruleFor('.text-input-multiline')).toMatch(/flex:\s*1 1 100%/);
  });
});

describe('an editor opens empty on a new pick', () => {
  const twoFields: EnrichedActionMetadata = {
    name: 'describeThenName',
    prompt: 'Describe, then name',
    selections: [
      { name: 'description', type: 'text', prompt: 'Description', maxLength: 200, multiline: true },
      { name: 'nickname', type: 'text', prompt: 'Nickname', maxLength: 20 },
    ],
  };

  it('does not carry the last field\'s text into the next one', async () => {
    const { wrapper } = await panelAt(twoFields);
    await submit(wrapper, 'textarea', 'A long description, well over twenty characters.');
    await nextTick();
    const input = wrapper.find('.text-input input[type="text"]');
    expect(input.exists()).toBe(true);
    expect((input.element as HTMLInputElement).value).toBe('');
    wrapper.unmount();
  });

  it('does not carry a standing error into the next one either', async () => {
    const floored: EnrichedActionMetadata = {
      name: 'creedThenName',
      prompt: 'Creed, then name',
      selections: [
        { name: 'creed', type: 'text', prompt: 'Creed', minLength: 20, maxLength: 200, multiline: true },
        { name: 'nickname', type: 'text', prompt: 'Nickname', maxLength: 20 },
      ],
    };
    const { wrapper } = await panelAt(floored);
    await submit(wrapper, 'textarea', 'Too short.');
    expect(wrapper.find('.text-input .selection-error').exists()).toBe(true);
    await submit(wrapper, 'textarea', 'Long enough to be accepted by the rules.');
    await nextTick();
    expect(wrapper.find('.text-input .selection-error').exists()).toBe(false);
    wrapper.unmount();
  });
});
