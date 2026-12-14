// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick, ref } from 'vue';
import { useActionController } from '../../composables/useActionController.js';
import type { EnrichedActionMetadata } from '../../composables/useActionController.js';
import ActionPanel from './ActionPanel.vue';
import { shouldDeferChoicePickToBoard } from './action-panel-helpers.js';
import { GAME_CONTEXT_KEYS } from '../../composables/useGameContext.js';

const offersAll = () => true;

const twoStepMoveAction: EnrichedActionMetadata = {
  name: 'twoStepMove',
  prompt: 'Move',
  selections: [
    { name: 'piece', type: 'element', prompt: 'Pick a piece' },
    {
      name: 'destination',
      type: 'choice',
      prompt: 'Pick destination',
      filterBy: { key: 'pieceId', selectionName: 'piece' },
    },
  ],
};

const notationChoiceAction: EnrichedActionMetadata = {
  name: 'notationChoice',
  prompt: 'Place',
  selections: [
    {
      name: 'destination',
      type: 'choice',
      prompt: 'Pick destination',
      choices: [
        {
          value: { toNotation: 'a5' },
          display: 'a5',
          refs: [{ ref: { notation: 'a5' }, role: 'target' as const }],
        },
        {
          value: { toNotation: 'c5' },
          display: 'c5',
          refs: [{ ref: { notation: 'c5' }, role: 'target' as const }],
        },
      ],
    },
  ],
};

function sendActionFixture(optional: string | undefined): EnrichedActionMetadata {
  return {
    name: 'send',
    prompt: 'Send',
    selections: [
      { name: 'to', type: 'text', prompt: 'Who is it for?' },
      { name: 'recipient', type: 'choice', prompt: 'Who exactly?', optional },
      { name: 'message', type: 'text', prompt: 'What does it say?' },
    ],
  };
}

describe('ActionPanel interaction tests', () => {
  let sendAction: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    sendAction = vi.fn().mockResolvedValue({ success: true });
  });

  it('C1: ActionPanel re-renders destination choices after async fetch (Bug C reactivity)', async () => {
    let resolveDestination!: (result: { success: boolean; choices: Array<{ value: unknown; display: string }> }) => void;
    const destinationFetchPromise = new Promise<{ success: boolean; choices: Array<{ value: unknown; display: string }> }>(
      resolve => { resolveDestination = resolve; }
    );

    const fetchPickChoices = vi.fn((_action: string, selectionName: string) => {
      if (selectionName === 'piece') {
        return Promise.resolve({ success: true, validElements: [{ id: 77 }, { id: 78 }] });
      }
      return destinationFetchPromise;
    });

    const controller = useActionController({
      sendAction,
      availableActions: ref(['twoStepMove']),
      actionMetadata: ref({ twoStepMove: twoStepMoveAction }),
      isMyTurn: ref(true),
      autoFill: false,
      autoExecute: false,
      fetchPickChoices,
    });

    // Not awaited, so the destination fetch is still out when the panel mounts.
    void controller.start('twoStepMove', { args: { piece: 77 } });

    await nextTick();

    const wrapper = mount(ActionPanel, {
      global: {
        provide: { [GAME_CONTEXT_KEYS.actionController as symbol]: controller },
      },
      props: {
        availableActions: ['twoStepMove'],
        isMyTurn: true,
      },
    });

    expect(controller.currentPick.value?.name).toBe('destination');

    resolveDestination({
      success: true,
      choices: [
        { value: { pieceId: 77, toNotation: 'a5' }, display: 'a5' },
        { value: { pieceId: 77, toNotation: 'c5' }, display: 'c5' },
      ],
    });
    await nextTick();
    await nextTick();

    expect(wrapper.text()).not.toContain('No options available');
    expect(wrapper.text()).toContain('a5');
    expect(wrapper.text()).toContain('c5');
  });

  it('C2: filterBy destination with all notation-anchored choices does not claim "No options available"', async () => {
    let resolveDestination!: (result: { success: boolean; choices: Array<{ value: unknown; display: string; refs: Array<{ ref: { notation: string }; role: 'target' }> }> }) => void;
    const destinationFetchPromise = new Promise<{ success: boolean; choices: Array<{ value: unknown; display: string; refs: Array<{ ref: { notation: string }; role: 'target' }> }> }>(
      resolve => { resolveDestination = resolve; }
    );

    const fetchPickChoices = vi.fn((_action: string, selectionName: string) => {
      if (selectionName === 'piece') {
        return Promise.resolve({ success: true, validElements: [{ id: 77 }] });
      }
      return destinationFetchPromise;
    });

    const controller = useActionController({
      sendAction,
      availableActions: ref(['twoStepMove']),
      actionMetadata: ref({ twoStepMove: twoStepMoveAction }),
      isMyTurn: ref(true),
      autoFill: false,
      autoExecute: false,
      fetchPickChoices,
    });

    void controller.start('twoStepMove', { args: { piece: 77 } });
    await nextTick();

    const wrapper = mount(ActionPanel, {
      global: { provide: { [GAME_CONTEXT_KEYS.actionController as symbol]: controller } },
      props: { availableActions: ['twoStepMove'], isMyTurn: true },
    });

    expect(controller.currentPick.value?.name).toBe('destination');

    resolveDestination({
      success: true,
      choices: [
        { value: { pieceId: 77, toNotation: 'a5' }, display: 'a5', refs: [{ ref: { notation: 'a5' }, role: 'target' }] },
        { value: { pieceId: 77, toNotation: 'c5' }, display: 'c5', refs: [{ ref: { notation: 'c5' }, role: 'target' }] },
      ],
    });
    await nextTick();
    await nextTick();

    expect(wrapper.text()).not.toContain('No options available');
    expect(wrapper.text()).toContain('a5');
    expect(wrapper.text()).toContain('c5');
  });

  it('C3: clicking an anchored destination button resolves THAT choice and submits the action', async () => {
    let resolveDestination!: (result: { success: boolean; choices: Array<{ value: unknown; display: string; refs: Array<{ ref: { notation: string }; role: 'target' }> }> }) => void;
    const destinationFetchPromise = new Promise<{ success: boolean; choices: Array<{ value: unknown; display: string; refs: Array<{ ref: { notation: string }; role: 'target' }> }> }>(
      resolve => { resolveDestination = resolve; }
    );

    const fetchPickChoices = vi.fn((_action: string, selectionName: string) => {
      if (selectionName === 'piece') {
        return Promise.resolve({ success: true, validElements: [{ id: 77 }] });
      }
      return destinationFetchPromise;
    });

    const controller = useActionController({
      sendAction,
      availableActions: ref(['twoStepMove']),
      actionMetadata: ref({ twoStepMove: twoStepMoveAction }),
      isMyTurn: ref(true),
      autoFill: false,
      autoExecute: true,
      fetchPickChoices,
    });

    void controller.start('twoStepMove', { args: { piece: 77 } });
    await nextTick();

    const wrapper = mount(ActionPanel, {
      global: { provide: { [GAME_CONTEXT_KEYS.actionController as symbol]: controller } },
      props: { availableActions: ['twoStepMove'], isMyTurn: true },
    });

    expect(controller.currentPick.value?.name).toBe('destination');

    resolveDestination({
      success: true,
      choices: [
        { value: { pieceId: 77, toNotation: 'a5' }, display: 'a5', refs: [{ ref: { notation: 'f6' }, role: 'source' }, { ref: { notation: 'a5' }, role: 'target' }] },
        { value: { pieceId: 77, toNotation: 'c5' }, display: 'c5', refs: [{ ref: { notation: 'f6' }, role: 'source' }, { ref: { notation: 'c5' }, role: 'target' }] },
      ] as never,
    });
    await nextTick();
    await nextTick();

    const c5Button = wrapper.findAll('button.anchored-choice-btn').find(b => b.text() === 'c5');
    expect(c5Button, 'c5 anchored destination button should render').toBeTruthy();
    await c5Button!.trigger('click');
    await nextTick();
    await nextTick();

    expect(sendAction).toHaveBeenCalledTimes(1);
    const [, submittedArgs] = sendAction.mock.calls[0];
    expect(submittedArgs.piece).toBe(77);
    expect((submittedArgs.destination as { toNotation: string }).toNotation).toBe('c5');
  });

  it('D1: a small notation choice pick stays in the panel, with a button per destination', async () => {
    const controller = useActionController({
      sendAction,
      availableActions: ref(['notationChoice']),
      actionMetadata: ref({ notationChoice: notationChoiceAction }),
      isMyTurn: ref(true),
      autoFill: false,
      autoExecute: false,
    });

    await controller.start('notationChoice');
    await nextTick();

    expect(controller.currentPick.value?.type).toBe('choice');

    expect(controller.validElements.value).toEqual([]);
    expect(shouldDeferChoicePickToBoard(controller.currentChoices.value, offersAll)).toBe(false);

    const wrapper = mount(ActionPanel, {
      global: {
        provide: { [GAME_CONTEXT_KEYS.actionController as symbol]: controller },
      },
      props: {
        availableActions: ['notationChoice'],
        isMyTurn: true,
      },
    });

    expect(wrapper.findAll('button.anchored-choice-btn').map((b) => b.text())).toEqual(['a5', 'c5']);
    expect(wrapper.find('.board-handoff-btn').exists()).toBe(false);
  });
  async function mountEmptyRecipient(optional: string | undefined) {
    const controller = useActionController({
      sendAction,
      availableActions: ref(['send']),
      actionMetadata: ref({ send: sendActionFixture(optional) }),
      isMyTurn: ref(true),
      autoFill: false,
      autoExecute: false,
      fetchPickChoices: vi.fn().mockResolvedValue({ success: true, choices: [] }),
    });
    await controller.start('send', { args: { to: 'zzz-nobody' } });
    await nextTick();
    expect(controller.currentPick.value?.name).toBe('recipient');
    const wrapper = mount(ActionPanel, {
      global: { provide: { [GAME_CONTEXT_KEYS.actionController as symbol]: controller } },
      props: { availableActions: ['send'], isMyTurn: true },
    });
    return { controller, wrapper };
  }

  it('an optional choice pick with no choices shows its prompt and a skip button that moves on', async () => {
    const { controller, wrapper } = await mountEmptyRecipient('skip');

    const panel = wrapper.find('.selection-input');
    expect(panel.text()).toContain('Who exactly?');
    expect(panel.text()).toContain('(optional)');
    const skip = panel.find('button.skip-btn');
    expect(skip.text()).toBe('skip');

    await skip.trigger('click');
    await nextTick();
    expect(controller.currentPick.value?.name).toBe('message');
  });

  it('a required choice pick with no choices shows its prompt and says no options are available', async () => {
    const { wrapper } = await mountEmptyRecipient(undefined);

    const panel = wrapper.find('.selection-input');
    expect(panel.text()).toContain('Who exactly?');
    expect(panel.text()).toContain('No options available');
  });

  type Offer = Pick<EnrichedActionMetadata['selections'][number], 'type' | 'choices' | 'validElements'>;
  it.each<{ pick: string; max: number; offer: Offer }>([
    { pick: 'min-0 max-3 choice (#1555)', max: 3, offer: { type: 'choice', choices: ['a', 'b', 'c'].map((v) => ({ value: v, display: v })) } },
    { pick: 'min-0 max-0 choice (#1568)', max: 0, offer: { type: 'choice', choices: [{ value: 'wyvern', display: 'wyvern' }] } },
    { pick: 'min-0 max-0 empty elements (#1568)', max: 0, offer: { type: 'elements', validElements: [] } },
  ])('Done on a $pick multiSelect with nothing ticked submits the empty set and moves on', async ({ max, offer }) => {
    const hire: EnrichedActionMetadata = {
      name: 'hire',
      prompt: 'Hire',
      selections: [
        { name: 'picks', prompt: `Hire up to ${max}`, multiSelect: { min: 0, max }, ...offer },
        { name: 'message', type: 'text', prompt: 'What does it say?' },
      ],
    };
    const controller = useActionController({
      sendAction,
      availableActions: ref(['hire']),
      actionMetadata: ref({ hire }),
      isMyTurn: ref(true),
      autoFill: false,
      autoExecute: false,
    });
    await controller.start('hire');
    const wrapper = mount(ActionPanel, {
      global: { provide: { [GAME_CONTEXT_KEYS.actionController as symbol]: controller } },
      props: { availableActions: ['hire'], isMyTurn: true },
    });
    await nextTick();

    await wrapper.find('button.done-button').trigger('click');
    await nextTick();

    expect(controller.currentArgs.value.picks).toEqual([]);
    expect(controller.currentPick.value?.name).toBe('message');
  });

  it('a multiSelect allowing no picks says so on each choice (#2004)', async () => {
    const keep: EnrichedActionMetadata = {
      name: 'keep',
      prompt: 'Keep',
      selections: [{ name: 'picks', type: 'choice', prompt: 'Keep', multiSelect: { min: 0, max: 0 }, choices: [{ value: 'a', display: 'a' }] }],
    };
    const controller = useActionController({
      sendAction, availableActions: ref(['keep']), actionMetadata: ref({ keep }), isMyTurn: ref(true), autoFill: false, autoExecute: false,
    });
    await controller.start('keep');
    const wrapper = mount(ActionPanel, {
      global: { provide: { [GAME_CONTEXT_KEYS.actionController as symbol]: controller } },
      props: { availableActions: ['keep'], isMyTurn: true },
    });
    await nextTick();

    expect(wrapper.find('label.multi-select-choice').attributes('data-bs-disabled-reason')).toBe('This choice allows no picks.');
  });

  it('a fixed-count multiSelect with confirm waits for Done after the last tick (#1789)', async () => {
    const discard: EnrichedActionMetadata = {
      name: 'discard',
      prompt: 'Discard',
      selections: [{
        name: 'picks',
        type: 'choice',
        prompt: 'Discard 2',
        multiSelect: { min: 2, max: 2, confirm: true },
        choices: ['a', 'b', 'c'].map((v) => ({ value: v, display: v })),
      }],
    };
    const controller = useActionController({
      sendAction,
      availableActions: ref(['discard']),
      actionMetadata: ref({ discard }),
      isMyTurn: ref(true),
      autoFill: false,
    });
    await controller.start('discard');
    const wrapper = mount(ActionPanel, {
      global: { provide: { [GAME_CONTEXT_KEYS.actionController as symbol]: controller } },
      props: { availableActions: ['discard'], isMyTurn: true },
    });
    await nextTick();

    const boxes = wrapper.findAll('.multi-select-choice input');
    await boxes[0]!.trigger('click');
    await boxes[1]!.trigger('click');
    await nextTick();
    expect(sendAction).not.toHaveBeenCalled();

    await wrapper.find('button.done-button').trigger('click');
    await vi.waitFor(() => expect(sendAction).toHaveBeenCalledWith('discard', { picks: ['a', 'b'] }));
  });
});
