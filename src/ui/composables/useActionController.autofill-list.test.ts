import { describe, it, expect } from 'vitest';
import { ref } from 'vue';
import { useActionController, type EnrichedActionMetadata } from './useActionController.js';
import { createMockSendAction } from './useActionController.test-helper.js';

const ONE = [{ value: 'x', display: 'X' }];

const metadata: Record<string, EnrichedActionMetadata> = {
  pickCards: {
    name: 'pickCards', prompt: 'Pick cards',
    selections: [{ name: 'cards', type: 'elements', prompt: 'Which?', validElements: [{ id: 7, display: 'Seven' }] }],
  },
  pickMany: {
    name: 'pickMany', prompt: 'Pick some',
    selections: [{ name: 'many', type: 'choice', prompt: 'Which?', choices: ONE, multiSelect: { min: 1, max: 2 } }],
  },
  pickOrder: {
    name: 'pickOrder', prompt: 'Order',
    selections: [{ name: 'order', type: 'choice', prompt: 'Which?', choices: ONE, orderedList: { min: 1, max: 2 } }],
  },
  pickNone: {
    name: 'pickNone', prompt: 'Allocate',
    selections: [{ name: 'none', type: 'choice', prompt: 'Which?', choices: ONE, multiSelect: { min: 0, max: 0 } }],
  },
  orderNone: {
    name: 'orderNone', prompt: 'Order none',
    selections: [{ name: 'none', type: 'choice', prompt: 'Which?', choices: ONE, orderedList: { min: 0, max: 0 } }],
  },
  pickTwo: {
    name: 'pickTwo', prompt: 'Pick two',
    selections: [{ name: 'two', type: 'choice', prompt: 'Which?', choices: ONE, multiSelect: { min: 2, max: 3 } }],
  },
  pickOne: {
    name: 'pickOne', prompt: 'Pick one',
    selections: [{ name: 'one', type: 'choice', prompt: 'Which?', choices: ONE }],
  },
};

async function autoFilled(action: string) {
  const sendAction = createMockSendAction();
  const controller = useActionController({
    sendAction,
    availableActions: ref(Object.keys(metadata)),
    actionMetadata: ref(metadata),
    isMyTurn: ref(true),
    autoFill: true,
    autoExecute: true,
  });
  await controller.start(action);
  await new Promise((r) => setTimeout(r, 0));
  return sendAction;
}

describe('auto-fill of a one-choice list pick (#769)', () => {
  it.each([
    ['pickCards', { cards: [7] }],
    ['pickMany', { many: ['x'] }],
    ['pickOrder', { order: ['x'] }],
    ['pickOne', { one: 'x' }],
  ])('%s sends %j', async (action, args) => {
    const sendAction = await autoFilled(action);
    expect(sendAction).toHaveBeenCalledTimes(1);
    expect(sendAction.mock.calls[0][1]).toEqual(args);
  });
});

describe('auto-fill of a list pick a list of one does not fit (#1562)', () => {
  it.each([
    ['pickNone', { none: [] }],
    ['orderNone', { none: [] }],
  ])('%s, whose max is 0, sends the empty list', async (action, args) => {
    const sendAction = await autoFilled(action);
    expect(sendAction).toHaveBeenCalledTimes(1);
    expect(sendAction.mock.calls[0][1]).toEqual(args);
  });

  it('a pick of at least two is left to the player, not sent the one choice', async () => {
    const sendAction = await autoFilled('pickTwo');
    expect(sendAction).not.toHaveBeenCalled();
  });
});

const held: Record<string, EnrichedActionMetadata> = {
  keep: {
    name: 'keep', prompt: 'Keep',
    selections: [{ name: 'card', type: 'choice', prompt: 'Which?', choices: ONE, autoFill: false }],
  },
  keepNone: {
    name: 'keepNone', prompt: 'Keep none',
    selections: [{ name: 'none', type: 'choice', prompt: 'Which?', choices: ONE, multiSelect: { min: 0, max: 0 }, autoFill: false }],
  },
  keepNoneYet: {
    name: 'keepNoneYet', prompt: 'Keep none yet',
    selections: [{ name: 'none', type: 'choice', prompt: 'Which?', choices: ONE, multiSelect: { min: 0, max: 0 }, boundsFollowAnswers: true, autoFill: false }],
  },
  draw: {
    name: 'draw', prompt: 'Draw', manual: true,
    selections: [{ name: 'source', type: 'choice', prompt: 'Which?', choices: ONE }],
  },
};

async function executedWithNoArgs(action: string, actions: Record<string, EnrichedActionMetadata>) {
  const sendAction = createMockSendAction();
  const controller = useActionController({
    sendAction,
    availableActions: ref(Object.keys(actions)),
    actionMetadata: ref(actions),
    isMyTurn: ref(true),
    autoFill: true,
  });
  await controller.execute(action, {});
  return sendAction.mock.calls[0]?.[1];
}

describe('execute() fills a missing pick by the same rules as a started action (#1721)', () => {
  it.each([
    ['keep', 'a pick declared autoFill: false'],
    ['draw', 'a pick of a .manual() action'],
  ])('leaves %s unsent: %s is not filled', async (action) => {
    expect(await executedWithNoArgs(action, held)).toBeUndefined();
  });

  it.each([
    ['pickCards', { cards: [7] }],
    ['pickMany', { many: ['x'] }],
    ['pickNone', { none: [] }],
    ['pickOne', { one: 'x' }],
  ])('sends %s as %j', async (action, args) => {
    expect(await executedWithNoArgs(action, metadata)).toEqual(args);
  });

  it('leaves a pick declared autoFill: false unsent when only the metadata says its max is 0, since earlier picks may raise it (#1919)', async () => {
    expect(await executedWithNoArgs('keepNoneYet', held)).toBeUndefined();
  });

  it('sends a pick declared autoFill: false as [] when its fixed bounds say max 0 (#1921)', async () => {
    expect(await executedWithNoArgs('keepNone', held)).toEqual({ none: [] });
  });

  it('does not let a same-named pick of another open action release a pick declared autoFill: false (#1919)', async () => {
    const actions: Record<string, EnrichedActionMetadata> = {
      open: {
        name: 'open', prompt: 'Open',
        selections: [{ name: 'none', type: 'choice', prompt: 'Which?', choices: ONE, multiSelect: { min: 0, max: 3 } }],
      },
      keep: {
        name: 'keep', prompt: 'Keep',
        selections: [{ name: 'none', type: 'choice', prompt: 'Which?', choices: ONE, multiSelect: { min: 0, max: 3 }, autoFill: false }],
      },
    };
    const sendAction = createMockSendAction();
    const controller = useActionController({
      sendAction,
      availableActions: ref(Object.keys(actions)),
      actionMetadata: ref(actions),
      isMyTurn: ref(true),
      autoFill: true,
      autoExecute: false,
      fetchPickChoices: async () => ({ success: true, choices: [], multiSelect: { min: 0, max: 0 } }),
    });
    await controller.start('open');
    await new Promise((r) => setTimeout(r, 0));

    await controller.execute('keep', {});

    expect(sendAction).not.toHaveBeenCalled();
  });

  it('does not release a pick declared autoFill: false on bounds the open run fetched for other answers (#1919)', async () => {
    const actions: Record<string, EnrichedActionMetadata> = {
      playCard: {
        name: 'playCard', prompt: 'Play',
        selections: [
          { name: 'card', type: 'choice', prompt: 'Card?', choices: [{ value: 'none', display: 'None' }, { value: 'one', display: 'One' }] },
          { name: 'targets', type: 'choice', prompt: 'Targets?', choices: [], multiSelect: { min: 0, max: 0 }, boundsFollowAnswers: true, autoFill: false },
        ],
      },
    };
    const sendAction = createMockSendAction();
    const controller = useActionController({
      sendAction,
      availableActions: ref(Object.keys(actions)),
      actionMetadata: ref(actions),
      isMyTurn: ref(true),
      autoFill: true,
      autoExecute: false,
      fetchPickChoices: async (_action, selection, _player, args) => selection === 'card'
        ? { success: true, choices: actions.playCard.selections[0].choices }
        : args.card === 'one'
          ? { success: true, choices: [{ value: 'base', display: 'Base' }], multiSelect: { min: 1, max: 1 } }
          : { success: true, choices: [], multiSelect: { min: 0, max: 0 } },
    });
    await controller.start('playCard');
    await controller.fill('card', 'none');
    await new Promise((r) => setTimeout(r, 0));

    await controller.execute('playCard', { card: 'one' });

    expect(sendAction).not.toHaveBeenCalled();
  });

  it('leaves a pick of at least two unsent', async () => {
    expect(await executedWithNoArgs('pickTwo', metadata)).toBeUndefined();
  });
});
