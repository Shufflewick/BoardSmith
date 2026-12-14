import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ref, computed, nextTick } from 'vue';
import { createBoardInteraction } from './useBoardInteraction.js';
import { useBoardActionBridge } from './useBoardActionBridge.js';
import { makeController } from './fake-action-controller.test-helper.js';
import { useActionController } from './useActionController.js';
import { _clearShownWarnings } from '../../utils/dev.js';
import type { EnrichedPickMetadata, EnrichedValidElement } from './useActionControllerTypes.js';

const A_GAME = { gameInstanceId: 'game-a', restoreEpoch: 0 };


const cellPick: EnrichedPickMetadata = { name: 'cell', type: 'element', prompt: 'Select a cell' };

describe('useBoardActionBridge', () => {
  it('populates board validElements for an active element pick (no ActionPanel)', () => {
    const board = createBoardInteraction();
    // notation comes from a getter, so it is not serialized client-side; the id must carry the match.
    const validElements: EnrichedValidElement[] = [
      { id: 5, refs: [{ ref: { id: 5, notation: '0,0' }, role: 'highlight' }] },
      { id: 6, refs: [{ ref: { id: 6, notation: '1,0' }, role: 'highlight' }] },
    ];
    const { controller } = makeController({ pick: cellPick, action: 'placeStone', validElements });

    useBoardActionBridge({
      controller,
      boardInteraction: board,
      isMyTurn: ref(true),
      autoEndTurn: ref(true),
      actionMetadata: ref({ placeStone: { name: 'placeStone', selections: [cellPick] } }),
      availableActions: ref(['placeStone']),
      disabledActions: ref(undefined),
      isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
    });

    expect(board.isSelectableElement({ id: 5, name: 'A1' })).toBe(true);
    expect(board.isSelectableElement({ id: 6, name: 'B1' })).toBe(true);
    expect(board.isSelectableElement({ id: 99 })).toBe(false);
  });

  it('dispatches the action when a selectable cell is clicked', () => {
    const board = createBoardInteraction();
    const validElements: EnrichedValidElement[] = [
      { id: 5, refs: [{ ref: { id: 5, notation: '0,0' }, role: 'highlight' }] },
    ];
    const { controller, fill } = makeController({ pick: cellPick, action: 'placeStone', validElements });

    useBoardActionBridge({
      controller,
      boardInteraction: board,
      isMyTurn: ref(true),
      autoEndTurn: ref(true),
      actionMetadata: ref({ placeStone: { name: 'placeStone', selections: [cellPick] } }),
      availableActions: ref(['placeStone']),
      disabledActions: ref(undefined),
      isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
    });

    board.triggerElementSelect({ id: 5, name: 'A1' });
    expect(fill).toHaveBeenCalledWith('cell', 5);
  });

  it('matches a notation-only element ref against a notation-keyed square (Checkers piece)', () => {
    const board = createBoardInteraction();
    // Checkers selects a piece but the player clicks its square, so the ref is notation-only.
    const validElements: EnrichedValidElement[] = [
      { id: 42 , refs: [{ ref: { notation: 'd4' }, role: 'highlight' }] },
    ];
    const { controller, fill } = makeController({ pick: cellPick, action: 'move', validElements });

    useBoardActionBridge({
      controller,
      boardInteraction: board,
      isMyTurn: ref(true),
      autoEndTurn: ref(true),
      actionMetadata: ref({ move: { name: 'move', selections: [cellPick] } }),
      availableActions: ref(['move']),
      disabledActions: ref(undefined),
      isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
    });

    expect(board.isSelectableElement({ id: 7, name: 'd4', notation: 'd4' })).toBe(true);
    board.triggerElementSelect({ id: 7, name: 'd4', notation: 'd4' });
    expect(fill).toHaveBeenCalledWith('cell', 42);
  });

  it('makes notation-only target choices clickable on the board (Checkers destination)', () => {
    const board = createBoardInteraction();
    const destPick: EnrichedPickMetadata = {
      name: 'destination',
      type: 'choice',
      choices: [
        { value: 'm1', display: 'd4→e5', refs: [{ ref: { notation: 'e5' }, role: 'target' }] },
        { value: 'm2', display: 'd4→c5', refs: [{ ref: { notation: 'c5' }, role: 'target' }] },
      ],
    };
    const { controller, fill } = makeController({ pick: destPick, action: 'move' });

    useBoardActionBridge({
      controller,
      boardInteraction: board,
      isMyTurn: ref(true),
      autoEndTurn: ref(true),
      actionMetadata: ref({ move: { name: 'move', selections: [destPick] } }),
      availableActions: ref(['move']),
      disabledActions: ref(undefined),
      isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
    });

    expect(board.isSelectableElement({ id: 21, name: 'e5', notation: 'e5' })).toBe(true);
    expect(board.isSelectableElement({ id: 22, name: 'c5', notation: 'c5' })).toBe(true);
    board.triggerElementSelect({ id: 21, name: 'e5', notation: 'e5' });
    expect(fill).toHaveBeenCalledWith('destination', 'm1');
  });

  it('registers destination squares when choices arrive reactively after the watcher first ran (async fetch)', async () => {
    const board = createBoardInteraction();
    const destPick: EnrichedPickMetadata = { name: 'destination', type: 'choice', choices: [] };
    const lateChoices = ref<unknown[]>([]);
    const { controller } = makeController({ pick: destPick, action: 'move' });
    (controller as unknown as { currentChoices: { value: unknown[] } }).currentChoices =
      computed(() => lateChoices.value) as unknown as { value: unknown[] };

    useBoardActionBridge({
      controller,
      boardInteraction: board,
      isMyTurn: ref(true),
      autoEndTurn: ref(true),
      actionMetadata: ref({ move: { name: 'move', selections: [destPick] } }),
      availableActions: ref(['move']),
      disabledActions: ref(undefined),
      isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
    });

    expect(board.isSelectableElement({ id: 21, name: 'e5', notation: 'e5' })).toBe(false);

    lateChoices.value = [
      { value: 'm1', display: 'd4→e5', refs: [{ ref: { notation: 'e5' }, role: 'target' }] },
    ];
    await nextTick();

    expect(board.isSelectableElement({ id: 21, name: 'e5', notation: 'e5' })).toBe(true);
  });

  it('auto-starts the sole available action when none is in progress', async () => {
    const board = createBoardInteraction();
    const { controller, start } = makeController({ pick: null, action: null });

    useBoardActionBridge({
      controller,
      boardInteraction: board,
      isMyTurn: ref(true),
      autoEndTurn: ref(true),
      actionMetadata: ref({ placeStone: { name: 'placeStone', selections: [cellPick] } }),
      availableActions: ref(['placeStone']),
      disabledActions: ref(undefined),
      isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
    });

    // Auto-start is coalesced onto a settled-state nextTick, so the sole action starts a microtask after setup.
    await nextTick();
    expect(start).toHaveBeenCalledWith('placeStone', undefined);
  });

  // A selection-step completion never toggles isExecuting, so the bridge must act on actionCompletedTick.
  it('auto-executes a sole no-selection endTurn when an action completes via the selection-step path (actionCompletedTick)', async () => {
    const board = createBoardInteraction();
    const { controller, execute } = makeController({ pick: null, action: null });

    useBoardActionBridge({
      controller,
      boardInteraction: board,
      isMyTurn: ref(true),
      autoEndTurn: ref(true),
      actionMetadata: ref({ endTurn: { name: 'endTurn', selections: [] } }),
      availableActions: ref(['endTurn']),
      disabledActions: ref(undefined),
      isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
    });

    await nextTick();
    execute.mockClear();

    (controller.actionCompletedTick as { value: number }).value++;
    await nextTick();
    await nextTick();

    expect(execute).toHaveBeenCalledWith('endTurn', {});
  });

  // The last hop pulses actionCompletedTick while pendingFollowUp is still true, so auto-start retries when it clears.
  it('auto-ends after a capture chain when pendingFollowUp is still true at completion, then clears', async () => {
    const board = createBoardInteraction();
    const { controller, execute } = makeController({ pick: null, action: null });

    useBoardActionBridge({
      controller,
      boardInteraction: board,
      isMyTurn: ref(true),
      autoEndTurn: ref(true),
      actionMetadata: ref({ endTurn: { name: 'endTurn', selections: [] } }),
      availableActions: ref(['endTurn']),
      disabledActions: ref(undefined),
      isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
    });

    await nextTick();
    execute.mockClear();

    controller.pendingFollowUp.value = true;
    (controller.actionCompletedTick as { value: number }).value++;
    await nextTick();
    await nextTick();
    expect(execute).not.toHaveBeenCalledWith('endTurn', {});

    controller.pendingFollowUp.value = false;
    await nextTick();
    await nextTick();

    expect(execute).toHaveBeenCalledWith('endTurn', {});
  });

  describe('manual() sole no-selection action (AUTOEXEC-01)', () => {
    it('does NOT auto-execute a manual sole no-selection action via the primary watcher path', async () => {
      const board = createBoardInteraction();
      const { controller, execute } = makeController({ pick: null, action: null });

      useBoardActionBridge({
        controller,
        boardInteraction: board,
        isMyTurn: ref(true),
        autoEndTurn: ref(true),
        actionMetadata: ref({ endTurn: { name: 'endTurn', selections: [], manual: true } }),
        availableActions: ref(['endTurn']),
        disabledActions: ref(undefined),
        isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
      });

      await nextTick();
      await nextTick();

      expect(execute).not.toHaveBeenCalledWith('endTurn', {});
    });

    it('does NOT auto-execute a manual sole no-selection action via the actionCompletedTick path', async () => {
      const board = createBoardInteraction();
      const { controller, execute } = makeController({ pick: null, action: null });

      useBoardActionBridge({
        controller,
        boardInteraction: board,
        isMyTurn: ref(true),
        autoEndTurn: ref(true),
        actionMetadata: ref({ endTurn: { name: 'endTurn', selections: [], manual: true } }),
        availableActions: ref(['endTurn']),
        disabledActions: ref(undefined),
        isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
      });

      await nextTick();
      execute.mockClear();

      (controller.actionCompletedTick as { value: number }).value++;
      await nextTick();
      await nextTick();

      expect(execute).not.toHaveBeenCalledWith('endTurn', {});
    });

    it('negative control: still auto-executes a sole no-selection action WITHOUT manual', async () => {
      const board = createBoardInteraction();
      const { controller, execute } = makeController({ pick: null, action: null });

      useBoardActionBridge({
        controller,
        boardInteraction: board,
        isMyTurn: ref(true),
        autoEndTurn: ref(true),
        actionMetadata: ref({ endTurn: { name: 'endTurn', selections: [] } }),
        availableActions: ref(['endTurn']),
        disabledActions: ref(undefined),
        isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
      });

      await nextTick();
      await nextTick();

      expect(execute).toHaveBeenCalledWith('endTurn', {});
    });
  });

  describe('Custom UI / Action Panel parity for manual() (AUTOEXEC-01)', () => {
    it('Custom UI framing: does not auto-execute a manual sole no-selection action', async () => {
      const board = createBoardInteraction();
      const { controller, execute } = makeController({ pick: null, action: null });

      useBoardActionBridge({
        controller,
        boardInteraction: board,
        isMyTurn: ref(true),
        autoEndTurn: ref(true),
        actionMetadata: ref({ draw: { name: 'draw', selections: [], manual: true } }),
        availableActions: ref(['draw']),
        disabledActions: ref(undefined),
        isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
      });

      await nextTick();
      await nextTick();

      expect(execute).not.toHaveBeenCalledWith('draw', {});
    });

    it('Action Panel framing: does not auto-execute a manual sole no-selection action', async () => {
      const board = createBoardInteraction();
      const { controller, execute } = makeController({ pick: null, action: null });

      useBoardActionBridge({
        controller,
        boardInteraction: board,
        isMyTurn: ref(true),
        autoEndTurn: ref(true),
        actionMetadata: ref({ draw: { name: 'draw', selections: [], manual: true } }),
        availableActions: ref(['draw']),
        disabledActions: ref(undefined),
        isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
      });

      await nextTick();
      await nextTick();

      expect(execute).not.toHaveBeenCalledWith('draw', {});
    });
  });

  it('adversarial: actionCompletedTick + armed retry cannot defeat manual() suppression', async () => {
    const board = createBoardInteraction();
    const { controller, execute } = makeController({ pick: null, action: null });

    useBoardActionBridge({
      controller,
      boardInteraction: board,
      isMyTurn: ref(true),
      autoEndTurn: ref(true),
      actionMetadata: ref({ endTurn: { name: 'endTurn', selections: [], manual: true } }),
      availableActions: ref(['endTurn']),
      disabledActions: ref(undefined),
      isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
    });

    await nextTick();
    execute.mockClear();

    controller.pendingFollowUp.value = true;
    (controller.actionCompletedTick as { value: number }).value++;
    await nextTick();
    await nextTick();
    expect(execute).not.toHaveBeenCalledWith('endTurn', {});

    controller.pendingFollowUp.value = false;
    await nextTick();
    await nextTick();

    expect(execute).not.toHaveBeenCalledWith('endTurn', {});
  });

  describe('dev warning on the un-manual() silent auto-execute path (AUTOEXEC-01)', () => {
    beforeEach(() => {
      _clearShownWarnings();
    });

    it('warns exactly once naming the action and mentioning .manual() for a non-manual sole option', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const board = createBoardInteraction();
      const { controller } = makeController({ pick: null, action: null });

      useBoardActionBridge({
        controller,
        boardInteraction: board,
        isMyTurn: ref(true),
        autoEndTurn: ref(true),
        actionMetadata: ref({ endTurn: { name: 'endTurn', selections: [] } }),
        availableActions: ref(['endTurn']),
        disabledActions: ref(undefined),
        isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
      });

      await nextTick();
      await nextTick();

      const relevantCalls = warnSpy.mock.calls.filter(call => String(call[0]).includes('endTurn'));
      expect(relevantCalls.length).toBe(1);
      expect(String(relevantCalls[0][0])).toContain('endTurn');
      expect(String(relevantCalls[0][0])).toContain('.manual()');

      warnSpy.mockRestore();
    });

    it('does NOT re-warn on a second identical trigger (once-per-action)', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const board = createBoardInteraction();
      const { controller, execute } = makeController({ pick: null, action: null });

      useBoardActionBridge({
        controller,
        boardInteraction: board,
        isMyTurn: ref(true),
        autoEndTurn: ref(true),
        actionMetadata: ref({ endTurn: { name: 'endTurn', selections: [] } }),
        availableActions: ref(['endTurn']),
        disabledActions: ref(undefined),
        isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
      });

      await nextTick();
      await nextTick();
      const firstCount = warnSpy.mock.calls.filter(call => String(call[0]).includes('endTurn')).length;
      expect(firstCount).toBe(1);

      execute.mockClear();
      (controller.actionCompletedTick as { value: number }).value++;
      await nextTick();
      await nextTick();

      const secondCount = warnSpy.mock.calls.filter(call => String(call[0]).includes('endTurn')).length;
      expect(secondCount).toBe(1);

      warnSpy.mockRestore();
    });

    it('never warns when the sole no-selection action is manual()', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const board = createBoardInteraction();
      const { controller } = makeController({ pick: null, action: null });

      useBoardActionBridge({
        controller,
        boardInteraction: board,
        isMyTurn: ref(true),
        autoEndTurn: ref(true),
        actionMetadata: ref({ draw: { name: 'draw', selections: [], manual: true } }),
        availableActions: ref(['draw']),
        disabledActions: ref(undefined),
        isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
      });

      await nextTick();
      await nextTick();

      const relevantCalls = warnSpy.mock.calls.filter(call => String(call[0]).includes('draw'));
      expect(relevantCalls.length).toBe(0);

      warnSpy.mockRestore();
    });

    it('auto-starts a .manual() selection action without warning it away', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const board = createBoardInteraction();
      const { controller, start } = makeController({ pick: null, action: null });

      useBoardActionBridge({
        controller,
        boardInteraction: board,
        isMyTurn: ref(true),
        autoEndTurn: ref(true),
        actionMetadata: ref({
          play: { name: 'play', selections: [{ name: 'card', type: 'element' }], manual: true },
        }),
        availableActions: ref(['play']),
        disabledActions: ref(undefined),
        isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
      });

      await nextTick();
      await nextTick();

      const relevantCalls = warnSpy.mock.calls.filter(call => String(call[0]).includes('play'));
      expect(relevantCalls.length).toBe(0);
      expect(start).toHaveBeenCalled();
      expect(start.mock.calls[0][0]).toBe('play');

      warnSpy.mockRestore();
    });
  });

  // Real controller: a fake execute() never toggles isExecuting, so it cannot reproduce the re-entry.
  describe('D27 commit-leak parity: completed gate at the shared chokepoint (BLOCKER-160)', () => {
    it('refuses a bridge-driven re-submit once the acting seat has committed, even though the bridge itself never checks `completed`', async () => {
      const completed = ref(false);
      let sendCallCount = 0;
      const sendAction = vi.fn().mockImplementation(async () => {
        sendCallCount++;
        if (sendCallCount === 1) {
          completed.value = true;
          return { success: true, data: {} };
        }
        // Never resolves, freezing isExecuting so the retry watcher cannot spin the scheduler forever.
        return new Promise<never>(() => {});
      });

      const controller = useActionController({
        sendAction,
        availableActions: ref(['commit']),
        disabledActions: ref(undefined),
        isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
        actionMetadata: ref({}),
        isMyTurn: ref(true),
        completed,
      } as any);

      const board = createBoardInteraction();
      useBoardActionBridge({
        controller,
        boardInteraction: board,
        isMyTurn: ref(true),
        autoEndTurn: ref(true),
        actionMetadata: ref({}),
        availableActions: ref(['commit']),
        disabledActions: ref(undefined),
        isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
      });

      await nextTick();
      await nextTick();
      await nextTick();
      await nextTick();
      await nextTick();
      await nextTick();

      expect(sendAction).toHaveBeenCalledTimes(1);
    });
  });
});

// Disabled actions stay in availableActions to show their reason, so the board must refuse them itself.
describe('useBoardActionBridge — disabled actions', () => {
  it('does NOT auto-execute a sole no-selection action that is disabled', async () => {
    const board = createBoardInteraction();
    const { controller, execute } = makeController({ pick: null, action: null });

    useBoardActionBridge({
      controller,
      boardInteraction: board,
      isMyTurn: ref(true),
      autoEndTurn: ref(true),
      actionMetadata: ref({ endTurn: { name: 'endTurn', selections: [] } }),
      availableActions: ref(['endTurn']),
      disabledActions: ref({ endTurn: 'You must resolve the storm first.' }),
      isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
    });

    await nextTick();
    await nextTick();

    expect(execute).not.toHaveBeenCalled();
  });

  it('does NOT auto-start a sole selection action that is disabled', async () => {
    const board = createBoardInteraction();
    const { controller, start } = makeController({ pick: cellPick, action: null });

    useBoardActionBridge({
      controller,
      boardInteraction: board,
      isMyTurn: ref(true),
      autoEndTurn: ref(true),
      actionMetadata: ref({ placeStone: { name: 'placeStone', selections: [cellPick] } }),
      availableActions: ref(['placeStone']),
      disabledActions: ref({ placeStone: 'The board is full.' }),
      isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
    });

    await nextTick();
    await nextTick();

    expect(start).not.toHaveBeenCalled();
  });

  it('still auto-starts the sole action when a DIFFERENT action is the disabled one', async () => {
    const board = createBoardInteraction();
    const { controller, start } = makeController({ pick: cellPick, action: null });

    useBoardActionBridge({
      controller,
      boardInteraction: board,
      isMyTurn: ref(true),
      autoEndTurn: ref(true),
      actionMetadata: ref({ placeStone: { name: 'placeStone', selections: [cellPick] } }),
      availableActions: ref(['placeStone']),
      disabledActions: ref({ someOtherAction: 'Not now.' }),
      isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
    });

    await nextTick();
    await nextTick();

    expect(start).toHaveBeenCalledWith('placeStone', undefined);
  });

  // The panel folds a disabled action away (#1638); auto-start still counts the engine's full list.
  it('does NOT auto-execute the one usable action while another is disabled', async () => {
    const board = createBoardInteraction();
    const { controller, execute, start } = makeController({ pick: null, action: null });

    useBoardActionBridge({
      controller,
      boardInteraction: board,
      isMyTurn: ref(true),
      autoEndTurn: ref(true),
      actionMetadata: ref({
        pass: { name: 'pass', selections: [] },
        placeStone: { name: 'placeStone', selections: [cellPick] },
      }),
      availableActions: ref(['pass', 'placeStone']),
      disabledActions: ref({ placeStone: 'The board is full.' }),
      isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
    });

    await nextTick();
    await nextTick();

    expect(execute).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it('does NOT dispatch a disabled action from a board element click', async () => {
    const board = createBoardInteraction();
    const validElements: EnrichedValidElement[] = [
      { id: 5, refs: [{ ref: { id: 5, notation: '0,0' }, role: 'highlight' }] },
    ];
    const { controller, start } = makeController({
      pick: null, action: null, startCandidates: { placeStone: { pick: cellPick.name, elements: validElements } },
    });

    useBoardActionBridge({
      controller,
      boardInteraction: board,
      isMyTurn: ref(true),
      autoEndTurn: ref(false),
      actionMetadata: ref({ placeStone: { name: 'placeStone', selections: [cellPick] } }),
      availableActions: ref(['placeStone']),
      disabledActions: ref({ placeStone: 'The board is full.' }),
      isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
    });

    // selectElement is the click-to-start path; triggerElementSelect only reaches an open pick's callback (#944).
    board.selectElement({ id: 5, name: 'A1' });
    await nextTick();

    expect(start).not.toHaveBeenCalled();
  });

  it('does NOT start an action from a click on an element that pick disables (#724)', async () => {
    const board = createBoardInteraction();
    const validElements: EnrichedValidElement[] = [
      { id: 5, disabled: 'Surrounded.', refs: [{ ref: { id: 5 }, role: 'highlight' }] },
      { id: 6, refs: [{ ref: { id: 6 }, role: 'highlight' }] },
    ];
    const { controller, start } = makeController({
      pick: null, action: null, startCandidates: { placeStone: { pick: cellPick.name, elements: validElements } },
    });

    useBoardActionBridge({
      controller,
      boardInteraction: board,
      isMyTurn: ref(true),
      autoEndTurn: ref(false),
      actionMetadata: ref({
        placeStone: { name: 'placeStone', selections: [cellPick] },
        pass: { name: 'pass', selections: [] },
      }),
      availableActions: ref(['placeStone', 'pass']),
      disabledActions: ref(undefined),
      isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
    });

    board.selectElement({ id: 5, name: 'A1' });
    await nextTick();
    expect(start).not.toHaveBeenCalled();

    board.selectElement({ id: 6, name: 'B1' });
    await nextTick();
    expect(start).toHaveBeenCalledWith('placeStone', { args: { cell: 6 } });
  });
});

describe('useBoardActionBridge ordered lists (#249)', () => {
  const repairPick: EnrichedPickMetadata = {
    name: 'buildings',
    type: 'choice',
    prompt: 'Repair, in order',
    orderedList: { min: 1, max: 3 },
    choices: [
      { value: 'university', display: 'University', refs: [{ ref: { id: 11 }, role: 'target' }] },
      { value: 'shipyard', display: 'Shipyard', refs: [{ ref: { id: 12 }, role: 'target' }] },
    ],
  };

  it('APPENDS a repeated board click instead of toggling the first one off', async () => {
    const board = createBoardInteraction();
    const { controller } = makeController({ pick: repairPick, action: 'repair' });
    const appendListEntry = vi.fn(async () => {});
    (controller as unknown as { appendListEntry: unknown }).appendListEntry = appendListEntry;

    useBoardActionBridge({
      controller,
      boardInteraction: board,
      isMyTurn: ref(true),
      autoEndTurn: ref(false),
      actionMetadata: ref({ repair: { name: 'repair', selections: [repairPick] } }),
      availableActions: ref(['repair']),
      disabledActions: ref(undefined),
      isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
    });
    await nextTick();

    board.triggerElementSelect({ id: 11, name: 'University' });
    board.triggerElementSelect({ id: 11, name: 'University' });
    await nextTick();

    expect(appendListEntry.mock.calls).toEqual([
      ['buildings', 'university'],
      ['buildings', 'university'],
    ]);
    expect((controller as unknown as { toggleMultiSelect: ReturnType<typeof vi.fn> }).toggleMultiSelect)
      .not.toHaveBeenCalled();
  });
});

describe('useBoardActionBridge dragged piece for a filterBy pick (#965)', () => {
  const destinationPick: EnrichedPickMetadata = {
    name: 'to',
    type: 'choice',
    prompt: 'Move where?',
    filterBy: { key: 'pieceId', selectionName: 'piece' },
    choices: [{ value: { pieceId: 7, to: 'b2' }, display: 'b2', refs: [{ ref: { id: 20 }, role: 'target' }] }],
  };
  const validElements: EnrichedValidElement[] = [{ id: 7, refs: [{ ref: { id: 7 }, role: 'highlight' }] }];

  function bridgeWith(firstPick: EnrichedPickMetadata, pieceValue: unknown) {
    const board = createBoardInteraction();
    const { controller } = makeController({ pick: destinationPick, action: 'move', validElements, args: { piece: pieceValue } });
    useBoardActionBridge({
      controller,
      boardInteraction: board,
      isMyTurn: ref(true),
      autoEndTurn: ref(false),
      actionMetadata: ref({ move: { name: 'move', selections: [firstPick, destinationPick] } }),
      availableActions: ref(['move']),
      disabledActions: ref(undefined),
      isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
    });
    return board;
  }

  it('marks the chosen piece draggable when the first pick is a single element', () => {
    const board = bridgeWith({ name: 'piece', type: 'element', prompt: 'Which piece?' }, 7);
    expect(board.isDraggableSelectedElement({ id: 7 })).toBe(true);
  });

  it('marks no piece draggable when the first pick is a list, even a list of one', () => {
    const board = bridgeWith({ name: 'piece', type: 'elements', prompt: 'Which pieces?' }, [7]);
    expect(board.draggableSelectedElement).toBeNull();
  });
});

describe('useBoardActionBridge refs a click starts an action by (#945)', () => {
  function wireTwoActions(validElements: EnrichedValidElement[]) {
    const board = createBoardInteraction();
    const { controller, start } = makeController({
      pick: null, action: null, startCandidates: { assign: { pick: 'crew', elements: validElements } },
    });
    useBoardActionBridge({
      controller,
      boardInteraction: board,
      isMyTurn: ref(true),
      autoEndTurn: ref(false),
      actionMetadata: ref({
        assign: { name: 'assign', selections: [{ name: 'crew', type: 'element' }] },
        pass: { name: 'pass', selections: [] },
      }),
      availableActions: ref(['assign', 'pass']),
      disabledActions: ref(undefined),
      isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
    });
    return { board, start };
  }

  it('starts the action from a name-only ref when the candidate is anchored by that name', async () => {
    const { board, start } = wireTwoActions([
      { id: 5, refs: [{ ref: { name: 'Crew A' }, role: 'highlight' }] },
      { id: 6, refs: [{ ref: { name: 'Crew B' }, role: 'highlight' }] },
    ]);

    board.selectElement({ name: 'Crew B' });
    await nextTick();
    expect(start).toHaveBeenCalledWith('assign', { args: { crew: 6 } });
  });

  it('does not start from a name when the candidate is anchored by its id, as the open pick would not take it', async () => {
    const { board, start } = wireTwoActions([
      { id: 5, refs: [{ ref: { id: 5 }, role: 'highlight' }] },
    ]);
    board.selectElement({ name: 'Crew A' });
    await nextTick();
    expect(start).not.toHaveBeenCalled();
  });
});

describe('useBoardActionBridge: an auto-started action the server refused (#1562)', () => {
  const pick: EnrichedPickMetadata = { name: 'card', type: 'choice', prompt: 'Which?', choices: [{ value: 'x', display: 'X' }] };

  function refusedSoleAction(selections: EnrichedPickMetadata[] = [pick]) {
    const sendAction = vi.fn().mockImplementation(async () =>
      sendAction.mock.calls.length > 3 ? new Promise<never>(() => {}) : { success: false, error: 'Refused' });
    const actionMetadata = ref({ play: { name: 'play', prompt: 'Play', selections } });
    const availableActions = ref(['play']);
    const controller = useActionController({
      sendAction, availableActions, actionMetadata,
      isMyTurn: ref(true), autoFill: true, autoExecute: true,
    });
    useBoardActionBridge({
      controller, boardInteraction: createBoardInteraction(), isMyTurn: ref(true), autoEndTurn: ref(true),
      actionMetadata, availableActions, disabledActions: ref(undefined),
      isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
    });
    const newState = () => { actionMetadata.value = { ...actionMetadata.value }; };
    return { sendAction, controller, newState };
  }

  const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); };

  it('sends an auto-filled action once, and leaves it to the player after the refusal', async () => {
    const { sendAction, controller } = refusedSoleAction();
    await settle();
    expect(sendAction).toHaveBeenCalledTimes(1);
    expect(controller.currentAction.value).toBeNull();
  });

  it('sends a sole action with no picks once', async () => {
    const { sendAction } = refusedSoleAction([]);
    await settle();
    expect(sendAction).toHaveBeenCalledTimes(1);
  });

  it('starts and auto-fills it again when a new state arrives', async () => {
    const { sendAction, newState } = refusedSoleAction();
    await settle();
    newState();
    await settle();
    expect(sendAction).toHaveBeenCalledTimes(2);
  });

  it('starts it again when a new state landed while the refused send was out', async () => {
    const { sendAction, newState } = refusedSoleAction();
    let refuse!: () => void;
    sendAction.mockImplementationOnce(() => new Promise((resolve) => {
      refuse = () => resolve({ success: false, error: 'Refused' });
    }));
    await settle();
    newState();
    await settle();
    refuse();
    await settle();
    expect(sendAction).toHaveBeenCalledTimes(2);
  });
});

describe('useBoardActionBridge selection limit (#1688)', () => {
  const anchored = (value: string, id: number) => ({ value, display: value, refs: [{ ref: { id }, role: 'target' as const }] });
  const choices = [anchored('a', 11), anchored('b', 12), anchored('c', 13)];

  function wire(pick: EnrichedPickMetadata) {
    const { choices, validElements, multiSelect, orderedList } = pick;
    const fetchPickChoices = vi.fn(async () => ({ success: true, choices, validElements, multiSelect, orderedList }));
    const actionMetadata = ref({ take: { name: 'take', prompt: 'Take', selections: [pick] } });
    const availableActions = ref(['take']);
    const controller = useActionController({
      sendAction: vi.fn(async () => ({ success: true })),
      availableActions, actionMetadata, fetchPickChoices, isMyTurn: ref(true), autoFill: false, autoExecute: false,
    });
    const board = createBoardInteraction();
    useBoardActionBridge({
      controller, boardInteraction: board, isMyTurn: ref(true), autoEndTurn: ref(false),
      actionMetadata, availableActions, disabledActions: ref(undefined),
      isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
    });
    return { controller, board };
  }

  it('disables the unchosen choices of a full multiSelect, and the controller says why', async () => {
    const { controller, board } = wire({ name: 'cards', type: 'choice', prompt: 'Take', multiSelect: { min: 1, max: 2 }, choices });
    await controller.start('take');
    await controller.toggleMultiSelect('cards', 'a');
    await controller.toggleMultiSelect('cards', 'b');
    await nextTick();

    const reason = 'You have already picked 2. Deselect one to change your mind.';
    expect(board.isDisabledElement({ id: 13 })).toBe(reason);
    expect(board.isDisabledElement({ id: 11 })).toBe(false);

    await controller.toggleMultiSelect('cards', 'c');
    expect(controller.lastError.value).toBe(reason);
  });

  it('says a multiSelect allowing no picks allows none, not that 0 were already picked (#2004)', async () => {
    const { controller, board } = wire({ name: 'cards', type: 'choice', prompt: 'Keep', multiSelect: { min: 0, max: 0 }, choices });
    await controller.start('take');
    await nextTick();

    const reason = 'This choice allows no picks.';
    expect(board.isDisabledElement({ id: 11 })).toBe(reason);

    await controller.toggleMultiSelect('cards', 'a');
    expect(controller.lastError.value).toBe(reason);
  });

  it('disables the other copy of a value offered twice once one copy fills the pick', async () => {
    const { controller, board } = wire({
      name: 'cards', type: 'choice', prompt: 'Take', multiSelect: { min: 0, max: 1 }, choices: [anchored('x', 11), anchored('x', 12)],
    });
    await controller.start('take');
    await controller.toggleMultiSelect('cards', 'x', 0);
    await nextTick();

    expect(board.isDisabledElement({ id: 12 })).toBe('You can pick only one — deselect the other first.');
    expect(board.isDisabledElement({ id: 11 })).toBe(false);
  });

  it('takes the copy a board click names, so a second copy adds rather than deselects the first', async () => {
    const { controller, board } = wire({
      name: 'cards', type: 'choice', prompt: 'Take', multiSelect: { min: 0, max: 2 }, choices: [anchored('x', 11), anchored('x', 12)],
    });
    await controller.start('take');
    await nextTick();
    board.triggerElementSelect({ id: 11 });
    await nextTick();
    board.triggerElementSelect({ id: 12 });
    await nextTick();

    expect(controller.multiSelectDraft.value).toEqual({ selectionName: 'cards', values: ['x', 'x'], copies: [0, 1] });
  });

  it('disables the unchosen elements of a full multiSelect element pick', async () => {
    const { controller, board } = wire({
      name: 'pieces', type: 'elements', prompt: 'Take', multiSelect: { min: 0, max: 1 },
      validElements: [{ id: 5, refs: [{ ref: { id: 5 }, role: 'highlight' }] }, { id: 6, refs: [{ ref: { id: 6 }, role: 'highlight' }] }],
    });
    await controller.start('take');
    await controller.toggleMultiSelect('pieces', 5);
    await nextTick();

    expect(board.isDisabledElement({ id: 6 })).toBe('You can pick only one — deselect the other first.');
    expect(board.isDisabledElement({ id: 5 })).toBe(false);
  });

  it('says an ordered list allowing no entries allows none, not that it is full at 0 (#2004 review F1)', async () => {
    const { controller, board } = wire({ name: 'order', type: 'choice', prompt: 'Order', orderedList: { min: 0, max: 0 }, choices });
    await controller.start('take');
    await nextTick();

    const reason = 'This list allows no entries.';
    expect(board.isDisabledElement({ id: 11 })).toBe(reason);

    await controller.appendListEntry('order', 'a');
    expect(controller.lastError.value).toBe(reason);
  });

  it('disables every choice of a full ordered list, and the controller says why', async () => {
    const { controller, board } = wire({ name: 'order', type: 'choice', prompt: 'Order', orderedList: { min: 1, max: 2 }, choices });
    await controller.start('take');
    await controller.appendListEntry('order', 'a');
    await controller.appendListEntry('order', 'a');
    await nextTick();

    const reason = 'The list is full at 2 entries. Remove one to add another.';
    expect(board.isDisabledElement({ id: 11 })).toBe(reason);
    expect(board.isDisabledElement({ id: 12 })).toBe(reason);

    await controller.appendListEntry('order', 'b');
    expect(controller.lastError.value).toBe(reason);
  });
});
