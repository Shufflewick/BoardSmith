// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import type { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { panelsOver } from './action-panel-editor.test-helper.js';
import type { EnrichedActionMetadata } from '../../composables/useActionControllerTypes.js';
import { documentHasFocus } from './document-has-focus.test-helper.js';

documentHasFocus();

const DESCRIBE: EnrichedActionMetadata = {
  name: 'describeEmpire',
  prompt: 'Describe empire',
  selections: [
    { name: 'description', type: 'text', prompt: 'Empire description', maxLength: 1000, multiline: true },
  ],
};

const RECYCLE: EnrichedActionMetadata = {
  name: 'recycle',
  prompt: 'Recycle waste',
  selections: [{ name: 'waste', type: 'number', prompt: 'Waste to recycle', min: 1, integer: true }],
};

const NICKNAME: EnrichedActionMetadata = {
  name: 'setNickname',
  prompt: 'Set nickname',
  selections: [{ name: 'description', type: 'text', prompt: 'Nickname', maxLength: 20 }],
};

const LACUNA: EnrichedActionMetadata[] = [
  { name: 'construct', prompt: 'Construct building', order: 10, selections: [] },
  { name: 'dumpOre', prompt: 'Dump ore', group: ['Dump'], order: 30, selections: [] },
  { name: 'dumpFood', prompt: 'Dump food', group: ['Dump'], order: 31, selections: [] },
  { name: 'renamePlanet', prompt: 'Rename planet', group: ['More', 'Empire settings'], order: 90, selections: [] },
  { name: 'describeEmpire', prompt: 'Describe empire', group: ['More', 'Empire settings'], order: 91, selections: [] },
  { name: 'skipMission', prompt: 'Skip mission', group: ['More'], order: 95, selections: [] },
];

describe('a draft survives the panel being unmounted (#235)', () => {
  it('gives a multiline field back the prose that was in it', async () => {
    const { controller, mountPanel } = panelsOver([DESCRIBE]);
    await controller.start(DESCRIBE.name, {});

    const first = await mountPanel();
    const box = first.find('.text-input textarea');
    await box.setValue('A draft nobody meant to throw away.');
    first.unmount();

    const second = await mountPanel();
    expect((second.find('.text-input textarea').element as HTMLTextAreaElement).value)
      .toBe('A draft nobody meant to throw away.');
    second.unmount();
  });

  it('gives a number field back the number that was in it', async () => {
    const { controller, mountPanel } = panelsOver([RECYCLE]);
    await controller.start(RECYCLE.name, {});

    const first = await mountPanel();
    await first.find('.number-input input').setValue('7');
    first.unmount();

    const second = await mountPanel();
    expect((second.find('.number-input input').element as HTMLInputElement).value).toBe('7');
    second.unmount();
  });

  it('survives being unmounted and mounted again more than once', async () => {
    const { controller, mountPanel } = panelsOver([DESCRIBE]);
    await controller.start(DESCRIBE.name, {});

    const first = await mountPanel();
    await first.find('.text-input textarea').setValue('Still here.');
    first.unmount();

    for (let round = 0; round < 3; round++) {
      const wrapper = await mountPanel();
      expect((wrapper.find('.text-input textarea').element as HTMLTextAreaElement).value)
        .toBe('Still here.');
      wrapper.unmount();
    }
  });

  it('does not put the draft into a different action asking the same name', async () => {
    const { controller, mountPanel } = panelsOver([DESCRIBE, NICKNAME]);
    await controller.start(DESCRIBE.name, {});

    const first = await mountPanel();
    await first.find('.text-input textarea').setValue('x'.repeat(200));
    first.unmount();

    controller.cancel();
    await controller.start(NICKNAME.name, {});
    const second = await mountPanel();
    expect((second.find('.text-input input[type="text"]').element as HTMLInputElement).value)
      .toBe('');
    second.unmount();
  });

  it('opens empty after the value has been submitted', async () => {
    const { controller, mountPanel } = panelsOver([DESCRIBE]);
    await controller.start(DESCRIBE.name, {});

    const wrapper = await mountPanel();
    await wrapper.find('.text-input textarea').setValue('Submitted and done.');
    await wrapper.find('.text-input .done-button').trigger('click');
    await nextTick();
    wrapper.unmount();

    controller.cancel();
    await controller.start(DESCRIBE.name, {});
    const second = await mountPanel();
    expect((second.find('.text-input textarea').element as HTMLTextAreaElement).value).toBe('');
    second.unmount();
  });

  it('does not bring back the refusal message, which was about a press and not a value', async () => {
    const { controller, mountPanel } = panelsOver([NICKNAME]);
    await controller.start(NICKNAME.name, {});

    const first = await mountPanel();
    const field = first.find('.text-input input[type="text"]');
    await field.setValue('x'.repeat(40));
    await first.find('.text-input .done-button').trigger('click');
    await nextTick();
    expect(first.find('.text-input .selection-error').exists()).toBe(true);
    first.unmount();

    const second = await mountPanel();
    expect(second.find('.text-input .selection-error').exists()).toBe(false);
    expect(second.find('.text-input input[type="text"]').attributes('aria-invalid')).toBeUndefined();
    second.unmount();
  });
});

const groupLabels = (wrapper: ReturnType<typeof mount>): string[] =>
  wrapper.findAll('[data-bs-action-group]').map((b) => b.attributes('data-bs-action-group')!);
const leafNames = (wrapper: ReturnType<typeof mount>): string[] =>
  wrapper.findAll('[data-bs-action]').map((b) => b.attributes('data-bs-action')!);

async function walkedTwoLevelsInThenGone(
  mountPanel: () => Promise<ReturnType<typeof mount>>,
): Promise<void> {
  const wrapper = await mountPanel();
  await wrapper.find('[data-bs-action-group="More"]').trigger('click');
  await wrapper.find('[data-bs-action-group="Empire settings"]').trigger('click');
  expect(leafNames(wrapper)).toEqual(['renamePlanet', 'describeEmpire']);
  wrapper.unmount();
}

describe('the open menu level survives the panel being unmounted (#228, #235)', () => {
  it('reopens at the level the player was standing in, not at the top', async () => {
    const { mountPanel } = panelsOver(LACUNA);
    await walkedTwoLevelsInThenGone(mountPanel);

    const second = await mountPanel();
    expect(leafNames(second)).toEqual(['renamePlanet', 'describeEmpire']);
    expect(second.find('.action-menu-label').text()).toBe('More / Empire settings');
    second.unmount();
  });

  it('still leaves the level whole when Back is pressed after a remount', async () => {
    const { mountPanel } = panelsOver(LACUNA);

    const first = await mountPanel();
    await first.find('[data-bs-action-group="Dump"]').trigger('click');
    first.unmount();

    const second = await mountPanel();
    expect(leafNames(second)).toEqual(['dumpOre', 'dumpFood']);
    await second.find('[data-bs-menu-back]').trigger('click');
    expect(groupLabels(second)).toEqual(['Dump', 'More']);
    second.unmount();
  });

  it('reopens at the deepest level that still exists when the group went away', async () => {
    const { availableActions, mountPanel } = panelsOver(LACUNA);
    await walkedTwoLevelsInThenGone(mountPanel);

    availableActions.value = ['construct', 'dumpOre', 'dumpFood', 'skipMission'];
    const second = await mountPanel();
    expect(second.find('.action-menu-label').text()).toBe('More');
    expect(leafNames(second)).toEqual(['skipMission']);
    second.unmount();
  });
});

describe('an availability change no longer re-mounts the idle list (#228, #235)', () => {
  it('keeps the focused action button, and the focus on it', async () => {
    const { mountPanel } = panelsOver(LACUNA);
    const wrapper = await mountPanel();
    const button = wrapper.find('[data-bs-action="construct"]').element as HTMLElement;
    button.focus();
    expect(document.activeElement).toBe(button);

    await wrapper.setProps({
      availableActions: [...LACUNA.map((a) => a.name), 'endTurn'],
    });
    await nextTick();

    expect(wrapper.find('[data-bs-action="construct"]').element).toBe(button);
    expect(document.activeElement).toBe(button);
    wrapper.unmount();
  });

  it('still puts focus somewhere when the focused button is the one that went away', async () => {
    const { mountPanel } = panelsOver(LACUNA);
    const wrapper = await mountPanel();
    (wrapper.find('[data-bs-action="construct"]').element as HTMLElement).focus();

    await wrapper.setProps({ availableActions: ['dumpOre', 'dumpFood'] });
    await nextTick();
    await nextTick();

    expect(document.activeElement).not.toBe(document.body);
    expect(wrapper.element.contains(document.activeElement)).toBe(true);
    wrapper.unmount();
  });
});
