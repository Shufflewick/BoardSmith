// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import GameHistory from './GameHistory.vue';

describe('the empty sentence belongs to the backend', () => {
  it('keeps the table\'s sentence by default', () => {
    const wrapper = mount(GameHistory, { props: { messages: [] } });
    expect(wrapper.find('.no-messages').text()).toBe('No activity yet');
  });

  it('says what a world\'s silence actually means when asked to', () => {
    const wrapper = mount(GameHistory, {
      props: { messages: [], emptyText: 'Nothing has been said since you arrived' },
    });
    expect(wrapper.find('.no-messages').text()).toBe('Nothing has been said since you arrived');
  });

  it('shows no sentence at all once there is something to read', () => {
    const wrapper = mount(GameHistory, {
      props: { messages: [{ text: 'The fire gutters.' }], emptyText: 'x' },
    });
    expect(wrapper.find('.no-messages').exists()).toBe(false);
  });
});
