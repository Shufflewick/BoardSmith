// @vitest-environment jsdom
// The die registry is a module singleton, so the no-dice case lives in its own file.
import { describe, it, expect } from 'vitest';
import { defineComponent, h } from 'vue';
import { mount } from '@vue/test-utils';
import { setDiePreviewComponent } from '../../dice/die-preview-registry.js';
import DieRenderer from './DieRenderer.vue';

const element = { id: 7, className: 'Die', name: 'red-die', attributes: { $type: 'die', sides: 8, value: 5 } };

describe('DieRenderer and the die registry', () => {
  it('draws the registered die with the element\'s face', () => {
    const RegisteredDie = defineComponent({
      props: { sides: Number, value: Number },
      setup: (props) => () => h('div', { class: 'registered-die' }, `d${props.sides}:${props.value}`),
    });
    setDiePreviewComponent(RegisteredDie);

    const wrapper = mount(DieRenderer, { props: { element } });

    expect(wrapper.find('.registered-die').text()).toBe('d8:5');
  });

  it('says a never-rolled die has no face yet, not "showing 0" (#892)', () => {
    const unrolled = { ...element, attributes: { ...element.attributes, value: 0 } };
    const wrapper = mount(DieRenderer, { props: { element: unrolled } });

    expect(wrapper.find('.die-container').attributes('aria-label')).toBe('red-die, d8 not rolled yet');
  });
});
