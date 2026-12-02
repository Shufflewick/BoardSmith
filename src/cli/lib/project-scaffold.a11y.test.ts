// @vitest-environment jsdom
import { defineComponent, h } from 'vue';
import { mount } from '@vue/test-utils';
import { describe, it, expect, afterEach } from 'vitest';

const Fixture = defineComponent({
  name: 'A11yFixture',
  render() {
    return h('button', { 'aria-label': 'Take the only available action' }, 'Act');
  },
});

describe('a11y example harness — attach/detach invariant (WR-01)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('mount WITHOUT attachTo yields a detached node (why the generated test must set attachTo)', () => {
    const wrapper = mount(Fixture);
    try {
      expect(document.body.contains(wrapper.element)).toBe(false);
    } finally {
      wrapper.unmount();
    }
  });

  it('mount WITH attachTo: document.body yields an attached node axe.run can scan', () => {
    const wrapper = mount(Fixture, { attachTo: document.body });
    try {
      expect(document.body.contains(wrapper.element)).toBe(true);
    } finally {
      wrapper.unmount();
    }
  });

  it('wrapper.unmount() detaches the node so it does not leak into the next test', () => {
    const wrapper = mount(Fixture, { attachTo: document.body });
    expect(document.body.contains(wrapper.element)).toBe(true);
    wrapper.unmount();
    expect(document.body.contains(wrapper.element)).toBe(false);
  });
});
