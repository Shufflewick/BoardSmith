// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';

import {
  mountPanelAt as panelAt,
  panelRuleFor as ruleFor,
} from './action-panel-editor.test-helper.js';
import type { EnrichedActionMetadata } from '../../composables/useActionControllerTypes.js';

const recycle: EnrichedActionMetadata = {
  name: 'recycle',
  prompt: 'Recycle waste',
  selections: [
    { name: 'waste', type: 'number', prompt: 'Waste to recycle', min: 1, integer: true },
  ],
};

const anyNumber: EnrichedActionMetadata = {
  name: 'wager',
  prompt: 'Place a wager',
  selections: [
    { name: 'amount', type: 'number', prompt: 'How much' },
  ],
};

const rename: EnrichedActionMetadata = {
  name: 'rename',
  prompt: 'Rename the colony',
  selections: [
    { name: 'title', type: 'text', prompt: 'What to call it', minLength: 1, maxLength: 24 },
  ],
};

describe('the number editor says what it is asking for (#199)', () => {
  it('renders the selection prompt, not just the range', async () => {
    const { wrapper } = await panelAt(recycle);
    expect(wrapper.find('.number-input .selection-prompt').text()).toContain('Waste to recycle');
    wrapper.unmount();
  });

  it('binds that prompt to the input as a real label', async () => {
    const { wrapper } = await panelAt(recycle);
    const input = wrapper.find('.number-input input');
    const label = wrapper.find('.number-input label');
    expect(label.exists()).toBe(true);
    expect(label.attributes('for')).toBe(input.attributes('id'));
    expect(input.attributes('id')).toBeTruthy();
    wrapper.unmount();
  });

  it('keeps the range hint, which is not a label but is still the rule', async () => {
    const { wrapper } = await panelAt(recycle);
    const hint = wrapper.find('.number-input .input-hint').text();
    expect(hint).toBe('(at least 1, whole numbers)');
    expect(hint).not.toContain('?');
    wrapper.unmount();
  });

  it('draws no hint at all for a pick with no rule to state', async () => {
    const { wrapper } = await panelAt(anyNumber);
    expect(wrapper.find('.number-input .input-hint').exists()).toBe(false);
    wrapper.unmount();
  });

  it('the text editor gets the same treatment', async () => {
    const { wrapper } = await panelAt(rename);
    expect(wrapper.find('.text-input .selection-prompt').text()).toContain('What to call it');
    const input = wrapper.find('.text-input input');
    expect(wrapper.find('.text-input label').attributes('for')).toBe(input.attributes('id'));
    wrapper.unmount();
  });

  it('lays the editor out down the page, with room for the focus ring', async () => {
    // The focus ring is a box-shadow drawn outside the border box, so no margin can be relied on to clear it.
    for (const selector of ['.number-input', '.text-input']) {
      const rule = ruleFor(selector);
      expect(rule, `${selector} states its direction`).toMatch(/flex-direction:\s*column/);
      expect(rule, `${selector} states the space between its rows`).toMatch(/gap:\s*/);
    }
    expect(ruleFor('.input-hint')).not.toMatch(/margin-bottom/);
  });
});
