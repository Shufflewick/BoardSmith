import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ref, nextTick, effectScope, type Ref } from 'vue';
import {
  useActionController,
  type EnrichedActionMetadata,
} from './useActionController.js';
import { createMockSendAction, createTestMetadata } from './useActionController.test-helper.js';
import type { TutorialStepView } from '../../engine/tutorial/types.js';
import { _clearShownWarnings } from '../../utils/dev.js';

describe('useActionController', () => {
  let sendAction: ReturnType<typeof createMockSendAction>;
  let availableActions: Ref<string[]>;
  let actionMetadata: ReturnType<typeof ref<Record<string, EnrichedActionMetadata> | undefined>>;
  let isMyTurn: Ref<boolean>;

  beforeEach(() => {
    sendAction = createMockSendAction();
    availableActions = ref(['endTurn', 'playCard', 'forcedPlay', 'optionalDiscard', 'optionalSingleChoice', 'twoStepOptionalSecond', 'movePiece', 'attack', 'discardMultiple', 'twoStepSingle']);
    actionMetadata = ref(createTestMetadata());
    isMyTurn = ref(true);
  });

  describe('initialization', () => {
    it('should initialize with correct default state', () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
      });

      expect(controller.currentAction.value).toBe(null);
      expect(controller.currentArgs.value).toEqual({});
      expect(controller.currentPick.value).toBe(null);
      expect(controller.isReady.value).toBe(false);
      expect(controller.isExecuting.value).toBe(false);
      expect(controller.lastError.value).toBe(null);
    });
  });

  describe('execute() method', () => {
    it('should execute action with no selections', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
      });

      const result = await controller.execute('endTurn');

      expect(result.success).toBe(true);
      expect(sendAction).toHaveBeenCalledWith('endTurn', {});
    });

    it('should execute action with provided args', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
      });

      const result = await controller.execute('playCard', { card: 2 });

      expect(result.success).toBe(true);
      expect(sendAction).toHaveBeenCalledWith('playCard', { card: 2 });
    });

    it('clears currentAction after execute() of an already-started action (auto-start can resume next turn)', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
      });

      await controller.start('playCard');
      expect(controller.currentAction.value).toBe('playCard');

      const result = await controller.execute('playCard', { card: 2 });
      expect(result.success).toBe(true);
      expect(controller.currentAction.value).toBe(null);
      expect(controller.currentArgs.value).toEqual({});
    });

    it('should auto-fill single-choice selections', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
      });

      const result = await controller.execute('forcedPlay');

      expect(result.success).toBe(true);
      expect(sendAction).toHaveBeenCalledWith('forcedPlay', { card: 42 });
    });

    it('should fail when required selection is missing', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
      });

      const result = await controller.execute('playCard');

      expect(result.success).toBe(false);
      expect(result.error).toContain('Missing required selection');
      expect(sendAction).not.toHaveBeenCalled();
    });

    it('should fail when action is not available', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
      });

      const result = await controller.execute('invalidAction');

      expect(result.success).toBe(false);
      expect(result.error).toContain('not available');
      expect(sendAction).not.toHaveBeenCalled();
    });

    it('should fail when not my turn', async () => {
      isMyTurn.value = false;

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
      });

      const result = await controller.execute('endTurn');

      expect(result.success).toBe(false);
      expect(result.error).toBe('Not your turn');
      expect(sendAction).not.toHaveBeenCalled();
    });

    it('should validate provided args against choices', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
      });

      const result = await controller.execute('playCard', { card: 999 });

      expect(result.success).toBe(false);
      expect(result.error).toContain('Invalid selection');
      expect(sendAction).not.toHaveBeenCalled();
    });

    it('should handle server errors gracefully', async () => {
      sendAction.mockResolvedValueOnce({ success: false, error: 'Server error' });

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
      });

      const result = await controller.execute('endTurn');

      expect(result.success).toBe(false);
      expect(result.error).toBe('Server error');
      expect(controller.lastError.value).toBe('Server error');
    });

    it('should handle exceptions gracefully', async () => {
      sendAction.mockRejectedValueOnce(new Error('Network error'));

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
      });

      const result = await controller.execute('endTurn');

      expect(result.success).toBe(false);
      expect(result.error).toBe('Network error');
      expect(controller.lastError.value).toBe('Network error');
    });

    it('closes an auto-executed action whose send throws, as a refusal does, so it can be retried (#860)', async () => {
      sendAction.mockRejectedValueOnce(new Error('Network error'));
      const controller = useActionController({ sendAction, availableActions, actionMetadata, isMyTurn, autoExecute: true });
      const settle = async () => { for (let i = 0; i < 4; i++) await nextTick(); };

      await controller.start('playCard');
      await controller.fill('card', 2);
      await settle();

      expect(controller.lastError.value).toBe('Network error');
      expect(controller.currentAction.value).toBe(null);
      expect(controller.currentArgs.value).toEqual({});

      await controller.start('playCard');
      await controller.fill('card', 2);
      await settle();
      expect(sendAction).toHaveBeenCalledTimes(2);
      expect(controller.lastError.value).toBe(null);
    });

    it('should succeed for optional selections without value', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
      });

      const result = await controller.execute('optionalDiscard');

      expect(result.success).toBe(true);
      expect(sendAction).toHaveBeenCalledWith('optionalDiscard', {});
    });
  });

  describe('step-by-step mode (wizard)', () => {
    it('should start an action and track current selection', () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      controller.start('playCard');

      expect(controller.currentAction.value).toBe('playCard');
      expect(controller.currentPick.value?.name).toBe('card');
      expect(controller.isReady.value).toBe(false);
    });

    it('should fail to start unavailable action', () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      controller.start('invalidAction');

      expect(controller.currentAction.value).toBe(null);
      expect(controller.lastError.value).toContain('not available');
    });

    it('should fill a selection with valid value', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      await controller.start('playCard');
      const result = await controller.fill('card', 2);

      expect(result.valid).toBe(true);
      expect(controller.currentArgs.value.card).toBe(2);
      expect(controller.isReady.value).toBe(true);
    });

    it('should reject invalid value in fill()', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      await controller.start('playCard');
      const result = await controller.fill('card', 999);

      expect(result.valid).toBe(false);
      expect(result.error).toContain('Invalid selection');
      expect(controller.currentArgs.value.card).toBeUndefined();
    });

    it('should skip optional selection', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      await controller.start('optionalDiscard');
      controller.skip('card');

      expect(controller.currentArgs.value.card).toBe(null);
      expect(controller.isReady.value).toBe(true);
    });

    it('should clear a selection', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      await controller.start('playCard');
      await controller.fill('card', 2);
      expect(controller.currentArgs.value.card).toBe(2);

      controller.clear('card');
      expect(controller.currentArgs.value.card).toBeUndefined();
      expect(controller.isReady.value).toBe(false);
    });

    it('refuses to clear an arg that is not one of the action\'s picks, and leaves it (#1359, #1366)', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => { });
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      await controller.start('playCard', { args: { boundByServer: 'x' } });
      expect(controller.clear('boundByServer')).toBe(false);

      expect(controller.currentArgs.value.boundByServer).toBe('x');
      expect(controller.lastError.value).toBe('This value was set by the game, not picked by you, so it cannot be cleared.');
      warnSpy.mockRestore();
    });

    it('should cancel an action', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      await controller.start('playCard');
      await controller.fill('card', 2);

      controller.cancel();

      expect(controller.currentAction.value).toBe(null);
      expect(controller.currentArgs.value).toEqual({});
      expect(controller.lastError.value).toBe(null);
    });

    it('should progress through multiple selections', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      await controller.start('attack');

      expect(controller.currentPick.value?.name).toBe('attacker');
      await controller.fill('attacker', 1);

      expect(controller.currentPick.value?.name).toBe('target');
      await controller.fill('target', 10);

      expect(controller.currentPick.value).toBe(null);
      expect(controller.isReady.value).toBe(true);
    });
  });

  describe('start() return value (UIX-01)', () => {
    let warnSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      _clearShownWarnings();
      warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
      warnSpy.mockRestore();
    });

    it('start() resolves to a failure ControllerActionResult and devWarns for an unavailable action', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      const result = await controller.start('invalidAction');

      expect(result.success).toBe(false);
      expect(result.error).toContain('not available');
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0][0]).toContain("start('invalidAction')");
    });

    it('start() resolves to a failure ControllerActionResult for an action with no metadata (D26/SPACE-05 defense-in-depth: no-op, not a hard error)', async () => {
      availableActions.value = [...availableActions.value, 'actionWithNoMetadata'];

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      const result = await controller.start('actionWithNoMetadata');

      expect(result.success).toBe(false);
      expect(result.error).toContain('not ready to start yet');
      expect(controller.currentAction.value).toBeNull();
    });

    it('start() resolves to a success acknowledgment that wizard mode began (not the eventual server outcome)', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      const result = await controller.start('playCard');

      expect(result).toEqual({ success: true });
      expect(sendAction).not.toHaveBeenCalled();
      expect(controller.currentAction.value).toBe('playCard');
    });
  });

  describe('auto-fill behavior', () => {
    it('should auto-fill single-choice selection when autoFill is enabled', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoFill: true,
        autoExecute: false,
      });

      await controller.start('forcedPlay');
      await nextTick();

      expect(controller.currentArgs.value.card).toBe(42);
      expect(controller.isReady.value).toBe(true);
    });

    it('should not auto-fill when autoFill is disabled', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoFill: false,
        autoExecute: false,
      });

      await controller.start('forcedPlay');
      await nextTick();

      expect(controller.currentArgs.value.card).toBeUndefined();
    });

    it('should not auto-fill optional selection with single choice', async () => {
      // An optional pick is never auto-filled, even with one choice, or the Skip button would be bypassed.
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoFill: true,
        autoExecute: false,
      });

      await controller.start('optionalSingleChoice');
      await nextTick();

      expect(controller.currentArgs.value.item).toBeUndefined();
      expect(controller.currentPick.value?.optional).toBe('Done equipping');
    });

    it('should not auto-fill optional second selection even when first auto-fills', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoFill: true,
        autoExecute: false,
      });

      await controller.start('twoStepOptionalSecond');
      await nextTick();

      expect(controller.currentArgs.value.first).toBe('auto');
      expect(controller.currentArgs.value.second).toBeUndefined();
      expect(controller.currentPick.value?.name).toBe('second');
      expect(controller.currentPick.value?.optional).toBe(true);
    });
  });

  describe('auto-execute behavior', () => {
    it('should auto-execute when all selections filled and autoExecute is enabled', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoFill: true,
        autoExecute: true,
      });

      await controller.start('forcedPlay');
      await nextTick();
      await nextTick();

      expect(sendAction).toHaveBeenCalledWith('forcedPlay', { card: 42 });
    });

    it('should not auto-execute when autoExecute is disabled', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoFill: true,
        autoExecute: false,
      });

      await controller.start('forcedPlay');
      await nextTick();
      await nextTick();

      expect(sendAction).not.toHaveBeenCalled();
      expect(controller.isReady.value).toBe(true);
    });

    it('should run onBeforeAutoExecute hook before auto-execute', async () => {
      const calls: string[] = [];
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoFill: true,
        autoExecute: true,
      });

      controller.onBeforeAutoExecute((actionName) => {
        calls.push(`hook:${actionName}`);
      });
      sendAction.mockImplementation(async (name: string) => {
        calls.push(`send:${name}`);
        return { success: true };
      });

      await controller.start('forcedPlay');
      await nextTick();
      await nextTick();

      expect(calls).toEqual(['hook:forcedPlay', 'send:forcedPlay']);
    });

    describe('onAfterAutoExecute is told how each auto-executed action ended (#861)', () => {
      function autoExecuteForcedPlay() {
        const controller = useActionController({
          sendAction, availableActions, actionMetadata, isMyTurn, autoFill: true, autoExecute: true,
        });
        const outcomes: unknown[] = [];
        controller.onAfterAutoExecute((result) => { outcomes.push(result); });
        return { controller, outcomes };
      }

      async function settle(): Promise<void> {
        for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
      }

      it('passes the server result on success, once', async () => {
        const { controller, outcomes } = autoExecuteForcedPlay();

        await controller.start('forcedPlay');
        await settle();

        expect(outcomes).toHaveLength(1);
        expect(outcomes[0]).toMatchObject({ success: true });
      });

      it('passes the refusal when the server rejects the action', async () => {
        sendAction.mockResolvedValue({ success: false, error: 'Not allowed' });
        const { controller, outcomes } = autoExecuteForcedPlay();

        await controller.start('forcedPlay');
        await settle();

        expect(outcomes).toEqual([{ success: false, error: 'Not allowed' }]);
      });

      it('passes a failure when the transport throws', async () => {
        sendAction.mockRejectedValue(new Error('Connection lost'));
        const { controller, outcomes } = autoExecuteForcedPlay();

        await controller.start('forcedPlay');
        await settle();

        expect(outcomes).toEqual([{ success: false, error: 'Connection lost' }]);
      });

      it('passes a failure when the action is cancelled during the hooks, and sends nothing', async () => {
        const { controller, outcomes } = autoExecuteForcedPlay();
        controller.onBeforeAutoExecute(() => { controller.cancel(); });

        await controller.start('forcedPlay');
        await settle();

        expect(outcomes).toEqual([{ success: false, error: 'Action was cancelled' }]);
        expect(sendAction).not.toHaveBeenCalled();
      });

      it('a listener that throws does not stop the others', async () => {
        const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const controller = useActionController({
          sendAction, availableActions, actionMetadata, isMyTurn, autoFill: true, autoExecute: true,
        });
        const outcomes: unknown[] = [];
        controller.onAfterAutoExecute(() => { throw new Error('broken listener'); });
        controller.onAfterAutoExecute((result) => { outcomes.push(result); });

        await controller.start('forcedPlay');
        await settle();

        expect(outcomes).toHaveLength(1);
        expect(consoleErrorSpy).toHaveBeenCalledWith('[ActionController] afterAutoExecute listener failed:', expect.any(Error));
        consoleErrorSpy.mockRestore();
      });
    });

    it('onBeforeAutoExecute accumulates hooks and runs them in registration order (UIX-05, PROC-02 regression)', async () => {
      const calls: string[] = [];
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoFill: true,
        autoExecute: true,
      });

      controller.onBeforeAutoExecute(() => { calls.push('first'); });
      controller.onBeforeAutoExecute(() => { calls.push('second'); });

      await controller.start('forcedPlay');
      await nextTick();
      await nextTick();

      expect(calls).toEqual(['first', 'second']);
    });

    it('onBeforeAutoExecute hooks do not run on an explicit execute() (#505)', async () => {
      const calls: string[] = [];
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoFill: true,
        autoExecute: true,
      });

      controller.onBeforeAutoExecute(() => { calls.push('hook'); });
      const result = await controller.execute('endTurn');

      expect(result.success).toBe(true);
      expect(calls).toEqual([]);
    });

    it('the old setBeforeAutoExecute name is gone from the controller (#505)', () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
      });

      expect('setBeforeAutoExecute' in controller).toBe(false);
      expect(typeof controller.onBeforeAutoExecute).toBe('function');
    });

    it('a throwing beforeAutoExecute hook does not block later hooks or execution (WR-02)', async () => {
      const calls: string[] = [];
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const controller = useActionController({
          sendAction,
          availableActions,
          actionMetadata,
          isMyTurn,
          autoFill: true,
          autoExecute: true,
        });

        controller.onBeforeAutoExecute(() => {
          throw new Error('buggy animation hook');
        });
        controller.onBeforeAutoExecute(() => { calls.push('second'); });
        sendAction.mockImplementation(async (name: string) => {
          calls.push(`send:${name}`);
          return { success: true };
        });

        await controller.start('forcedPlay');
        await nextTick();
        await nextTick();

        // executeCurrentAction must still run, or the action wedges: isReady stays true and the watcher never re-fires.
        expect(calls).toEqual(['second', 'send:forcedPlay']);
        expect(
          consoleErrorSpy.mock.calls.some((c) => String(c[0]).includes('beforeAutoExecute hook failed')),
        ).toBe(true);
      } finally {
        consoleErrorSpy.mockRestore();
      }
    });

    it('a one-shot hook that unregisters itself mid-iteration does not skip the next hook (WR-03)', async () => {
      const calls: string[] = [];
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoFill: true,
        autoExecute: true,
      });

      // Splicing the live array during for...of shifted the iterator and skipped the next hook.
      const unregisterOneShot = controller.onBeforeAutoExecute(() => {
        calls.push('one-shot');
        unregisterOneShot();
      });
      controller.onBeforeAutoExecute(() => { calls.push('after'); });

      await controller.start('forcedPlay');
      await nextTick();
      await nextTick();

      expect(calls).toEqual(['one-shot', 'after']);
    });

    it('auto-unregisters a hook registered inside a component/effect scope when that scope disposes (WR-04)', async () => {
      const calls: string[] = [];
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoFill: true,
        autoExecute: true,
      });

      // An unmounted component's hook must not leak into the still-living controller.
      const scope = effectScope();
      scope.run(() => {
        controller.onBeforeAutoExecute(() => { calls.push('scoped'); });
      });
      controller.onBeforeAutoExecute(() => { calls.push('outside-scope'); });

      scope.stop();

      await controller.start('forcedPlay');
      await nextTick();
      await nextTick();

      expect(calls).toEqual(['outside-scope']);
    });

    it('onBeforeAutoExecute returns an unregister function that removes only that hook', async () => {
      const calls: string[] = [];
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoFill: true,
        autoExecute: true,
      });

      const unregisterFirst = controller.onBeforeAutoExecute(() => { calls.push('first'); });
      controller.onBeforeAutoExecute(() => { calls.push('second'); });

      unregisterFirst();

      await controller.start('forcedPlay');
      await nextTick();
      await nextTick();

      expect(calls).toEqual(['second']);
    });
  });

  describe('isViewingHistory guard (LIBX-04/164-CR-01)', () => {
    it('start() refuses to begin a new action while viewing history', async () => {
      const isViewingHistory = ref(false);
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        isViewingHistory,
      });

      isViewingHistory.value = true;
      const result = await controller.start('attack');

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/historical state/i);
      expect(controller.currentAction.value).toBe(null);
      expect(sendAction).not.toHaveBeenCalled();
    });

    it('fill() refuses to advance an in-progress pick while viewing history, and the auto-execute watch never commits', async () => {
      const isViewingHistory = ref(false);
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        isViewingHistory,
        autoFill: true,
        autoExecute: true,
      });

      await controller.start('attack');
      await controller.fill('attacker', 1);
      expect(controller.currentArgs.value.attacker).toBe(1);

      isViewingHistory.value = true;

      // Filling the last pick fires the controller's own auto-execute watch, bypassing every caller-side guard.
      const fillResult = await controller.fill('target', 10);
      await nextTick();
      await nextTick();

      expect(fillResult.valid).toBe(false);
      expect(fillResult.error).toMatch(/historical state/i);
      expect(sendAction).not.toHaveBeenCalled();
      expect(controller.lastError.value).toMatch(/historical state/i);
    });

    it('auto-execute watch never fires executeCurrentAction while viewing history, even for a sole-choice action that would otherwise auto-fill+auto-execute in one tick', async () => {
      const isViewingHistory = ref(true);
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        isViewingHistory,
        autoFill: true,
        autoExecute: true,
      });

      await controller.start('forcedPlay');
      await nextTick();
      await nextTick();

      expect(sendAction).not.toHaveBeenCalled();
    });

    it('holds a follow-up from an action reply that lands in history, and starts it once on return, with no held offer wired (#586)', async () => {
      const isViewingHistory = ref(false);
      const controller = useActionController({ sendAction, availableActions, actionMetadata, isMyTurn, isViewingHistory });
      let reply!: (result: unknown) => void;
      sendAction.mockReturnValueOnce(new Promise((resolve) => { reply = resolve; }));
      const loot = { name: 'loot', prompt: 'Loot', selections: [{ name: 'where', type: 'choice', prompt: 'Where', choices: [{ value: 'north', display: 'North' }] }] };

      const sent = controller.execute('endTurn');
      isViewingHistory.value = true;
      reply({ success: true, followUp: { action: 'loot', args: {}, metadata: loot } });
      await sent;
      for (let i = 0; i < 5; i++) await nextTick();
      expect(controller.currentAction.value).toBeNull();
      expect(controller.pendingFollowUp.value).toBe(false);

      isViewingHistory.value = false;
      for (let i = 0; i < 5; i++) await nextTick();
      expect(controller.currentAction.value).toBe('loot');

      controller.cancel();
      isViewingHistory.value = true;
      await nextTick();
      isViewingHistory.value = false;
      for (let i = 0; i < 5; i++) await nextTick();
      expect(controller.currentAction.value).toBeNull();
    });

    it('does not affect normal operation when isViewingHistory is not provided (default false)', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoFill: true,
        autoExecute: true,
      });

      await controller.start('forcedPlay');
      await nextTick();
      await nextTick();

      expect(sendAction).toHaveBeenCalledWith('forcedPlay', { card: 42 });
    });
  });

  describe('errorTick (UIX-01, CR-01)', () => {
    it('bumps errorTick on EVERY failure — including a repeat of the identical error', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoFill: false,
        autoExecute: false,
      });

      expect(controller.errorTick.value).toBe(0);

      await controller.start('playCard');
      const r1 = await controller.fill('card', 999);
      const r2 = await controller.fill('card', 999);

      expect(r1.valid).toBe(false);
      expect(r2.valid).toBe(false);
      // lastError holds the same string both times, so only errorTick re-fires a watch.
      expect(controller.lastError.value).toBe('Invalid selection for "card"');
      expect(controller.errorTick.value).toBe(2);
    });
  });

  describe('fill() failure paths set lastError (UIX-01, CR-02)', () => {
    function buildController() {
      return useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoFill: false,
        autoExecute: false,
      });
    }

    it("fill() with no action in progress sets lastError (reachable in normal play via a broadcast race)", async () => {
      const controller = buildController();

      const result = await controller.fill('card', 1);

      expect(result.valid).toBe(false);
      expect(result.error).toBe('No action in progress');
      expect(controller.lastError.value).toBe('No action in progress');
      expect(controller.errorTick.value).toBe(1);
    });

    it('fill() with an unknown selection name sets lastError', async () => {
      const controller = buildController();
      await controller.start('playCard');

      const result = await controller.fill('nonexistent', 1);

      expect(result.valid).toBe(false);
      expect(controller.lastError.value).toBe('Unknown selection: "nonexistent"');
      expect(controller.errorTick.value).toBe(1);
    });
  });

  describe('getChoices utility', () => {
    it('should return choices from choice selection', () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
      });

      const selection = actionMetadata.value!.playCard.selections[0];
      const choices = controller.getChoices(selection);

      expect(choices).toHaveLength(3);
      expect(choices[0]).toEqual({ value: 1, display: 'Ace of Spades' });
    });

    it('should return choices from element selection validElements', () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
      });

      const selection = actionMetadata.value!.movePiece.selections[0];
      const choices = controller.getChoices(selection);

      expect(choices).toHaveLength(3);
      expect(choices[0]).toEqual({ value: 100, display: 'Pawn A' });
    });

    it('should return empty array for selection without choices', () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
      });

      const selection = { name: 'text', type: 'text' as const, prompt: 'Enter text' };
      const choices = controller.getChoices(selection);

      expect(choices).toEqual([]);
    });
  });

  describe('getActionMetadata utility', () => {
    it('should return metadata for known action', () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
      });

      const meta = controller.getActionMetadata('playCard');

      expect(meta).toBeDefined();
      expect(meta!.name).toBe('playCard');
      expect(meta!.selections).toHaveLength(1);
    });

    it('should return undefined for unknown action', () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
      });

      const meta = controller.getActionMetadata('unknownAction');

      expect(meta).toBeUndefined();
    });
  });

  describe('isExecuting guard', () => {
    it('should track executing state during execution', async () => {
      let executingDuringCall = false;

      sendAction.mockImplementation(async () => {
        await new Promise(resolve => setTimeout(resolve, 10));
        return { success: true };
      });

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
      });

      expect(controller.isExecuting.value).toBe(false);

      const promise = controller.execute('endTurn');

      expect(controller.isExecuting.value).toBe(true);

      await promise;

      expect(controller.isExecuting.value).toBe(false);
    });

    it('names the action that is out, so a button can tell its own request from another (#1533)', async () => {
      let reply!: (r: { success: boolean; error?: string }) => void;
      sendAction.mockImplementation(() => new Promise((resolve) => { reply = resolve; }));
      const controller = useActionController({ sendAction, availableActions, actionMetadata, isMyTurn });

      expect(controller.executingAction.value).toBe(null);
      const sent = controller.execute('endTurn');
      expect(controller.executingAction.value).toBe('endTurn');
      reply({ success: false, error: 'No' });
      await sent;
      expect(controller.executingAction.value).toBe(null);
    });

    it('names the action out for the viewing seat only (#1533)', async () => {
      let reply!: (r: { success: boolean }) => void;
      sendAction.mockImplementation(() => new Promise((resolve) => { reply = resolve; }));
      const playerSeat = ref(1);
      const controller = useActionController({ sendAction, availableActions, actionMetadata, isMyTurn, playerSeat });

      const sent = controller.execute('endTurn');
      playerSeat.value = 2;
      expect(controller.executingAction.value).toBe(null);
      playerSeat.value = 1;
      expect(controller.executingAction.value).toBe('endTurn');
      reply({ success: true });
      await sent;
      expect(controller.executingAction.value).toBe(null);
    });
  });

  describe('state cleanup', () => {
    it('should clear wizard state after auto-execute', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoFill: true,
        autoExecute: true,
      });

      await controller.start('forcedPlay');
      await nextTick();
      await nextTick();

      expect(controller.currentAction.value).toBe(null);
      expect(controller.currentArgs.value).toEqual({});
      expect(sendAction).toHaveBeenCalledWith('forcedPlay', { card: 42 });
    });

    it('should clear wizard state after cancel', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      await controller.start('playCard');
      await controller.fill('card', 2);

      expect(controller.currentAction.value).toBe('playCard');
      expect(controller.currentArgs.value.card).toBe(2);

      controller.cancel();

      expect(controller.currentAction.value).toBe(null);
      expect(controller.currentArgs.value).toEqual({});
    });

    it('should track lastError after failed direct execution', async () => {
      sendAction.mockResolvedValueOnce({ success: false, error: 'Server rejected' });

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
      });

      const result = await controller.execute('endTurn');

      expect(result.success).toBe(false);
      expect(controller.lastError.value).toBe('Server rejected');
    });

    it('should clear lastError when starting new action', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      await controller.start('invalidAction');
      expect(controller.lastError.value).toContain('not available');

      await controller.start('playCard');

      expect(controller.lastError.value).toBe(null);
    });
  });

  describe('currentArgs ownership', () => {
    it('should keep args isolated to controller state', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      await controller.start('playCard');
      await controller.fill('card', 2);
      expect(controller.currentArgs.value.card).toBe(2);

      controller.cancel();
      expect(controller.currentArgs.value.card).toBeUndefined();
    });
  });

  describe('start() with initialArgs', () => {
    it('should apply initial args when starting an action', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      await controller.start('attack', { args: { attacker: 1 } });

      expect(controller.currentArgs.value.attacker).toBe(1);
      expect(controller.currentPick.value?.name).toBe('target');
    });

    it('should clear previous args before applying initial args', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      await controller.start('playCard');
      await controller.fill('card', 2);
      expect(controller.currentArgs.value.card).toBe(2);

      await controller.start('attack', { args: { attacker: 1 } });

      expect(controller.currentArgs.value.card).toBeUndefined();
      expect(controller.currentArgs.value.attacker).toBe(1);
    });

    it('should work with all args pre-filled making action ready', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoFill: false,
        autoExecute: false,
      });

      await controller.start('attack', { args: { attacker: 1, target: 10 } });

      expect(controller.isReady.value).toBe(true);
      expect(controller.currentPick.value).toBe(null);
    });
  });

  describe('selection choices', () => {
    it('should fetch choices when starting action', async () => {
      const fetchPickChoices = vi.fn().mockResolvedValue({
        success: true,
        choices: [
          { value: 'A', display: 'Choice A' },
          { value: 'B', display: 'Choice B' },
        ],
      });

      const choiceMeta: Record<string, EnrichedActionMetadata> = {
        choiceAction: {
          name: 'choiceAction',
          prompt: 'Select something',
          selections: [
            {
              name: 'item',
              type: 'choice',
              prompt: 'Select item',
            },
          ],
        },
      };

      actionMetadata.value = { ...createTestMetadata(), ...choiceMeta };
      availableActions.value = [...availableActions.value, 'choiceAction'];

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
        playerSeat: ref(0),
        fetchPickChoices,
      });

      await controller.start('choiceAction');

      expect(fetchPickChoices).toHaveBeenCalledWith('choiceAction', 'item', 0, {});
    });

    it('should track isLoadingChoices state during fetch', async () => {
      let resolveFetch: (value: any) => void;
      const fetchPromise = new Promise(resolve => { resolveFetch = resolve; });

      const fetchPickChoices = vi.fn().mockReturnValue(fetchPromise);

      const choiceMeta: Record<string, EnrichedActionMetadata> = {
        choiceAction: {
          name: 'choiceAction',
          prompt: 'Select something',
          selections: [
            { name: 'item', type: 'choice', prompt: 'Select' },
          ],
        },
      };

      actionMetadata.value = { ...createTestMetadata(), ...choiceMeta };
      availableActions.value = [...availableActions.value, 'choiceAction'];

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
        fetchPickChoices,
      });

      const startPromise = controller.start('choiceAction');

      expect(controller.isLoadingChoices.value).toBe(true);

      resolveFetch!({ success: true, choices: [] });
      await startPromise;

      expect(controller.isLoadingChoices.value).toBe(false);
    });

    it('should use fetched choices in getChoices()', async () => {
      const fetchPickChoices = vi.fn().mockResolvedValue({
        success: true,
        choices: [
          { value: 'fetched1', display: 'Fetched 1' },
          { value: 'fetched2', display: 'Fetched 2' },
        ],
      });

      const choiceMeta: Record<string, EnrichedActionMetadata> = {
        choiceAction: {
          name: 'choiceAction',
          prompt: 'Select something',
          selections: [
            { name: 'item', type: 'choice', prompt: 'Select' },
          ],
        },
      };

      actionMetadata.value = { ...createTestMetadata(), ...choiceMeta };
      availableActions.value = [...availableActions.value, 'choiceAction'];

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
        fetchPickChoices,
      });

      await controller.start('choiceAction');

      const selection = actionMetadata.value!.choiceAction.selections[0];
      const choices = controller.getChoices(selection);

      expect(choices).toHaveLength(2);
      expect(choices[0].value).toBe('fetched1');
    });

    it('should fetch choices for all selections (always-fetch approach)', async () => {
      const fetchPickChoices = vi.fn().mockResolvedValue({
        success: true,
        choices: [{ value: 'x', display: 'X' }],
      });

      const twoStepMeta: Record<string, EnrichedActionMetadata> = {
        twoStepAction: {
          name: 'twoStepAction',
          prompt: 'Two step action',
          selections: [
            {
              name: 'first',
              type: 'choice',
              prompt: 'First',
            },
            {
              name: 'second',
              type: 'choice',
              prompt: 'Second',
            },
          ],
        },
      };

      actionMetadata.value = { ...createTestMetadata(), ...twoStepMeta };
      availableActions.value = [...availableActions.value, 'twoStepAction'];

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoFill: false,
        autoExecute: false,
        fetchPickChoices,
      });

      await controller.start('twoStepAction');
      expect(fetchPickChoices).toHaveBeenCalledWith('twoStepAction', 'first', 0, {});

      fetchPickChoices.mockClear();
      await controller.fill('first', 'x');

      expect(fetchPickChoices).toHaveBeenCalledWith('twoStepAction', 'second', 0, { first: 'x' });
    });
  });

  describe('currentChoices', () => {
    it('should return choices for current selection', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoFill: false,
        autoExecute: false,
      });

      await controller.start('playCard');

      const choices = controller.currentChoices.value;

      expect(choices).toHaveLength(3);
      expect(choices[0].display).toBe('Ace of Spades');
    });

    it('should return empty array when no action started', () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      const choices = controller.currentChoices.value;

      expect(choices).toEqual([]);
    });
  });

  describe('error recovery', () => {
    it('should allow retry after validation error', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      await controller.start('playCard');

      let result = await controller.fill('card', 999);
      expect(result.valid).toBe(false);
      expect(controller.lastError.value).toContain('Invalid');

      result = await controller.fill('card', 2);
      expect(result.valid).toBe(true);
      expect(controller.currentArgs.value.card).toBe(2);
    });

    it('should clear error on new action start', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      await controller.start('invalidAction');
      expect(controller.lastError.value).not.toBeNull();

      await controller.start('playCard');
      expect(controller.lastError.value).toBeNull();
    });
  });

  describe('fetching choices', () => {
    it('should not throw filling without a fetchPickChoices callback', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      await controller.start('playCard');

      await controller.fill('card', 1);
    });

    it("labels a pick a start fills from the board by the candidate's own words (#1313)", async () => {
      const fetchPickChoices = vi.fn(async () => ({ success: true, validElements: [] }));
      const controller = useActionController({
        sendAction, availableActions, actionMetadata, isMyTurn, autoExecute: false, playerSeat: ref(0), fetchPickChoices,
      });

      await controller.start('movePiece', { args: { piece: 100 } });

      expect(controller.getCollectedPick('piece')?.display).toBe('Pawn A');
    });

    it('asks nothing for what each action can start with when no action is active (#1192, #1615)', async () => {
      const fetchPickChoices = vi.fn(async () => ({ success: true, validElements: [] }));

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
        playerSeat: ref(0),
        fetchPickChoices,
      });
      await nextTick();

      expect([...controller.startCandidates.value.keys()]).toEqual(['movePiece', 'attack']);
      expect(fetchPickChoices).not.toHaveBeenCalled();
    });
  });

  describe('disabled selections', () => {
    it('should reject disabled choice value with reason string', async () => {
      const disabledMeta: Record<string, EnrichedActionMetadata> = {
        selectCard: {
          name: 'selectCard',
          prompt: 'Select a card',
          selections: [
            {
              name: 'card',
              type: 'choice',
              prompt: 'Pick a card',
              choices: [
                { value: 1, display: 'Ace of Spades' },
                { value: 2, display: 'King of Hearts', disabled: 'Already played' },
                { value: 3, display: 'Queen of Diamonds' },
              ],
            },
          ],
        },
      };

      actionMetadata.value = { ...createTestMetadata(), ...disabledMeta };
      availableActions.value = [...availableActions.value, 'selectCard'];

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      await controller.start('selectCard');
      const result = await controller.fill('card', 2);

      expect(result.valid).toBe(false);
      expect(result.error).toBe('Selection disabled: Already played');
      expect(controller.currentArgs.value.card).toBeUndefined();
    });

    it('should reject disabled value in multiSelect array', async () => {
      const disabledMultiMeta: Record<string, EnrichedActionMetadata> = {
        selectCards: {
          name: 'selectCards',
          prompt: 'Select cards',
          selections: [
            {
              name: 'cards',
              type: 'choice',
              prompt: 'Pick cards',
              multiSelect: { min: 1, max: 3 },
              choices: [
                { value: 1, display: 'Card A' },
                { value: 2, display: 'Card B', disabled: 'In use' },
                { value: 3, display: 'Card C' },
              ],
            },
          ],
        },
      };

      actionMetadata.value = { ...createTestMetadata(), ...disabledMultiMeta };
      availableActions.value = [...availableActions.value, 'selectCards'];

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      await controller.start('selectCards');
      const result = await controller.fill('cards', [1, 2]);

      expect(result.valid).toBe(false);
      expect(result.error).toBe('Selection disabled: In use');
    });

    it('should auto-fill the single enabled choice when others are disabled', async () => {
      const disabledAutoFillMeta: Record<string, EnrichedActionMetadata> = {
        forcedSelect: {
          name: 'forcedSelect',
          prompt: 'Select item',
          selections: [
            {
              name: 'item',
              type: 'choice',
              prompt: 'Pick an item',
              choices: [
                { value: 'a', display: 'Item A', disabled: 'Exhausted' },
                { value: 'b', display: 'Item B' },
                { value: 'c', display: 'Item C', disabled: 'Locked' },
              ],
            },
          ],
        },
      };

      actionMetadata.value = { ...createTestMetadata(), ...disabledAutoFillMeta };
      availableActions.value = [...availableActions.value, 'forcedSelect'];

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoFill: true,
        autoExecute: false,
      });

      await controller.start('forcedSelect');
      await nextTick();

      expect(controller.currentArgs.value.item).toBe('b');
      expect(controller.isReady.value).toBe(true);
    });

    it('should NOT auto-fill when all choices are disabled', async () => {
      const allDisabledMeta: Record<string, EnrichedActionMetadata> = {
        allDisabled: {
          name: 'allDisabled',
          prompt: 'All disabled',
          selections: [
            {
              name: 'item',
              type: 'choice',
              prompt: 'Pick an item',
              choices: [
                { value: 'a', display: 'Item A', disabled: 'Exhausted' },
                { value: 'b', display: 'Item B', disabled: 'Locked' },
              ],
            },
          ],
        },
      };

      actionMetadata.value = { ...createTestMetadata(), ...allDisabledMeta };
      availableActions.value = [...availableActions.value, 'allDisabled'];

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoFill: true,
        autoExecute: false,
      });

      await controller.start('allDisabled');
      await nextTick();

      expect(controller.currentArgs.value.item).toBeUndefined();
      expect(controller.currentPick.value?.name).toBe('item');
      expect(controller.isReady.value).toBe(false);
    });

    it('should include disabled field in getChoices() return values', async () => {
      const disabledChoicesMeta: Record<string, EnrichedActionMetadata> = {
        withDisabled: {
          name: 'withDisabled',
          prompt: 'Action with disabled choices',
          selections: [
            {
              name: 'item',
              type: 'choice',
              prompt: 'Pick an item',
              choices: [
                { value: 1, display: 'Enabled Item' },
                { value: 2, display: 'Disabled Item', disabled: 'Out of stock' },
              ],
            },
          ],
        },
      };

      actionMetadata.value = { ...createTestMetadata(), ...disabledChoicesMeta };
      availableActions.value = [...availableActions.value, 'withDisabled'];

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoFill: false,
        autoExecute: false,
      });

      await controller.start('withDisabled');

      const choices = controller.currentChoices.value;

      expect(choices).toHaveLength(2);
      expect(choices[0].disabled).toBeUndefined();
      expect(choices[1].disabled).toBe('Out of stock');
    });

    it('should allow filling enabled choices when disabled ones exist', async () => {
      const mixedMeta: Record<string, EnrichedActionMetadata> = {
        mixedChoices: {
          name: 'mixedChoices',
          prompt: 'Mixed choices',
          selections: [
            {
              name: 'card',
              type: 'choice',
              prompt: 'Pick a card',
              choices: [
                { value: 1, display: 'Ace', disabled: 'Not allowed' },
                { value: 2, display: 'King' },
                { value: 3, display: 'Queen' },
              ],
            },
          ],
        },
      };

      actionMetadata.value = { ...createTestMetadata(), ...mixedMeta };
      availableActions.value = [...availableActions.value, 'mixedChoices'];

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      await controller.start('mixedChoices');

      const result = await controller.fill('card', 2);
      expect(result.valid).toBe(true);
      expect(controller.currentArgs.value.card).toBe(2);
    });

    it('should reject disabled value via execute() validation', async () => {
      const disabledExecMeta: Record<string, EnrichedActionMetadata> = {
        execDisabled: {
          name: 'execDisabled',
          prompt: 'Execute with disabled',
          selections: [
            {
              name: 'target',
              type: 'choice',
              prompt: 'Pick target',
              choices: [
                { value: 'a', display: 'Target A', disabled: 'Shielded' },
                { value: 'b', display: 'Target B' },
              ],
            },
          ],
        },
      };

      actionMetadata.value = { ...createTestMetadata(), ...disabledExecMeta };
      availableActions.value = [...availableActions.value, 'execDisabled'];

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
      });

      const result = await controller.execute('execDisabled', { target: 'a' });

      expect(result.success).toBe(false);
      expect(result.error).toBe('Selection disabled: Shielded');
      expect(sendAction).not.toHaveBeenCalled();
    });

    describe('disabled element-type selections', () => {
      it('should include disabled field in getChoices() for element-type selections', () => {
        const disabledElementMeta: Record<string, EnrichedActionMetadata> = {
          moveWithDisabled: {
            name: 'moveWithDisabled',
            prompt: 'Move piece',
            selections: [
              {
                name: 'piece',
                type: 'element',
                prompt: 'Select piece',
                validElements: [
                  { id: 100, display: 'Pawn A' },
                  { id: 101, display: 'Pawn B', disabled: 'Pinned' },
                ],
              },
            ],
          },
        };

        actionMetadata.value = { ...createTestMetadata(), ...disabledElementMeta };
        availableActions.value = [...availableActions.value, 'moveWithDisabled'];

        const controller = useActionController({
          sendAction,
          availableActions,
          actionMetadata,
          isMyTurn,
          autoFill: false,
          autoExecute: false,
        });

        controller.start('moveWithDisabled');

        const selection = actionMetadata.value!.moveWithDisabled.selections[0];
        const choices = controller.getChoices(selection);

        expect(choices).toHaveLength(2);
        expect(choices[0].disabled).toBeUndefined();
        expect(choices[1].disabled).toBe('Pinned');

        const currentChoices = controller.currentChoices.value;
        expect(currentChoices).toHaveLength(2);
        expect(currentChoices[0].disabled).toBeUndefined();
        expect(currentChoices[1].disabled).toBe('Pinned');
      });

      it('should reject disabled element value via fill()', async () => {
        const disabledElementMeta: Record<string, EnrichedActionMetadata> = {
          moveWithDisabled: {
            name: 'moveWithDisabled',
            prompt: 'Move piece',
            selections: [
              {
                name: 'piece',
                type: 'element',
                prompt: 'Select piece',
                validElements: [
                  { id: 100, display: 'Pawn A' },
                  { id: 101, display: 'Pawn B', disabled: 'Pinned' },
                ],
              },
            ],
          },
        };

        actionMetadata.value = { ...createTestMetadata(), ...disabledElementMeta };
        availableActions.value = [...availableActions.value, 'moveWithDisabled'];

        const controller = useActionController({
          sendAction,
          availableActions,
          actionMetadata,
          isMyTurn,
          autoExecute: false,
        });

        await controller.start('moveWithDisabled');

        const result = await controller.fill('piece', 101);
        expect(result.valid).toBe(false);
        expect(result.error).toBe('Selection disabled: Pinned');

        const ok = await controller.fill('piece', 100);
        expect(ok.valid).toBe(true);
      });

      it('should auto-fill single enabled element when others are disabled', async () => {
        const autoFillElementMeta: Record<string, EnrichedActionMetadata> = {
          forcedElement: {
            name: 'forcedElement',
            prompt: 'Select piece',
            selections: [
              {
                name: 'piece',
                type: 'element',
                prompt: 'Select piece',
                validElements: [
                  { id: 100, display: 'Pawn A', disabled: 'Blocked' },
                  { id: 101, display: 'Pawn B' },
                ],
              },
            ],
          },
        };

        actionMetadata.value = { ...createTestMetadata(), ...autoFillElementMeta };
        availableActions.value = [...availableActions.value, 'forcedElement'];

        const controller = useActionController({
          sendAction,
          availableActions,
          actionMetadata,
          isMyTurn,
          autoFill: true,
          autoExecute: false,
        });

        await controller.start('forcedElement');
        await nextTick();

        expect(controller.currentArgs.value.piece).toBe(101);
        expect(controller.isReady.value).toBe(true);
      });
    });
  });

  describe('a follow-up the server holds for this seat (#494)', () => {
    const lootMeta: Record<string, EnrichedActionMetadata> = {
      loot: {
        name: 'loot',
        prompt: 'Loot',
        selections: [
          { name: 'where', type: 'choice', prompt: 'Where', choices: [{ value: 'north', display: 'North' }, { value: 'south', display: 'South' }] },
          { name: 'what', type: 'choice', prompt: 'What', choices: [{ value: 'gold', display: 'Gold' }, { value: 'gems', display: 'Gems' }] },
        ],
      },
    };
    const held = { action: 'loot', args: { by: 1 }, metadata: lootMeta.loot };

    async function settle(): Promise<void> {
      for (let i = 0; i < 5; i++) await nextTick();
    }

    it('starts it when it arrives in the seat state, as a page reloaded mid-chain needs', async () => {
      const heldFollowUp = ref<typeof held | undefined>(held);
      const controller = useActionController({ sendAction, availableActions, actionMetadata, isMyTurn, heldFollowUp });
      await settle();

      expect(controller.currentAction.value).toBe('loot');
      expect(controller.pendingOnServer.value).toBe(true);
      expect(controller.currentArgs.value.by).toBe(1);
    });

    it('does not start it again after the player cancels it, so another action can be taken', async () => {
      const heldFollowUp = ref<typeof held | undefined>(held);
      const controller = useActionController({ sendAction, availableActions, actionMetadata, isMyTurn, heldFollowUp });
      await settle();
      controller.cancel();
      heldFollowUp.value = { ...held };
      await settle();

      expect(controller.currentAction.value).toBe(null);
    });

    it('does not start a second copy of one an action result already started', async () => {
      const heldFollowUp = ref<typeof held | undefined>(undefined);
      actionMetadata.value = { ...createTestMetadata(), ...lootMeta };
      const controller = useActionController({ sendAction, availableActions, actionMetadata, isMyTurn, heldFollowUp });
      sendAction.mockResolvedValueOnce({ success: true, followUp: held });
      await controller.execute('endTurn');
      await settle();
      expect(controller.currentAction.value).toBe('loot');
      controller.cancel();

      heldFollowUp.value = held;
      await settle();

      expect(controller.currentAction.value).toBe(null);
    });

    it('keeps a cancelled held follow-up startable: resumeFollowUp starts it again', async () => {
      const heldFollowUp = ref<typeof held | undefined>(held);
      const controller = useActionController({ sendAction, availableActions, actionMetadata, isMyTurn, heldFollowUp });
      await settle();
      controller.cancel();
      await settle();
      expect(controller.currentAction.value).toBe(null);
      expect(controller.heldFollowUp.value?.action).toBe('loot');

      await controller.resumeFollowUp();

      expect(controller.currentAction.value).toBe('loot');
      expect(controller.pendingOnServer.value).toBe(true);
      expect(controller.currentArgs.value.by).toBe(1);
    });

    it('resumeFollowUp starts nothing while the player is viewing history (#860)', async () => {
      const heldFollowUp = ref<typeof held | undefined>(held);
      const isViewingHistory = ref(false);
      const controller = useActionController({ sendAction, availableActions, actionMetadata, isMyTurn, heldFollowUp, isViewingHistory });
      await settle();
      controller.cancel();
      isViewingHistory.value = true;
      await settle();

      await controller.resumeFollowUp();

      expect(controller.currentAction.value).toBe(null);
      expect(controller.pendingOnServer.value).toBe(false);
    });

    it('starts the held follow-up of the seat the page switches to, even one it cancelled for the last seat', async () => {
      const heldFollowUp = ref<typeof held | undefined>(held);
      const playerSeat = ref(1);
      const controller = useActionController({ sendAction, availableActions, actionMetadata, isMyTurn, heldFollowUp, playerSeat });
      await settle();
      controller.cancel();

      playerSeat.value = 2;
      heldFollowUp.value = { ...held };
      await settle();

      expect(controller.currentAction.value).toBe('loot');
    });

    it('does not interrupt an action already in progress', async () => {
      const heldFollowUp = ref<typeof held | undefined>(undefined);
      const controller = useActionController({ sendAction, availableActions, actionMetadata, isMyTurn, heldFollowUp });
      await controller.start('playCard');

      heldFollowUp.value = held;
      await settle();

      expect(controller.currentAction.value).toBe('playCard');
    });
  });

  describe('followUp + skip + auto-execute', () => {
    const followUpMeta: Record<string, EnrichedActionMetadata> = {
      collectEquipment: {
        name: 'collectEquipment',
        prompt: 'Collect equipment',
        selections: [
          {
            name: 'equipment',
            type: 'choice',
            prompt: 'Select equipment',
            optional: true,
            choices: [
              { value: 'sword', display: 'Sword' },
              { value: 'shield', display: 'Shield' },
            ],
          },
        ],
      },
    };

    async function expectFollowUpOpened(
      controller: ReturnType<typeof useActionController>,
      args: Record<string, unknown>,
    ): Promise<void> {
      await new Promise(resolve => setTimeout(resolve, 10));
      await nextTick();
      expect(controller.currentAction.value).toBe('collectEquipment');
      for (const [name, value] of Object.entries(args)) expect(controller.currentArgs.value[name]).toBe(value);
    }

    it('sends only the picks when skip triggers auto-execute; the server binds the followUp args (#662)', async () => {
      actionMetadata.value = { ...createTestMetadata(), ...followUpMeta };
      availableActions.value = [...availableActions.value, 'collectEquipment'];

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: true,
        autoFill: false,
      });

      sendAction.mockResolvedValueOnce({
        success: true,
        followUp: {
          action: 'collectEquipment',
          args: { duelistId: 42, roomId: 7 },
        },
      });

      await controller.execute('endTurn');
      await expectFollowUpOpened(controller, { duelistId: 42, roomId: 7 });

      controller.skip('equipment');
      await nextTick();
      await nextTick();

      // duelistId and roomId name no pick, so the server refuses them from a client and binds its own (#662).
      const lastCall = sendAction.mock.calls[sendAction.mock.calls.length - 1];
      expect(lastCall[0]).toBe('collectEquipment');
      expect(lastCall[1]).toEqual({});
    });

    it('sends a followUp that has no pick left to answer, since nothing else would (#1599)', async () => {
      const sail: EnrichedActionMetadata = { name: 'sail', prompt: 'Sail east', selections: [] };
      const controller = useActionController({ sendAction, availableActions, actionMetadata, isMyTurn });
      sendAction.mockResolvedValueOnce({ success: true, followUp: { action: 'sail', metadata: sail } });

      await controller.execute('endTurn');

      await vi.waitFor(() => expect(sendAction).toHaveBeenLastCalledWith('sail', {}));
    });

    it('runs the auto-execute hooks around a followUp it sends with no pick left (#1599 review F3)', async () => {
      const sail: EnrichedActionMetadata = { name: 'sail', prompt: 'Sail east', selections: [] };
      const controller = useActionController({ sendAction, availableActions, actionMetadata, isMyTurn });
      const before: string[] = [];
      const after: boolean[] = [];
      controller.onBeforeAutoExecute((actionName) => { before.push(actionName); });
      controller.onAfterAutoExecute((result) => { after.push(result.success); });
      sendAction.mockResolvedValueOnce({ success: true, followUp: { action: 'sail', metadata: sail } });

      await controller.execute('endTurn');

      await vi.waitFor(() => expect(after).toEqual([true]));
      expect(before).toEqual(['sail']);
    });

    it('sends a followUp whose args answer every pick (#1599)', async () => {
      actionMetadata.value = { ...createTestMetadata(), ...followUpMeta };
      const controller = useActionController({ sendAction, availableActions, actionMetadata, isMyTurn });
      sendAction.mockResolvedValueOnce({ success: true, followUp: { action: 'collectEquipment', args: { equipment: 'sword' } } });

      await controller.execute('endTurn');

      await vi.waitFor(() => expect(sendAction).toHaveBeenLastCalledWith('collectEquipment', { equipment: 'sword' }));
    });

    it('starts the followUp an action with NO metadata hands back, as every send path does', async () => {
      actionMetadata.value = { ...createTestMetadata(), ...followUpMeta };
      availableActions.value = [...availableActions.value, 'searchRuins'];

      const controller = useActionController({ sendAction, availableActions, actionMetadata, isMyTurn });
      sendAction.mockResolvedValueOnce({
        success: true,
        followUp: { action: 'collectEquipment', args: { roomId: 7 } },
      });

      const result = await controller.execute('searchRuins');
      expect(result.success).toBe(true);
      await expectFollowUpOpened(controller, { roomId: 7 });
    });

    it('buildServerArgs should exclude skipped selections', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
        autoFill: false,
      });

      await controller.start('optionalDiscard');
      controller.skip('card');

      expect(controller.isReady.value).toBe(true);

      const snapshot = controller.actionSnapshot.value;
      expect(snapshot).not.toBeNull();
      const cardPick = snapshot!.collectedPicks.get('card');
      expect(cardPick).toBeDefined();
      expect(cardPick!.skipped).toBe(true);
      expect(cardPick!.value).toBe(null);

      // Skipped entries are omitted, not sent as null: the server expects optional missing args to be absent.
      sendAction.mockClear();

      const controller2 = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: true,
        autoFill: false,
      });

      await controller2.start('optionalDiscard');
      controller2.skip('card');
      await nextTick();
      await nextTick();

      expect(sendAction).toHaveBeenCalled();
      const args = sendAction.mock.calls[sendAction.mock.calls.length - 1][1];
      expect(args).not.toHaveProperty('card');
    });
  });

  describe('multiSelect draft (shared in-progress selection)', () => {
    it('toggleMultiSelect accumulates in the draft, NOT in currentArgs', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      await controller.start('discardMultiple');

      await controller.toggleMultiSelect('cards', 1);
      await controller.toggleMultiSelect('cards', 2);

      expect(controller.multiSelectDraft.value).toEqual({ selectionName: 'cards', values: [1, 2], copies: [0, 0] });
      expect(controller.currentArgs.value.cards).toBeUndefined();
      expect(controller.isReady.value).toBe(false);
      expect(sendAction).not.toHaveBeenCalled();
    });

    it('toggling an already-selected value removes it from the draft', async () => {
      const controller = useActionController({
        sendAction, availableActions, actionMetadata, isMyTurn, autoExecute: false,
      });
      await controller.start('discardMultiple');

      await controller.toggleMultiSelect('cards', 1);
      await controller.toggleMultiSelect('cards', 2);
      await controller.toggleMultiSelect('cards', 1);

      expect(controller.multiSelectDraft.value).toEqual({ selectionName: 'cards', values: [2], copies: [0] });
    });

    it('respects max — additions beyond max are ignored', async () => {
      const controller = useActionController({
        sendAction, availableActions, actionMetadata, isMyTurn, autoExecute: false,
      });
      await controller.start('discardMultiple');

      await controller.toggleMultiSelect('cards', 1);
      await controller.toggleMultiSelect('cards', 2);
      await controller.toggleMultiSelect('cards', 3);
      await controller.toggleMultiSelect('cards', 4);

      expect(controller.multiSelectDraft.value?.values).toEqual([1, 2, 3]);
    });

    it('isMultiSelectSelected reflects the draft', async () => {
      const controller = useActionController({
        sendAction, availableActions, actionMetadata, isMyTurn, autoExecute: false,
      });
      await controller.start('discardMultiple');

      expect(controller.isMultiSelectSelected('cards', 1)).toBe(false);
      await controller.toggleMultiSelect('cards', 1);
      expect(controller.isMultiSelectSelected('cards', 1)).toBe(true);
      expect(controller.isMultiSelectSelected('cards', 2)).toBe(false);
    });

    it('confirmMultiSelect fills currentArgs with the full array and clears the draft', async () => {
      const controller = useActionController({
        sendAction, availableActions, actionMetadata, isMyTurn, autoExecute: false,
      });
      await controller.start('discardMultiple');

      await controller.toggleMultiSelect('cards', 1);
      await controller.toggleMultiSelect('cards', 2);
      await controller.confirmMultiSelect('cards');

      expect(controller.currentArgs.value.cards).toEqual([1, 2]);
      expect(controller.multiSelectDraft.value).toBeNull();
      expect(controller.isReady.value).toBe(true);
    });

    describe('a min-0 pick confirmed with nothing ticked (#1555)', () => {
      const zeroToThree = (name: string) => ({
        name,
        type: 'choice' as const,
        prompt: 'Hire up to 3',
        multiSelect: { min: 0, max: 3 },
        choices: ['a', 'b', 'c'].map(v => ({ value: v, display: v.toUpperCase() })),
      });

      async function startHire() {
        actionMetadata.value = {
          ...createTestMetadata(),
          hire: { name: 'hire', prompt: 'Hire', selections: [zeroToThree('picks'), zeroToThree('more')] },
        };
        availableActions.value = [...availableActions.value, 'hire'];
        const controller = useActionController({
          sendAction, availableActions, actionMetadata, isMyTurn, autoExecute: false, autoFill: false,
        });
        await controller.start('hire');
        return controller;
      }

      it('answers the pick with the empty set and moves on', async () => {
        const controller = await startHire();

        const result = await controller.confirmMultiSelect('picks');

        expect(result).toEqual({ valid: true });
        expect(controller.currentArgs.value.picks).toEqual([]);
        expect(controller.currentPick.value?.name).toBe('more');
      });

      it('a second confirm of the answered pick leaves the next list pick unanswered', async () => {
        const controller = await startHire();
        await controller.toggleMultiSelect('picks', 'a');

        await controller.confirmMultiSelect('picks');
        await controller.confirmMultiSelect('picks');

        expect(controller.currentArgs.value.picks).toEqual(['a']);
        expect(controller.currentArgs.value.more).toBeUndefined();
        expect(controller.currentPick.value?.name).toBe('more');
      });
    });

    it('min === max auto-confirms: fills currentArgs and the action becomes ready', async () => {
      actionMetadata.value = {
        ...createTestMetadata(),
        discardExactly2: {
          name: 'discardExactly2',
          prompt: 'Discard exactly 2',
          selections: [
            {
              name: 'cards',
              type: 'choice',
              prompt: 'Pick 2',
              multiSelect: { min: 2, max: 2 },
              choices: [
                { value: 1, display: 'Card 1' },
                { value: 2, display: 'Card 2' },
                { value: 3, display: 'Card 3' },
              ],
            },
          ],
        },
      };
      availableActions.value = [...availableActions.value, 'discardExactly2'];

      const controller = useActionController({
        sendAction, availableActions, actionMetadata, isMyTurn, autoExecute: false,
      });
      await controller.start('discardExactly2');

      await controller.toggleMultiSelect('cards', 1);
      expect(controller.currentArgs.value.cards).toBeUndefined();

      await controller.toggleMultiSelect('cards', 3);

      expect(controller.currentArgs.value.cards).toEqual([1, 3]);
      expect(controller.multiSelectDraft.value).toBeNull();
      expect(controller.isReady.value).toBe(true);
    });

    it('min === max auto-confirm triggers auto-execute (fill → execute)', async () => {
      actionMetadata.value = {
        ...createTestMetadata(),
        discardExactly2: {
          name: 'discardExactly2',
          prompt: 'Discard exactly 2',
          selections: [
            {
              name: 'cards',
              type: 'choice',
              prompt: 'Pick 2',
              multiSelect: { min: 2, max: 2 },
              choices: [
                { value: 1, display: 'Card 1' },
                { value: 2, display: 'Card 2' },
              ],
            },
          ],
        },
      };
      availableActions.value = [...availableActions.value, 'discardExactly2'];

      const controller = useActionController({
        sendAction, availableActions, actionMetadata, isMyTurn, autoExecute: true,
      });
      await controller.start('discardExactly2');

      await controller.toggleMultiSelect('cards', 1);
      await controller.toggleMultiSelect('cards', 2);
      await nextTick();
      await nextTick();

      expect(sendAction).toHaveBeenCalledWith('discardExactly2', { cards: [1, 2] });
    });

    it('cancel() clears the in-progress draft', async () => {
      const controller = useActionController({
        sendAction, availableActions, actionMetadata, isMyTurn, autoExecute: false,
      });
      await controller.start('discardMultiple');
      await controller.toggleMultiSelect('cards', 1);
      expect(controller.multiSelectDraft.value).not.toBeNull();

      controller.cancel();
      expect(controller.multiSelectDraft.value).toBeNull();
    });

    it('toggleMultiSelect on a non-multiSelect selection is a no-op (does not touch currentArgs)', async () => {
      const controller = useActionController({
        sendAction, availableActions, actionMetadata, isMyTurn, autoExecute: false,
      });
      await controller.start('playCard');

      await controller.toggleMultiSelect('card', 1);

      expect(controller.multiSelectDraft.value).toBeNull();
      expect(controller.currentArgs.value.card).toBeUndefined();
    });
  });

  // Only element picks produce board candidates, so the panel stays the selection surface for choices.
  describe('validElements (the board candidate surface)', () => {
    let anchoredActionMetadata: ReturnType<typeof ref<Record<string, EnrichedActionMetadata> | undefined>>;

    beforeEach(() => {
      anchoredActionMetadata = ref({
        ...createTestMetadata(),
        allAnchored: {
          name: 'allAnchored',
          selections: [{
            name: 'targets',
            type: 'choice' as const,
            choices: [
              { value: 1, display: 'Target A', refs: [{ ref: { notation: 'a5' }, role: 'target' as const }] },
              { value: 2, display: 'Target B', refs: [{ ref: { notation: 'c5' }, role: 'target' as const }] },
            ],
          }],
        },
        // id-only refs are highlight hints (Go Fish), not a reliable board click surface.
        idHintAnchored: {
          name: 'idHintAnchored',
          selections: [{
            name: 'targets',
            type: 'choice' as const,
            choices: [
              { value: 1, display: 'Target A', refs: [{ ref: { id: 10 }, role: 'target' as const }] },
              { value: 2, display: 'Target B', refs: [{ ref: { id: 11 }, role: 'target' as const }] },
            ],
          }],
        },
        selectMultiple: {
          name: 'selectMultiple',
          selections: [{
            name: 'pieces',
            type: 'elements' as const,
            validElements: [{ id: 1 }, { id: 2 }],
          }],
        },
      });
    });

    it('is empty when currentPick is null (no action in progress)', () => {
      const controller = useActionController({
        sendAction, availableActions, actionMetadata, isMyTurn,
      });
      expect(controller.currentPick.value).toBeNull();
      expect(controller.validElements.value).toEqual([]);
    });

    it('is populated when pick.type is element and the fetch returned candidates', async () => {
      const fetchPickChoices = vi.fn(async () => ({ success: true, validElements: [{ id: 100 }, { id: 101 }] }));
      const controller = useActionController({
        sendAction, availableActions, actionMetadata, isMyTurn, autoFill: false, fetchPickChoices,
      });
      await controller.start('movePiece');
      await nextTick();

      expect(controller.currentPick.value?.type).toBe('element');
      expect(controller.validElements.value.map((e) => e.id)).toEqual([100, 101]);
    });

    it('is empty when pick.type is element but nothing was fetched (vacuous case — the panel must stay the surface)', async () => {
      const controller = useActionController({
        sendAction, availableActions, actionMetadata, isMyTurn, autoFill: false,
      });
      await controller.start('movePiece');
      await nextTick();

      expect(controller.currentPick.value?.type).toBe('element');
      expect(controller.validElements.value).toEqual([]);
    });

    it('is populated for multi-element picks too', async () => {
      const fetchPickChoices = vi.fn(async () => ({ success: true, validElements: [{ id: 1 }, { id: 2 }] }));
      const extendedAvailable = ref([...availableActions.value, 'selectMultiple']);
      const controller = useActionController({
        sendAction,
        availableActions: extendedAvailable,
        actionMetadata: anchoredActionMetadata,
        isMyTurn,
        autoFill: false,
        fetchPickChoices,
      });
      await controller.start('selectMultiple');
      await nextTick();

      expect(controller.currentPick.value?.type).toBe('elements');
      expect(controller.validElements.value.map((e) => e.id)).toEqual([1, 2]);
    });

    it('is empty when pick.type is elements but nothing was fetched (vacuous case)', async () => {
      const extendedAvailable = ref([...availableActions.value, 'selectMultiple']);
      const controller = useActionController({
        sendAction,
        availableActions: extendedAvailable,
        actionMetadata: anchoredActionMetadata,
        isMyTurn,
        autoFill: false,
      });
      await controller.start('selectMultiple');
      await nextTick();

      expect(controller.currentPick.value?.type).toBe('elements');
      expect(controller.validElements.value).toEqual([]);
    });

    it('is empty for a choice pick whose choices carry no refs', async () => {
      const controller = useActionController({
        sendAction, availableActions, actionMetadata, isMyTurn, autoFill: false, autoExecute: false,
      });
      await controller.start('playCard');
      await nextTick();

      expect(controller.currentPick.value?.type).toBe('choice');
      expect(controller.validElements.value).toEqual([]);
    });

    it('is empty for a choice pick even when every choice carries a NOTATION ref', async () => {
      const extendedAvailable = ref([...availableActions.value, 'allAnchored']);
      const controller = useActionController({
        sendAction,
        availableActions: extendedAvailable,
        actionMetadata: anchoredActionMetadata,
        isMyTurn,
        autoFill: false,
        autoExecute: false,
      });
      await controller.start('allAnchored');
      await nextTick();

      expect(controller.currentPick.value?.type).toBe('choice');
      expect(controller.validElements.value).toEqual([]);
    });

    it('is empty when choices carry only id refs (highlight hints, not board cells — Go Fish ask)', async () => {
      const extendedAvailable = ref([...availableActions.value, 'idHintAnchored']);
      const controller = useActionController({
        sendAction,
        availableActions: extendedAvailable,
        actionMetadata: anchoredActionMetadata,
        isMyTurn,
        autoFill: false,
        autoExecute: false,
      });
      await controller.start('idHintAnchored');
      await nextTick();

      expect(controller.currentPick.value?.type).toBe('choice');
      expect(controller.validElements.value).toEqual([]);
    });

    it('two-step: element pick yields board candidates, the destination choice pick yields none (Checkers move)', async () => {
      const fetchPickChoices = vi.fn(async (_action: string, selectionName: string) => {
        if (selectionName === 'piece') {
          return { success: true, validElements: [{ id: 77 }, { id: 78 }] };
        }
        return {
          success: true,
          choices: [
            { value: { pieceId: 77, toNotation: 'a5' }, display: 'a5', refs: [{ ref: { notation: 'a5' }, role: 'target' as const }] },
            { value: { pieceId: 77, toNotation: 'c5' }, display: 'c5', refs: [{ ref: { notation: 'c5' }, role: 'target' as const }] },
          ],
        };
      });

      const twoStepMeta: Record<string, EnrichedActionMetadata> = {
        twoStepMove: {
          name: 'twoStepMove',
          prompt: 'Move',
          selections: [
            { name: 'piece', type: 'element' as const, prompt: 'Pick piece' },
            { name: 'destination', type: 'choice' as const, prompt: 'Pick destination', filterBy: { key: 'pieceId', selectionName: 'piece' } },
          ],
        },
      };

      const extendedAvailable = ref([...availableActions.value, 'twoStepMove']);
      const controller = useActionController({
        sendAction,
        availableActions: extendedAvailable,
        actionMetadata: ref({ ...createTestMetadata(), ...twoStepMeta }),
        isMyTurn,
        autoFill: false,
        autoExecute: false,
        fetchPickChoices,
      });

      await controller.start('twoStepMove');
      await nextTick();
      expect(controller.currentPick.value?.name).toBe('piece');
      expect(controller.validElements.value.map((e) => e.id)).toEqual([77, 78]);

      await controller.fill('piece', 77);
      await nextTick();

      expect(controller.currentPick.value?.name).toBe('destination');
      expect(controller.currentChoices.value).toHaveLength(2);
      expect(controller.validElements.value).toEqual([]);
    });
  });

  describe('tutorial suppressAutoFill', () => {
    it('Case A (default): single enabled choice auto-fills when no tutorial step is set', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoFill: true,
        autoExecute: false,
      });

      await controller.start('forcedPlay');
      await nextTick();

      expect(controller.currentArgs.value.card).toBe(42);
      expect(controller.isReady.value).toBe(true);
    });

    it('Case B (suppressed): suppressAutoFill: true keeps the taught selection unfilled', async () => {
      const tutorialStep = ref<TutorialStepView | undefined>({
        stepId: 'teach-click',
        suppressAutoFill: true,
      });

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoFill: true,
        autoExecute: false,
        tutorialStep,
      });

      await controller.start('forcedPlay');
      await nextTick();

      expect(controller.currentArgs.value.card).toBeUndefined();
      expect(controller.currentPick.value?.name).toBe('card');
    });

    it('Case C (scoped): suppressAutoFillFor scopes suppression to the taught selection; other selections auto-fill', async () => {
      const tutorialStep = ref<TutorialStepView | undefined>({
        stepId: 'teach-piece-select',
        suppressAutoFill: true,
        suppressAutoFillFor: 'from',
      });

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoFill: true,
        autoExecute: false,
        tutorialStep,
      });

      await controller.start('twoStepSingle');
      await nextTick();

      expect(controller.currentArgs.value.from).toBeUndefined();
      expect(controller.currentPick.value?.name).toBe('from');

      await controller.fill('from', 'c3');
      await nextTick();

      expect(controller.currentArgs.value.to).toBe('d4');
    });

    // A tutorial's setup may replace the board, so a stale in-progress action would hang on removed elements.
    it('Case D (R-07): turning the tutorial on resets a stale in-progress action', async () => {
      const tutorialStep = ref<TutorialStepView | undefined>(undefined);

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoFill: false,
        autoExecute: false,
        tutorialStep,
      });

      await controller.start('movePiece');
      await nextTick();
      expect(controller.currentAction.value).toBe('movePiece');

      tutorialStep.value = { stepId: 'execute-capture', suppressAutoFill: true };
      await nextTick();

      expect(controller.currentAction.value).toBe(null);
      expect(controller.currentArgs.value).toEqual({});
    });

    it('Case E (R-07 guard): advancing between tutorial steps does not reset the action', async () => {
      const tutorialStep = ref<TutorialStepView | undefined>({
        stepId: 'execute-capture',
        suppressAutoFill: true,
      });

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoFill: false,
        autoExecute: false,
        tutorialStep,
      });

      await controller.start('movePiece');
      await nextTick();
      expect(controller.currentAction.value).toBe('movePiece');

      tutorialStep.value = { stepId: 'multi-jump-continue' };
      await nextTick();

      expect(controller.currentAction.value).toBe('movePiece');
    });
  });

  // Disabled actions stay in availableActions to show their reason, so only this gate stops direct calls.
  describe('disabledActions gate', () => {
    it('refuses execute() with the reason, without sending anything to the server', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        disabledActions: ref({ endTurn: 'You must resolve the storm first.' }),
      });

      const result = await controller.execute('endTurn');

      expect(result.success).toBe(false);
      expect(result.error).toBe('You must resolve the storm first.');
      expect(sendAction).not.toHaveBeenCalled();
    });

    it('refuses start() with the reason and surfaces it as the controller error', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        disabledActions: ref({ movePiece: 'That piece is pinned.' }),
      });

      const result = await controller.start('movePiece');

      expect(result.success).toBe(false);
      expect(result.error).toBe('That piece is pinned.');
      expect(controller.currentAction.value).toBe(null);
      expect(controller.lastError.value).toBe('That piece is pinned.');
    });

    it('leaves actions that are not listed completely alone', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        disabledActions: ref({ playCard: 'No cards in hand.' }),
      });

      const result = await controller.execute('endTurn');

      expect(result.success).toBe(true);
      expect(sendAction).toHaveBeenCalled();
    });

    it('reopens the action the moment the reason goes away', async () => {
      const disabledActions = ref<Record<string, string> | undefined>({ endTurn: 'Not yet.' });
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        disabledActions,
      });

      expect((await controller.execute('endTurn')).success).toBe(false);

      disabledActions.value = {};
      expect((await controller.execute('endTurn')).success).toBe(true);
    });
  });

  describe('the viewer changing seat', () => {
    function seatedAt(playerSeat: Ref<number>, extra: Partial<Parameters<typeof useActionController>[0]> = {}) {
      return useActionController({ sendAction, availableActions, actionMetadata, isMyTurn, playerSeat, ...extra });
    }

    it('abandons an in-progress action', async () => {
      const playerSeat = ref(1);
      const controller = seatedAt(playerSeat);

      controller.start('playCard');
      await nextTick();
      expect(controller.currentAction.value).toBe('playCard');
      expect(controller.currentPick.value?.name).toBe('card');

      playerSeat.value = 2;
      await nextTick();

      expect({
        action: controller.currentAction.value,
        args: controller.currentArgs.value,
        pick: controller.currentPick.value,
      }).toEqual({ action: null, args: {}, pick: null });
    });

    it('drops the collected args as well, so nothing survives into the next seat', async () => {
      const playerSeat = ref(1);
      const controller = seatedAt(playerSeat);

      // Two selections, so binding the first leaves the action mid-draft rather than submitting it.
      controller.start('attack');
      await nextTick();
      controller.fill('attacker', 1);
      await nextTick();
      expect(controller.currentArgs.value).toEqual({ attacker: 1 });

      playerSeat.value = 2;
      await nextTick();

      expect(controller.currentArgs.value).toEqual({});
      expect(sendAction).not.toHaveBeenCalled();
    });

    it('does not ask the server to cancel, because the seat it would name is the new one', async () => {
      const playerSeat = ref(1);
      const cancelPendingAction = vi.fn().mockResolvedValue(undefined);
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        playerSeat,
        cancelPendingAction,
      });

      controller.start('playCard');
      await nextTick();
      playerSeat.value = 2;
      await nextTick();

      expect(cancelPendingAction).not.toHaveBeenCalled();
    });

    it('drops a follow-up kept from history, so the new seat does not start the old seat\'s on return (#589)', async () => {
      const playerSeat = ref(1);
      const isViewingHistory = ref(false);
      const controller = seatedAt(playerSeat, { isViewingHistory });
      let reply!: (result: unknown) => void;
      sendAction.mockReturnValueOnce(new Promise((resolve) => { reply = resolve; }));
      const loot = { name: 'loot', prompt: 'Loot', selections: [{ name: 'where', type: 'choice', prompt: 'Where', choices: [{ value: 'north', display: 'North' }] }] };

      const sent = controller.execute('endTurn');
      isViewingHistory.value = true;
      reply({ success: true, followUp: { action: 'loot', args: {}, metadata: loot } });
      await sent;
      playerSeat.value = 2;
      await nextTick();

      isViewingHistory.value = false;
      for (let i = 0; i < 5; i++) await nextTick();
      expect(controller.currentAction.value).toBeNull();
    });

    it('leaves the draft alone when the seat is re-asserted unchanged', async () => {
      const playerSeat = ref(1);
      const controller = seatedAt(playerSeat);

      controller.start('playCard');
      await nextTick();
      playerSeat.value = 1;
      await nextTick();

      expect(controller.currentAction.value).toBe('playCard');
    });
  });

});
