// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ref, type Ref } from 'vue';
import {
  useActionController,
  type EnrichedActionMetadata,
} from './useActionController.js';
import { createMockSendAction, createTestMetadata, startHeld } from './useActionController.test-helper.js';

type ActionResolvedDetail = {
  action: string;
  success: boolean;
  seat: number;
  error?: string;
};

function captureActionResolvedEvents(): {
  events: CustomEvent<ActionResolvedDetail>[];
  cleanup: () => void;
} {
  const events: CustomEvent<ActionResolvedDetail>[] = [];
  const handler = (e: Event) => events.push(e as CustomEvent<ActionResolvedDetail>);
  window.addEventListener('boardsmith:action-resolved', handler);
  return {
    events,
    cleanup: () => window.removeEventListener('boardsmith:action-resolved', handler),
  };
}

describe('useActionController devtools CustomEvent (boardsmith:action-resolved)', () => {
  let sendAction: ReturnType<typeof createMockSendAction>;
  let availableActions: Ref<string[]>;
  let actionMetadata: ReturnType<typeof ref<Record<string, EnrichedActionMetadata> | undefined>>;
  let isMyTurn: Ref<boolean>;

  beforeEach(() => {
    sendAction = createMockSendAction();
    availableActions = ref([
      'endTurn',
      'playCard',
      'forcedPlay',
      'optionalDiscard',
      'optionalSingleChoice',
      'twoStepOptionalSecond',
      'movePiece',
      'attack',
      'discardMultiple',
      'twoStepSingle',
    ]);
    actionMetadata = ref(createTestMetadata());
    isMyTurn = ref(true);
  });

  it('dispatches boardsmith:action-resolved with success:true and no error key after execute() succeeds', async () => {
    const { events, cleanup } = captureActionResolvedEvents();

    const controller = useActionController({
      sendAction,
      availableActions,
      actionMetadata,
      isMyTurn,
      playerSeat: ref(2),
    });

    await controller.execute('playCard', { card: 2 });

    cleanup();
    expect(events).toHaveLength(1);
    expect(events[0].detail.action).toBe('playCard');
    expect(events[0].detail.success).toBe(true);
    expect(events[0].detail.seat).toBe(2);
    expect('error' in events[0].detail).toBe(false);
  });

  it('dispatches boardsmith:action-resolved with success:false and error when execute() fails', async () => {
    sendAction.mockResolvedValueOnce({ success: false, error: 'Server rejected the move' });

    const { events, cleanup } = captureActionResolvedEvents();

    const controller = useActionController({
      sendAction,
      availableActions,
      actionMetadata,
      isMyTurn,
      playerSeat: ref(0),
    });

    await controller.execute('endTurn');

    cleanup();
    expect(events).toHaveLength(1);
    expect(events[0].detail.action).toBe('endTurn');
    expect(events[0].detail.success).toBe(false);
    expect(events[0].detail.error).toBe('Server rejected the move');
    expect(events[0].detail.seat).toBe(0);
  });

  it('dispatches with the correct (non-empty) action name on selection-step completion (capture-before-null)', async () => {
    const pickStep = vi.fn().mockResolvedValue({
      success: true,
      actionComplete: true,
    });

    const heldMeta: Record<string, EnrichedActionMetadata> = {
      singleStepAction: {
        name: 'singleStepAction',
        prompt: 'Pick a target',
        selections: [
          {
            name: 'target',
            type: 'choice',
            prompt: 'Select target',
            choices: [
              { value: 'a', display: 'Alpha' },
              { value: 'b', display: 'Beta' },
              { value: 'c', display: 'Gamma' },
            ],
          },
        ],
      },
    };

    actionMetadata.value = { ...createTestMetadata(), ...heldMeta };
    const heldFollowUp = ref<{ action: string } | undefined>(undefined);
    const controller = useActionController({
      sendAction,
      availableActions,
      actionMetadata,
      isMyTurn,
      autoExecute: false,
      playerSeat: ref(1),
      pickStep,
      heldFollowUp,
    });

    await startHeld(heldFollowUp, 'singleStepAction');

    const { events, cleanup } = captureActionResolvedEvents();

    const fillResult = await controller.fill('target', 'a');
    cleanup();

    expect(fillResult.valid).toBe(true);
    expect(controller.currentAction.value).toBeNull();

    expect(events).toHaveLength(1);

    expect(events[0].detail.action).toBe('singleStepAction');
    expect(events[0].detail.action).not.toBe('');
    expect(events[0].detail.success).toBe(true);
    expect(events[0].detail.seat).toBe(1);
  });

  it('dispatches on selection-step completion EVEN WHEN the action chains a followUp (go-fish ask regression)', async () => {
    const pickStep = vi.fn().mockResolvedValue({
      success: true,
      actionComplete: true,
      followUp: { action: 'ask', args: {} },
    });

    const askMeta: Record<string, EnrichedActionMetadata> = {
      ask: {
        name: 'ask',
        prompt: 'Ask for a rank',
        selections: [
          {
            name: 'rank',
            type: 'choice',
            prompt: 'Which rank?',
            choices: [
              { value: 'K', display: 'King' },
              { value: 'Q', display: 'Queen' },
            ],
          },
        ],
      },
    };

    actionMetadata.value = { ...createTestMetadata(), ...askMeta };
    const heldFollowUp = ref<{ action: string } | undefined>(undefined);
    const controller = useActionController({
      sendAction,
      availableActions,
      actionMetadata,
      isMyTurn,
      autoExecute: false,
      playerSeat: ref(1),
      pickStep,
      heldFollowUp,
    });

    await startHeld(heldFollowUp, 'ask');

    const { events, cleanup } = captureActionResolvedEvents();
    await controller.fill('rank', 'K');
    cleanup();

    expect(events).toHaveLength(1);
    expect(events[0].detail.action).toBe('ask');
    expect(events[0].detail.success).toBe(true);
    expect(events[0].detail.seat).toBe(1);
  });

  it('import.meta.env.DEV is true in vitest, so events fire in tests (dev-gate is active)', async () => {
    expect(import.meta.env.DEV).toBe(true);

    const { events, cleanup } = captureActionResolvedEvents();

    const controller = useActionController({
      sendAction,
      availableActions,
      actionMetadata,
      isMyTurn,
      playerSeat: ref(0),
    });

    await controller.execute('endTurn');
    cleanup();

    expect(events).toHaveLength(1);
    expect(events[0].detail.action).toBe('endTurn');
  });
});
