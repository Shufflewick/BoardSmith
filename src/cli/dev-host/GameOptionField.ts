import { defineComponent, h, vModelCheckbox, vModelSelect, vModelText, withDirectives } from 'vue';
import type { DevOptionDef } from './config-types.js';

interface GameOptionFieldProps {
  opt: DevOptionDef;
  testid: string;
  modelValue: unknown;
}

export default defineComponent((props: GameOptionFieldProps, { emit }) => () => {
  const { opt, testid } = props;
  const update = (value: unknown) => emit('update:modelValue', value);
  if (opt.choices) {
    const options = opt.choices.map((c) => h('option', { key: c.value, value: c.value, 'data-value': c.value }, c.label));
    return withDirectives(
      h('select', { class: 'dev-chrome__select', 'data-testid': testid, 'onUpdate:modelValue': update }, options),
      [[vModelSelect, props.modelValue]],
    );
  }
  if (opt.type === 'boolean') {
    return withDirectives(
      h('input', { type: 'checkbox', 'data-testid': testid, 'onUpdate:modelValue': update }),
      [[vModelCheckbox, props.modelValue]],
    );
  }
  if (opt.type === 'number') {
    // With no declared step the host takes any number, so the field must not refuse a fraction.
    const attrs = { type: 'number', min: opt.min, max: opt.max, step: opt.step ?? 'any', 'data-testid': testid };
    return withDirectives(h('input', { ...attrs, 'onUpdate:modelValue': update }), [[vModelText, props.modelValue, undefined, { number: true }]]);
  }
  return withDirectives(
    h('input', { type: 'text', 'data-testid': testid, 'onUpdate:modelValue': update }),
    [[vModelText, props.modelValue]],
  );
}, { props: ['opt', 'testid', 'modelValue'], emits: ['update:modelValue'] });
