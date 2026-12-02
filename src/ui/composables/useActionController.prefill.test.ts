import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ref, nextTick, type Ref } from 'vue';
import {
  useActionController,
  type EnrichedActionMetadata,
  type PickChoicesResult,
} from './useActionController.js';
import { createMockSendAction } from './useActionController.test-helper.js';

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) {
    await nextTick();
  }
}

function buildMetadata(): Record<string, EnrichedActionMetadata> {
  return {
    build: {
      name: 'build',
      prompt: 'Construct a building',
      selections: [
        {
          name: 'plot',
          type: 'element',
          prompt: 'Select a plot',
        },
        {
          name: 'building',
          type: 'choice',
          prompt: 'Select a building',
          dependsOn: 'plot',
        },
      ],
    },
  };
}

describe('useActionController prefill', () => {
  let sendAction: ReturnType<typeof createMockSendAction>;
  let availableActions: Ref<string[]>;
  let actionMetadata: ReturnType<typeof ref<Record<string, EnrichedActionMetadata> | undefined>>;
  let isMyTurn: Ref<boolean>;

  beforeEach(() => {
    sendAction = createMockSendAction();
    availableActions = ref(['build']);
    actionMetadata = ref(buildMetadata());
    isMyTurn = ref(true);
  });

  function createFetchPickChoices() {
    return vi.fn(async (
      _actionName: string,
      selectionName: string,
      _player: number,
      args: Record<string, unknown>
    ): Promise<PickChoicesResult> => {
      await Promise.resolve();
      await Promise.resolve();

      if (selectionName === 'plot') {
        return {
          success: true,
          validElements: [
            { id: 41, display: 'Plot -2,1' },
            { id: 42, display: 'Plot 0,0' },
          ],
        };
      }

      if (selectionName === 'building') {
        if (args.plot === undefined) {
          return { success: false, error: 'building choices need a plot' };
        }
        return {
          success: true,
          choices: [
            { value: 'university', display: 'University' },
            { value: 'mine', display: 'Mine' },
          ],
        };
      }

      return { success: false, error: `unexpected selection ${selectionName}` };
    });
  }

  function createController(fetchPickChoices: ReturnType<typeof createFetchPickChoices>) {
    return useActionController({
      sendAction,
      availableActions,
      actionMetadata,
      isMyTurn,
      autoExecute: true,
      playerSeat: ref(0),
      fetchPickChoices,
    });
  }

  it('consumes both prefills and submits the action once', async () => {
    const fetchPickChoices = createFetchPickChoices();
    const controller = createController(fetchPickChoices);
    await flush();
    const before = fetchPickChoices.mock.calls.length;

    await controller.start('build', {
      prefill: { plot: 41, building: 'university' },
    });
    await flush();

    expect(controller.currentPick.value).toBeNull();
    // One request per selection: the watcher joins the fetch start() has in flight rather than issuing its own.
    const sentAt = sendAction.mock.invocationCallOrder[0];
    expect(fetchPickChoices.mock.invocationCallOrder.filter(order => order < sentAt).length - before).toBe(2);
    expect(sendAction).toHaveBeenCalledTimes(1);
    expect(sendAction).toHaveBeenCalledWith('build', {
      plot: 41,
      building: 'university',
    });
  });

  it('leaves an invalid prefill unapplied and keeps asking for that selection', async () => {
    const fetchPickChoices = createFetchPickChoices();
    const controller = createController(fetchPickChoices);

    await controller.start('build', {
      prefill: { plot: 41, building: 'observatory' },
    });
    await flush();

    expect(controller.currentPick.value?.name).toBe('building');
    expect(sendAction).not.toHaveBeenCalled();
    expect(controller.lastError.value).toBe(
      'Cannot prefill "Select a building" with "observatory". Pick one of: University, Mine.'
    );
  });

  describe('a pick the game would not describe (#227)', () => {
    function fetchWhereTheBuildingFails(fail: () => PickChoicesResult) {
      return vi.fn(async (
        _actionName: string,
        selectionName: string,
      ): Promise<PickChoicesResult> => {
        await Promise.resolve();
        if (selectionName === 'plot') {
          return { success: true, validElements: [{ id: 41, display: 'Plot -2,1' }] };
        }
        return fail();
      });
    }

    async function walkInto(fail: () => PickChoicesResult) {
      const controller = createController(fetchWhereTheBuildingFails(fail) as never);
      await controller.start('build', { prefill: { plot: 41 } });
      await flush();
      return controller;
    }

    let consoleError: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    });
    afterEach(() => consoleError.mockRestore());

    it("says the game's own reason, rather than only logging it", async () => {
      const controller = await walkInto(() => ({
        success: false,
        error: 'That plot is under a claim, so nothing may be built on it.',
      }));

      expect(controller.lastError.value).toBe(
        'That plot is under a claim, so nothing may be built on it.',
      );
      expect(controller.errorTick.value).toBeGreaterThan(0);
    });

    it('says something a player can act on when the fetch itself throws', async () => {
      const controller = await walkInto(() => {
        throw new Error('the socket went');
      });

      expect(controller.lastError.value).toContain('Select a building');
      expect(controller.lastError.value).toContain('nothing has been sent');
    });
  });
});
