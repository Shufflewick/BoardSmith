import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ref, nextTick, type Ref } from 'vue';
import {
  useActionController,
  type EnrichedActionMetadata,
  type PickChoicesResult,
} from './useActionController.js';
import { createMockSendAction, createTestMetadata, startHeld } from './useActionController.test-helper.js';
import type { TutorialStepView } from '../../engine/tutorial/types.js';

describe('useActionController picks', () => {
  let sendAction: ReturnType<typeof createMockSendAction>;
  let availableActions: Ref<string[]>;
  let actionMetadata: ReturnType<typeof ref<Record<string, EnrichedActionMetadata> | undefined>>;
  let isMyTurn: Ref<boolean>;

  beforeEach(() => {
    sendAction = createMockSendAction();
    availableActions = ref(['endTurn', 'playCard', 'forcedPlay', 'optionalDiscard', 'optionalSingleChoice', 'twoStepOptionalSecond', 'movePiece', 'attack', 'discardMultiple']);
    actionMetadata = ref(createTestMetadata());
    isMyTurn = ref(true);
  });

  describe('filterBy selections', () => {
    it('should filter choices based on previous selection value', async () => {
      const filterMeta: Record<string, EnrichedActionMetadata> = {
        filterAction: {
          name: 'filterAction',
          prompt: 'Select with filter',
          selections: [
            {
              name: 'color',
              type: 'choice',
              prompt: 'Select color',
              choices: [
                { value: 'red', display: 'Red' },
                { value: 'blue', display: 'Blue' },
              ],
            },
            {
              name: 'item',
              type: 'choice',
              prompt: 'Select item',
              filterBy: { key: 'color', selectionName: 'color' },
              choices: [
                { value: { id: 1, color: 'red' }, display: 'Red Apple' },
                { value: { id: 2, color: 'red' }, display: 'Red Cherry' },
                { value: { id: 3, color: 'blue' }, display: 'Blueberry' },
                { value: { id: 4, color: 'blue' }, display: 'Blue Plum' },
              ],
            },
          ],
        },
      };

      actionMetadata.value = { ...createTestMetadata(), ...filterMeta };
      availableActions.value = [...availableActions.value, 'filterAction'];

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoFill: false,
        autoExecute: false,
      });

      await controller.start('filterAction');
      await controller.fill('color', 'red');

      const itemSelection = filterMeta.filterAction.selections[1];
      const choices = controller.getChoices(itemSelection);

      expect(choices).toHaveLength(2);
      expect(choices.every(c => (c.value as any).color === 'red')).toBe(true);
    });

    it('applies no filter while a pick named like an inherited property is unmade, as the server does (#1900)', async () => {
      const filterMeta: Record<string, EnrichedActionMetadata> = {
        filterAction: {
          name: 'filterAction',
          prompt: 'Select with filter',
          selections: [
            { name: 'constructor', type: 'choice', prompt: 'Select kind', choices: [{ value: 'red', display: 'Red' }] },
            {
              name: 'item',
              type: 'choice',
              prompt: 'Select item',
              filterBy: { key: 'color', selectionName: 'constructor' },
              choices: [
                { value: { id: 1, color: 'red' }, display: 'Red Apple' },
                { value: { id: 2, color: 'blue' }, display: 'Blueberry' },
              ],
            },
          ],
        },
      };
      actionMetadata.value = { ...createTestMetadata(), ...filterMeta };
      availableActions.value = [...availableActions.value, 'filterAction'];
      const controller = useActionController({ sendAction, availableActions, actionMetadata, isMyTurn, autoFill: false, autoExecute: false });

      await controller.start('filterAction');

      expect(controller.getChoices(filterMeta.filterAction.selections[1])).toHaveLength(2);
    });

    it('filters by an object-valued pick by its content, not its identity (#857)', async () => {
      const filterMeta: Record<string, EnrichedActionMetadata> = {
        filterAction: {
          name: 'filterAction',
          prompt: 'Select with filter',
          selections: [
            { name: 'suit', type: 'choice', prompt: 'Select suit', choices: [{ value: { s: 'H' }, display: 'Hearts' }] },
            {
              name: 'card',
              type: 'choice',
              prompt: 'Select card',
              filterBy: { key: 'suit', selectionName: 'suit' },
              choices: [
                { value: { rank: 3, suit: { s: 'H' } }, display: '3H' },
                { value: { rank: 4, suit: { s: 'S' } }, display: '4S' },
              ],
            },
          ],
        },
      };
      actionMetadata.value = filterMeta;
      availableActions.value = ['filterAction'];
      const controller = useActionController({ sendAction, availableActions, actionMetadata, isMyTurn, autoFill: false, autoExecute: false });

      await controller.start('filterAction');
      await controller.fill('suit', { s: 'H' });

      expect(controller.getChoices(filterMeta.filterAction.selections[1]).map(c => c.display)).toEqual(['3H']);
    });

    it('should return all choices when filter selection not made', () => {
      const filterMeta: Record<string, EnrichedActionMetadata> = {
        filterAction: {
          name: 'filterAction',
          prompt: 'Select with filter',
          selections: [
            {
              name: 'color',
              type: 'choice',
              prompt: 'Select color',
              choices: [{ value: 'red', display: 'Red' }],
            },
            {
              name: 'item',
              type: 'choice',
              prompt: 'Select item',
              filterBy: { key: 'color', selectionName: 'color' },
              choices: [
                { value: { id: 1, color: 'red' }, display: 'Red' },
                { value: { id: 2, color: 'blue' }, display: 'Blue' },
              ],
            },
          ],
        },
      };

      actionMetadata.value = { ...createTestMetadata(), ...filterMeta };
      availableActions.value = [...availableActions.value, 'filterAction'];

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      const itemSelection = filterMeta.filterAction.selections[1];
      const choices = controller.getChoices(itemSelection);

      expect(choices).toHaveLength(2);
    });
  });

  describe('text and number inputs', () => {
    it('should accept text input for text selection type', async () => {
      const textMeta: Record<string, EnrichedActionMetadata> = {
        nameAction: {
          name: 'nameAction',
          prompt: 'Enter name',
          selections: [
            {
              name: 'playerName',
              type: 'text',
              prompt: 'Enter your name',
            },
          ],
        },
      };

      actionMetadata.value = { ...createTestMetadata(), ...textMeta };
      availableActions.value = [...availableActions.value, 'nameAction'];

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      await controller.start('nameAction');
      const result = await controller.fill('playerName', 'Alice');

      expect(result.valid).toBe(true);
      expect(controller.currentArgs.value.playerName).toBe('Alice');
    });

    it('should accept number input for number selection type', async () => {
      const numberMeta: Record<string, EnrichedActionMetadata> = {
        bidAction: {
          name: 'bidAction',
          prompt: 'Place bid',
          selections: [
            {
              name: 'amount',
              type: 'number',
              prompt: 'Enter bid amount',
              min: 1,
              max: 100,
            },
          ],
        },
      };

      actionMetadata.value = { ...createTestMetadata(), ...numberMeta };
      availableActions.value = [...availableActions.value, 'bidAction'];

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      await controller.start('bidAction');
      const result = await controller.fill('amount', 50);

      expect(result.valid).toBe(true);
      expect(controller.currentArgs.value.amount).toBe(50);
    });

    it('should execute text action successfully', async () => {
      const textMeta: Record<string, EnrichedActionMetadata> = {
        nameAction: {
          name: 'nameAction',
          prompt: 'Enter name',
          selections: [
            { name: 'playerName', type: 'text', prompt: 'Enter name' },
          ],
        },
      };

      actionMetadata.value = { ...createTestMetadata(), ...textMeta };
      availableActions.value = [...availableActions.value, 'nameAction'];

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
      });

      const result = await controller.execute('nameAction', { playerName: 'Bob' });

      expect(result.success).toBe(true);
      expect(sendAction).toHaveBeenCalledWith('nameAction', { playerName: 'Bob' });
    });
  });

  describe('element selections', () => {
    it('should accept valid element ID', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      await controller.start('movePiece');
      const result = await controller.fill('piece', 100);

      expect(result.valid).toBe(true);
      expect(controller.currentArgs.value.piece).toBe(100);
    });

    it('should reject invalid element ID', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      await controller.start('movePiece');
      const result = await controller.fill('piece', 999);

      expect(result.valid).toBe(false);
      expect(result.error).toContain('Invalid selection');
    });

    it('should convert validElements to choices format', () => {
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
      expect(choices[1]).toEqual({ value: 101, display: 'Pawn B' });
      expect(choices[2]).toEqual({ value: 102, display: 'Knight' });
    });
  });

  describe('picks of a follow-up the server holds', () => {
    let heldFollowUp: Ref<{ action: string } | undefined>;
    beforeEach(() => {
      heldFollowUp = ref(undefined);
    });

    it('should route fill through pickStep', async () => {
      const pickStep = vi.fn().mockResolvedValue({
        success: true,
        actionComplete: false,
      });

      const heldMeta: Record<string, EnrichedActionMetadata> = {
        moveWithCallback: {
          name: 'moveWithCallback',
          prompt: 'Move a piece',
          selections: [
            {
              name: 'piece',
              type: 'choice',
              prompt: 'Select a piece',
              choices: [
                { value: 1, display: 'Pawn' },
                { value: 2, display: 'Knight' },
              ],
            },
            {
              name: 'destination',
              type: 'choice',
              prompt: 'Select destination',
              choices: [
                { value: 'a1', display: 'A1' },
                { value: 'b2', display: 'B2' },
              ],
            },
          ],
        },
      };

      actionMetadata.value = { ...createTestMetadata(), ...heldMeta };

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

      await startHeld(heldFollowUp, 'moveWithCallback');
      await controller.fill('piece', 1);

      expect(pickStep).toHaveBeenCalledWith(1, 'piece', 1, 'moveWithCallback', {});
    });

    it('should clear state when pickStep returns actionComplete', async () => {
      const pickStep = vi.fn().mockResolvedValue({
        success: true,
        actionComplete: true,
      });

      const heldMeta: Record<string, EnrichedActionMetadata> = {
        singleStepOnSelect: {
          name: 'singleStepOnSelect',
          prompt: 'Quick action',
          selections: [
            {
              name: 'target',
              type: 'choice',
              prompt: 'Pick target',
              choices: [
                { value: 'a', display: 'Alpha' },
                { value: 'b', display: 'Beta' },
              ],
            },
          ],
        },
      };

      actionMetadata.value = { ...createTestMetadata(), ...heldMeta };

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

      await startHeld(heldFollowUp, 'singleStepOnSelect');
      const result = await controller.fill('target', 'a');

      expect(result.valid).toBe(true);
      expect(controller.currentAction.value).toBeNull();
    });

    it('should route subsequent selections through pickStep when pendingOnServer', async () => {
      let callCount = 0;
      const pickStep = vi.fn().mockImplementation(async () => {
        callCount++;
        if (callCount === 1) {
          return { success: true, actionComplete: false };
        }
        return { success: true, actionComplete: true };
      });

      const heldMeta: Record<string, EnrichedActionMetadata> = {
        twoStepOnSelect: {
          name: 'twoStepOnSelect',
          prompt: 'Two steps',
          selections: [
            {
              name: 'first',
              type: 'choice',
              prompt: 'First pick',
              choices: [
                { value: 1, display: 'One' },
                { value: 2, display: 'Two' },
              ],
            },
            {
              name: 'second',
              type: 'choice',
              prompt: 'Second pick',
              choices: [
                { value: 'x', display: 'X' },
                { value: 'y', display: 'Y' },
              ],
            },
          ],
        },
      };

      actionMetadata.value = { ...createTestMetadata(), ...heldMeta };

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

      await startHeld(heldFollowUp, 'twoStepOnSelect');
      await controller.fill('first', 1);

      expect(pickStep).toHaveBeenCalledTimes(1);

      await controller.fill('second', 'x');
      expect(pickStep).toHaveBeenCalledTimes(2);
      expect(pickStep).toHaveBeenLastCalledWith(1, 'second', 'x', 'twoStepOnSelect', { first: 1 });
    });

    it('should not auto-execute when pendingOnServer is true', async () => {
      const pickStep = vi.fn().mockResolvedValue({
        success: true,
        actionComplete: false,
      });

      const heldMeta: Record<string, EnrichedActionMetadata> = {
        autoExecTest: {
          name: 'autoExecTest',
          prompt: 'Test auto-exec guard',
          selections: [
            {
              name: 'step1',
              type: 'choice',
              prompt: 'First',
              choices: [
                { value: 1, display: 'One' },
                { value: 2, display: 'Two' },
              ],
            },
          ],
        },
      };

      actionMetadata.value = { ...createTestMetadata(), ...heldMeta };

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: true,
        playerSeat: ref(1),
        pickStep,
        heldFollowUp,
      });

      await startHeld(heldFollowUp, 'autoExecTest');
      await controller.fill('step1', 1);

      expect(sendAction).not.toHaveBeenCalled();
    });

    it('should call cancelPendingAction on cancel when pendingOnServer', async () => {
      const pickStep = vi.fn().mockResolvedValue({
        success: true,
        actionComplete: false,
      });
      const cancelPendingAction = vi.fn().mockResolvedValue(undefined);

      const heldMeta: Record<string, EnrichedActionMetadata> = {
        cancelTest: {
          name: 'cancelTest',
          prompt: 'Cancel test',
          selections: [
            {
              name: 'step1',
              type: 'choice',
              prompt: 'First',
              choices: [
                { value: 1, display: 'One' },
                { value: 2, display: 'Two' },
              ],
            },
            {
              name: 'step2',
              type: 'choice',
              prompt: 'Second',
              choices: [
                { value: 'a', display: 'A' },
              ],
            },
          ],
        },
      };

      actionMetadata.value = { ...createTestMetadata(), ...heldMeta };

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
        playerSeat: ref(1),
        pickStep,
        cancelPendingAction,
        heldFollowUp,
      });

      await startHeld(heldFollowUp, 'cancelTest');
      await controller.fill('step1', 1);

      controller.cancel();
      expect(cancelPendingAction).toHaveBeenCalledWith(1);
      expect(controller.currentAction.value).toBeNull();
    });

    it('should not call cancelPendingAction on cancel when NOT pendingOnServer', async () => {
      const cancelPendingAction = vi.fn().mockResolvedValue(undefined);

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
        cancelPendingAction,
      });

      await controller.start('playCard');
      controller.cancel();

      expect(cancelPendingAction).not.toHaveBeenCalled();
    });
  });

  describe('.manual() selection actions (AUTOEXEC-01 / F-02)', () => {
    function makeDrawMeta(name: string, manual: boolean): Record<string, EnrichedActionMetadata> {
      return {
        [name]: {
          name,
          prompt: 'Draw',
          manual,
          selections: [
            {
              name: 'source',
              type: 'choice',
              prompt: 'Pick a source',
              choices: [{ value: 'deck', display: 'Deck' }],
            },
          ],
        },
      };
    }

    it('does NOT auto-fill/auto-execute a single-choice .manual() action', async () => {
      actionMetadata.value = { ...createTestMetadata(), ...makeDrawMeta('drawManual', true) };
      availableActions.value = [...availableActions.value, 'drawManual'];

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: true,
        autoFill: true,
        playerSeat: ref(1),
      });

      await controller.start('drawManual');
      await nextTick();

      expect(sendAction).not.toHaveBeenCalled();
      expect(controller.currentArgs.value.source).toBeUndefined();
      expect(controller.currentAction.value).toBe('drawManual');

      await controller.fill('source', 'deck');
      await nextTick();
      expect(sendAction).toHaveBeenCalledWith('drawManual', { source: 'deck' });
    });

    it('negative control: a NON-manual single-choice action DOES auto-execute', async () => {
      actionMetadata.value = { ...createTestMetadata(), ...makeDrawMeta('drawAuto', false) };
      availableActions.value = [...availableActions.value, 'drawAuto'];

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: true,
        autoFill: true,
        playerSeat: ref(1),
      });

      await controller.start('drawAuto');
      await nextTick();

      expect(sendAction).toHaveBeenCalledWith('drawAuto', { source: 'deck' });
    });

    function makeTwoStepMeta(manual: boolean): Record<string, EnrichedActionMetadata> {
      const name = manual ? 'allocateManual' : 'allocateAuto';
      return {
        [name]: {
          name,
          prompt: 'Allocate',
          manual,
          selections: [
            {
              name: 'target',
              type: 'choice',
              prompt: 'Pick a target',
              choices: [
                { value: 'a', display: 'A' },
                { value: 'b', display: 'B' },
              ],
            },
            {
              name: 'dice',
              type: 'choice',
              prompt: 'Pick the dice',
              dependsOn: 'target',
              choices: [{ value: 'only', display: 'Only set' }],
            },
          ],
        },
      };
    }

    it('does NOT auto-fill a later single-choice selection reached through fill()', async () => {
      actionMetadata.value = { ...createTestMetadata(), ...makeTwoStepMeta(true) };
      availableActions.value = [...availableActions.value, 'allocateManual'];

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: true,
        autoFill: true,
        playerSeat: ref(1),
      });

      await controller.start('allocateManual');
      await nextTick();
      await controller.fill('target', 'a');
      await nextTick();

      expect(sendAction).not.toHaveBeenCalled();
      expect(controller.currentArgs.value.dice).toBeUndefined();
      expect(controller.currentPick.value?.name).toBe('dice');

      await controller.fill('dice', 'only');
      await nextTick();
      expect(sendAction).toHaveBeenCalledWith('allocateManual', { target: 'a', dice: 'only' });
    });

    it('negative control: a NON-manual action still auto-fills the later single-choice selection', async () => {
      actionMetadata.value = { ...createTestMetadata(), ...makeTwoStepMeta(false) };
      availableActions.value = [...availableActions.value, 'allocateAuto'];

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: true,
        autoFill: true,
        playerSeat: ref(1),
      });

      await controller.start('allocateAuto');
      await nextTick();
      await controller.fill('target', 'a');
      await nextTick();

      expect(sendAction).toHaveBeenCalledWith('allocateAuto', { target: 'a', dice: 'only' });
    });
  });

  describe('followUp auto-fill submission (R-04)', () => {
    // Uses pickStep, not sendAction with full args: a full-args doAction would bypass the multi-jump hang.

    it('should submit continuation through pickStep when all followUp selections auto-fill to single choice', async () => {
      const pickStep = vi.fn().mockResolvedValue({
        success: true,
        actionComplete: true,
      });

      const multiJumpMeta: Record<string, EnrichedActionMetadata> = {
        jump: {
          name: 'jump',
          prompt: 'Continue jump',
          selections: [
            {
              name: 'piece',
              type: 'choice',
              prompt: 'Jumping piece (pre-filled)',
              choices: [{ value: 5, display: 'Piece 5' }],
            },
            {
              name: 'destination',
              type: 'choice',
              prompt: 'Jump destination (one legal choice)',
              choices: [{ value: 'd4', display: 'Square d4' }],
            },
          ],
        },
      };

      actionMetadata.value = { ...createTestMetadata(), ...multiJumpMeta };
      availableActions.value = [...availableActions.value, 'jump'];

      sendAction.mockResolvedValueOnce({
        success: true,
        followUp: {
          action: 'jump',
          args: { piece: 5 },
          display: { piece: 'Piece 5' },
        },
      });

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: true,
        autoFill: true,
        playerSeat: ref(0),
        pickStep,
      });

      await controller.execute('endTurn');
      await new Promise(resolve => setTimeout(resolve, 10));
      await nextTick();

      expect(pickStep).toHaveBeenCalled();
      const call = pickStep.mock.calls[0];
      expect(call[0]).toBe(0);
      expect(call[1]).toBe('destination');
      expect(call[2]).toBe('d4');
      expect(call[3]).toBe('jump');
      expect(call[4]).toMatchObject({ piece: 5, destination: 'd4' });

      expect(controller.currentAction.value).toBeNull();
      expect(controller.pendingOnServer.value).toBe(false);

      expect(sendAction).toHaveBeenCalledTimes(1);
    });

    it('should NOT submit via pickStep when followUp has multiple destination choices (user must choose)', async () => {
      const pickStep = vi.fn().mockResolvedValue({
        success: true,
        actionComplete: false,
      });

      const multiChoiceMeta: Record<string, EnrichedActionMetadata> = {
        jump: {
          name: 'jump',
          prompt: 'Continue jump',
          selections: [
            {
              name: 'piece',
              type: 'choice',
              prompt: 'Jumping piece (pre-filled)',
              choices: [{ value: 5, display: 'Piece 5' }],
            },
            {
              name: 'destination',
              type: 'choice',
              prompt: 'Jump destination (two choices — user picks)',
              choices: [
                { value: 'd4', display: 'Square d4' },
                { value: 'f4', display: 'Square f4' },
              ],
            },
          ],
        },
      };

      actionMetadata.value = { ...createTestMetadata(), ...multiChoiceMeta };
      availableActions.value = [...availableActions.value, 'jump'];

      sendAction.mockResolvedValueOnce({
        success: true,
        followUp: {
          action: 'jump',
          args: { piece: 5 },
          display: { piece: 'Piece 5' },
        },
      });

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: true,
        autoFill: true,
        playerSeat: ref(0),
        pickStep,
      });

      await controller.execute('endTurn');
      await new Promise(resolve => setTimeout(resolve, 10));
      await nextTick();

      expect(pickStep).not.toHaveBeenCalled();
      expect(controller.currentAction.value).toBe('jump');
    });

    it('should submit continuation through pickStep when tutorialStep suppressAutoFill lifts (R-04 timing race)', async () => {
      // The followUp starts before the broadcast that advances tutorialStep, so auto-fill is still suppressed then.

      const tutorialStep = ref<TutorialStepView | undefined>({
        stepId: 'execute-capture',
        suppressAutoFill: true,
        content: [],
      });

      const pickStep = vi.fn().mockResolvedValue({
        success: true,
        actionComplete: true,
      });

      const multiJumpMeta: Record<string, EnrichedActionMetadata> = {
        jump: {
          name: 'jump',
          prompt: 'Continue jump',
          selections: [
            {
              name: 'piece',
              type: 'choice',
              prompt: 'Jumping piece (pre-filled)',
              choices: [{ value: 5, display: 'Piece 5' }],
            },
            {
              name: 'destination',
              type: 'choice',
              prompt: 'Jump destination (one legal choice)',
              choices: [{ value: 'd4', display: 'Square d4' }],
            },
          ],
        },
      };

      actionMetadata.value = { ...createTestMetadata(), ...multiJumpMeta };
      availableActions.value = [...availableActions.value, 'jump'];

      sendAction.mockResolvedValueOnce({
        success: true,
        followUp: {
          action: 'jump',
          args: { piece: 5 },
          display: { piece: 'Piece 5' },
        },
      });

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: true,
        autoFill: true,
        playerSeat: ref(0),
        pickStep,
        tutorialStep,
      });

      await controller.execute('endTurn');
      await new Promise(resolve => setTimeout(resolve, 10));
      await nextTick();

      expect(pickStep).not.toHaveBeenCalled();
      expect(controller.currentAction.value).toBe('jump');
      expect(controller.pendingOnServer.value).toBe(true);

      tutorialStep.value = {
        stepId: 'multi-jump-continue',
        content: [],
      };

      await nextTick();
      await nextTick();
      await new Promise(resolve => setTimeout(resolve, 10));

      expect(pickStep).toHaveBeenCalled();
      const call = pickStep.mock.calls[0];
      expect(call[1]).toBe('destination');
      expect(call[2]).toBe('d4');
      expect(call[3]).toBe('jump');

      expect(controller.currentAction.value).toBeNull();
      expect(controller.pendingOnServer.value).toBe(false);

      expect(sendAction).toHaveBeenCalledTimes(1);
    });

    it('should NOT change behavior when followUp has no pickStep (sendAction path)', async () => {
      const noPickStepMeta: Record<string, EnrichedActionMetadata> = {
        collect: {
          name: 'collect',
          prompt: 'Collect item',
          selections: [
            {
              name: 'item',
              type: 'choice',
              prompt: 'Select item (one choice, optional)',
              optional: true,
              choices: [{ value: 'coin', display: 'Coin' }],
            },
          ],
        },
      };

      actionMetadata.value = { ...createTestMetadata(), ...noPickStepMeta };
      availableActions.value = [...availableActions.value, 'collect'];

      sendAction.mockResolvedValueOnce({
        success: true,
        followUp: {
          action: 'collect',
          args: { sector: 3 },
          display: { sector: 'Sector 3' },
        },
      });
      sendAction.mockResolvedValueOnce({ success: true });

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: true,
        autoFill: false,
        playerSeat: ref(0),
      });

      await controller.execute('endTurn');
      await new Promise(resolve => setTimeout(resolve, 10));
      await nextTick();

      expect(controller.currentAction.value).toBe('collect');

      controller.skip('item');
      await nextTick();
      await nextTick();

      expect(sendAction).toHaveBeenCalledTimes(2);
      const lastCall = sendAction.mock.calls[1];
      expect(lastCall[0]).toBe('collect');
      expect(lastCall[1]).toEqual({});
    });
  });

  describe('R-06: stale choice-fetch race after action completion', () => {
    it('discards in-flight fetch result once cancel() has moved the action on (R-06)', async () => {
      let resolveOldFetch!: (result: PickChoicesResult) => void;
      const oldFetchPromise = new Promise<PickChoicesResult>((resolve) => {
        resolveOldFetch = resolve;
      });

      const fetchPickChoices = vi.fn().mockReturnValueOnce(oldFetchPromise);

      const moveMeta: Record<string, EnrichedActionMetadata> = {
        move: {
          name: 'move',
          prompt: 'Move piece',
          selections: [
            { name: 'destination', type: 'choice', prompt: 'Select destination' },
          ],
        },
      };
      actionMetadata.value = { ...createTestMetadata(), ...moveMeta };
      availableActions.value = [...availableActions.value, 'move'];

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
        autoFill: false,
        playerSeat: ref(0),
        fetchPickChoices,
      });

      const startPromise = controller.start('move');

      controller.cancel();

      resolveOldFetch({ success: true, choices: [{ value: 'stale', display: 'Stale Destination' }] });

      await startPromise;
      await nextTick();

      expect(controller.currentAction.value).toBeNull();
      expect(controller.actionSnapshot?.value).toBeNull();
      expect(controller.isLoadingChoices.value).toBe(false);
    });

    it('does not write stale choices into the new action snapshot (R-06 new-action pollution)', async () => {
      let resolveOldFetch!: (result: PickChoicesResult) => void;
      const oldFetchPromise = new Promise<PickChoicesResult>((resolve) => {
        resolveOldFetch = resolve;
      });

      const fetchPickChoices = vi.fn()
        .mockReturnValueOnce(oldFetchPromise)
        .mockResolvedValue({ success: true, choices: [] });

      const moveMeta: Record<string, EnrichedActionMetadata> = {
        move: {
          name: 'move',
          prompt: 'Move piece',
          selections: [
            { name: 'destination', type: 'choice', prompt: 'Select destination' },
          ],
        },
      };
      actionMetadata.value = { ...createTestMetadata(), ...moveMeta };
      availableActions.value = [...availableActions.value, 'move'];

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
        autoFill: false,
        playerSeat: ref(0),
        fetchPickChoices,
      });

      const startPromise1 = controller.start('move');

      controller.cancel();

      const startPromise2 = controller.start('move');

      resolveOldFetch({ success: true, choices: [{ value: 'stale', display: 'Stale Destination' }] });

      await startPromise1;
      await startPromise2;
      await nextTick();

      const snapshot = controller.actionSnapshot?.value;
      const destSnapshot = snapshot?.pickSnapshots.get('destination');
      if (destSnapshot?.choices) {
        expect(destSnapshot.choices.map(c => c.value)).not.toContain('stale');
      }
      expect(controller.isLoadingChoices.value).toBe(false);
    });

    describe('a stale request settling while the next action loads (#663)', () => {
      function held() {
        let resolve!: (result: PickChoicesResult) => void;
        let reject!: (err: unknown) => void;
        const promise = new Promise<PickChoicesResult>((res, rej) => { resolve = res; reject = rej; });
        return { promise, resolve, reject };
      }

      function startCancelStart() {
        const a = held();
        const b = held();
        const destinations = [a.promise, b.promise];
        const fetchPickChoices = vi.fn(() => destinations.shift()!);
        actionMetadata.value = {
          ...createTestMetadata(),
          move: {
            name: 'move',
            prompt: 'Move piece',
            selections: [{ name: 'destination', type: 'choice', prompt: 'Select destination' }],
          },
        };
        availableActions.value = [...availableActions.value, 'move'];
        const controller = useActionController({
          sendAction, availableActions, actionMetadata, isMyTurn,
          autoExecute: false, autoFill: false, playerSeat: ref(0), fetchPickChoices,
        });
        const startA = controller.start('move');
        controller.cancel();
        const startB = controller.start('move');
        return { controller, a, b, startA, startB };
      }

      it('keeps loading until the current request settles, and shows only its choices', async () => {
        const { controller, a, b, startA, startB } = startCancelStart();
        expect(controller.isLoadingChoices.value).toBe(true);

        a.resolve({ success: true, choices: [{ value: 'stale', display: 'Stale' }] });
        await startA;
        await nextTick();
        expect(controller.isLoadingChoices.value).toBe(true);
        expect(controller.actionSnapshot?.value?.pickSnapshots.has('destination')).toBe(false);

        b.resolve({ success: true, choices: [{ value: 'fresh', display: 'Fresh' }] });
        await startB;
        await nextTick();
        expect(controller.isLoadingChoices.value).toBe(false);
        expect(controller.actionSnapshot?.value?.pickSnapshots.get('destination')?.choices?.map(c => c.value))
          .toEqual(['fresh']);
      });

      it('does not report a stale request\'s failure against the next action', async () => {
        const { controller, a, b, startA, startB } = startCancelStart();
        vi.spyOn(console, 'error').mockImplementation(() => {});

        a.reject(new Error('connection lost'));
        await startA;
        await nextTick();
        expect(controller.lastError.value).toBeNull();
        expect(controller.isLoadingChoices.value).toBe(true);

        b.resolve({ success: true, choices: [{ value: 'fresh', display: 'Fresh' }] });
        await startB;
        expect(controller.isLoadingChoices.value).toBe(false);
      });

      it('ends loading when the action is cancelled and nothing replaces it', async () => {
        const a = held();
        actionMetadata.value = {
          ...createTestMetadata(),
          move: {
            name: 'move',
            prompt: 'Move piece',
            selections: [{ name: 'destination', type: 'choice', prompt: 'Select destination' }],
          },
        };
        availableActions.value = [...availableActions.value, 'move'];
        const controller = useActionController({
          sendAction, availableActions, actionMetadata, isMyTurn,
          autoExecute: false, autoFill: false, playerSeat: ref(0),
          fetchPickChoices: vi.fn().mockReturnValueOnce(a.promise),
        });
        void controller.start('move');
        expect(controller.isLoadingChoices.value).toBe(true);
        controller.cancel();
        expect(controller.isLoadingChoices.value).toBe(false);
      });
    });

    it('isLoadingChoices is true while fetch is in-flight and false after (R-06 loading guard)', async () => {
      let resolveDeferred!: (result: PickChoicesResult) => void;
      const deferredPromise = new Promise<PickChoicesResult>((resolve) => {
        resolveDeferred = resolve;
      });

      const fetchPickChoices = vi.fn().mockReturnValue(deferredPromise);

      const moveMeta: Record<string, EnrichedActionMetadata> = {
        move: {
          name: 'move',
          prompt: 'Move piece',
          selections: [
            { name: 'destination', type: 'choice', prompt: 'Select destination' },
          ],
        },
      };
      actionMetadata.value = { ...createTestMetadata(), ...moveMeta };
      availableActions.value = [...availableActions.value, 'move'];

      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
        autoFill: false,
        playerSeat: ref(0),
        fetchPickChoices,
      });

      const startPromise = controller.start('move');

      await nextTick();

      expect(controller.isLoadingChoices.value).toBe(true);

      resolveDeferred({ success: true, choices: [] });
      await startPromise;
      await nextTick();

      expect(controller.isLoadingChoices.value).toBe(false);
      const snapshot = controller.actionSnapshot?.value;
      const destSnapshot = snapshot?.pickSnapshots.get('destination');
      expect(destSnapshot?.choices).toEqual([]);
    });
  });

  it("asks a pick with the prompt its fetch answered, which a world's offer leaves out when it reads an earlier pick (#1350)", async () => {
    actionMetadata.value = {
      ...createTestMetadata(),
      build: {
        name: 'build',
        selections: [
          { name: 'plot', type: 'choice', prompt: 'Plot', choices: [{ value: 'commons', display: 'Commons' }] },
          { name: 'size', type: 'choice' },
        ],
      },
    };
    availableActions.value = [...availableActions.value, 'build'];
    const fetchPickChoices = vi.fn(async (_action: string, pick: string): Promise<PickChoicesResult> =>
      pick === 'size'
        ? { success: true, prompt: 'Size for commons', choices: [{ value: 'small', display: 'Small' }] }
        : { success: true, choices: [{ value: 'commons', display: 'Commons' }] });
    const controller = useActionController({
      sendAction, availableActions, actionMetadata, isMyTurn,
      autoExecute: false, autoFill: false, playerSeat: ref(0), fetchPickChoices,
    });

    await controller.start('build');
    expect(controller.currentPick.value?.prompt).toBe('Plot');
    await controller.fill('plot', 'commons');

    expect(controller.currentPick.value?.prompt).toBe('Size for commons');
  });

  it("asks a later NUMBER pick for its prompt too, since a world's offer leaves a function one out (#1350)", async () => {
    actionMetadata.value = {
      ...createTestMetadata(),
      refuel: {
        name: 'refuel',
        selections: [
          { name: 'ship', type: 'choice', prompt: 'Ship', choices: [{ value: 'dory', display: 'Dory' }] },
          { name: 'amount', type: 'number' },
        ],
      },
    };
    availableActions.value = [...availableActions.value, 'refuel'];
    const fetchPickChoices = vi.fn(async (_action: string, pick: string): Promise<PickChoicesResult> =>
      pick === 'amount'
        ? { success: true, prompt: 'Fuel for the dory' }
        : { success: true, choices: [{ value: 'dory', display: 'Dory' }] });
    const controller = useActionController({
      sendAction, availableActions, actionMetadata, isMyTurn,
      autoExecute: false, autoFill: false, playerSeat: ref(0), fetchPickChoices,
    });

    await controller.start('refuel');
    await controller.fill('ship', 'dory');

    expect(controller.currentPick.value?.prompt).toBe('Fuel for the dory');
  });

  function boardWithCrewForDory() {
    actionMetadata.value = {
      ...createTestMetadata(),
      board: {
        name: 'board',
        selections: [
          { name: 'ship', type: 'choice', prompt: 'Ship', choices: [{ value: 'dory', display: 'Dory' }, { value: 'skiff', display: 'Skiff' }] },
          { name: 'crew', type: 'choice', prompt: 'Crew' },
        ],
      },
    };
    availableActions.value = [...availableActions.value, 'board'];
    const crew = [{ value: 'ann', display: 'Ann' }, { value: 'bo', display: 'Bo' }];
    const fetchPickChoices = vi.fn(async (_action: string, pick: string, _player: number, args: Record<string, unknown>): Promise<PickChoicesResult> => {
      if (pick !== 'crew') return { success: true, choices: [{ value: 'dory', display: 'Dory' }, { value: 'skiff', display: 'Skiff' }] };
      return args.ship === 'dory'
        ? { success: true, prompt: 'Crew for dory', choices: crew, multiSelect: { min: 1, max: 1 } }
        : { success: false, error: 'The skiff has no crew list yet' };
    });
    return useActionController({
      sendAction, availableActions, actionMetadata, isMyTurn,
      autoExecute: false, autoFill: false, playerSeat: ref(0), fetchPickChoices,
    });
  }

  it("drops a later pick's fetched snapshot when an earlier pick is cleared, so it is asked again (#1354)", async () => {
    const controller = boardWithCrewForDory();
    await controller.start('board');
    await controller.fill('ship', 'dory');
    expect(controller.currentPick.value?.prompt).toBe('Crew for dory');

    controller.clear('ship');

    expect(controller.actionSnapshot.value?.pickSnapshots.has('crew')).toBe(false);
    expect(controller.actionSnapshot.value?.pickSnapshots.has('ship')).toBe(true);
  });

  it('clears the answers to the picks after a cleared one, so they are asked again against the new value (#1359)', async () => {
    const controller = boardWithCrewForDory();
    await controller.start('board');
    await controller.fill('ship', 'dory');
    await controller.fill('crew', ['ann']);
    expect(controller.currentArgs.value).toEqual({ ship: 'dory', crew: ['ann'] });

    controller.clear('ship');
    await controller.fill('ship', 'skiff');

    expect(controller.currentArgs.value).toEqual({ ship: 'skiff' });
    expect(controller.actionSnapshot.value?.collectedPicks.has('crew')).toBe(false);
    expect(controller.currentPick.value?.name).toBe('crew');
    expect(controller.isReady.value).toBe(false);
  });

  it("drops a pick's fetched prompt and bounds when its re-ask is refused, so the old answer's are not shown (#1354)", async () => {
    const controller = boardWithCrewForDory();
    await controller.start('board');
    await controller.fill('ship', 'dory');
    expect(controller.currentPick.value?.prompt).toBe('Crew for dory');

    await controller.fill('ship', 'skiff');

    expect(controller.currentPick.value?.name).toBe('crew');
    expect(controller.currentPick.value?.prompt).toBe('Crew');
    expect(controller.currentPick.value?.multiSelect).toBeUndefined();
    expect(controller.lastError.value).toBe('The skiff has no crew list yet');
  });

  function boardWithHeldCrew() {
    actionMetadata.value = {
      ...createTestMetadata(),
      board: {
        name: 'board',
        selections: [
          { name: 'ship', type: 'choice', prompt: 'Ship', choices: [{ value: 'dory', display: 'Dory' }, { value: 'skiff', display: 'Skiff' }] },
          { name: 'crew', type: 'choice', prompt: 'Crew', choices: [{ value: 'ann', display: 'Ann' }] },
        ],
      },
    };
    availableActions.value = [...availableActions.value, 'board'];
    const held = new Map<string, () => void>();
    const fetchPickChoices = vi.fn(async (_action: string, pick: string, _player: number, args: Record<string, unknown>): Promise<PickChoicesResult> => {
      if (pick !== 'crew') return { success: true, choices: [{ value: 'dory', display: 'Dory' }, { value: 'skiff', display: 'Skiff' }] };
      await new Promise<void>(resolve => { held.set(String(args.ship), resolve); });
      return { success: true, prompt: `Crew for ${String(args.ship)}`, choices: [{ value: 'ann', display: 'Ann' }, { value: 'bo', display: 'Bo' }] };
    });
    const controller = useActionController({
      sendAction, availableActions, actionMetadata, isMyTurn,
      autoExecute: false, playerSeat: ref(0), fetchPickChoices,
    });
    const settle = async (ship: string) => {
      await vi.waitFor(() => expect(held.has(ship)).toBe(true));
      held.get(ship)?.();
      await nextTick();
    };
    return { controller, fetchPickChoices, settle };
  }

  it.each([true, false])("neither joins nor keeps a later pick's fetch still out for an earlier pick's old answer, cleared first: %s (#1358)", async (clearFirst) => {
    const { controller, fetchPickChoices, settle } = boardWithHeldCrew();
    await controller.start('board');

    const doryFill = controller.fill('ship', 'dory');
    await nextTick();
    if (clearFirst) controller.clear('ship');
    const skiffFill = controller.fill('ship', 'skiff');
    await settle('skiff');
    await settle('dory');
    await Promise.all([doryFill, skiffFill]);

    expect(fetchPickChoices).toHaveBeenCalledWith('board', 'crew', 0, { ship: 'skiff' });
    expect(controller.currentPick.value?.prompt).toBe('Crew for skiff');
  });

  it("keeps loading while the fetch for an earlier pick's new answer is still out (#1358 review F2)", async () => {
    const { controller, settle } = boardWithHeldCrew();
    await controller.start('board');

    const doryFill = controller.fill('ship', 'dory');
    const skiffFill = controller.fill('ship', 'skiff');
    await settle('dory');
    expect(controller.isLoadingChoices.value).toBe(true);
    await settle('skiff');
    await Promise.all([doryFill, skiffFill]);

    expect(controller.isLoadingChoices.value).toBe(false);
  });

  it.each([false, true])("keeps loading while a later pick's fetch is out after an earlier pick's settles, both in one tick: %s (#1367)", async (oneTick) => {
    actionMetadata.value = {
      ...createTestMetadata(),
      board: {
        name: 'board',
        selections: [
          { name: 'ship', type: 'choice', prompt: 'Ship', choices: [{ value: 'dory', display: 'Dory' }] },
          { name: 'crew', type: 'choice', prompt: 'Crew', choices: [{ value: 'ann', display: 'Ann' }] },
        ],
      },
    };
    availableActions.value = [...availableActions.value, 'board'];
    const held = new Map<string, (result: PickChoicesResult) => void>();
    const fetchPickChoices = vi.fn((_action: string, pick: string) =>
      new Promise<PickChoicesResult>(resolve => { held.set(pick, resolve); }));
    const controller = useActionController({
      sendAction, availableActions, actionMetadata, isMyTurn,
      autoExecute: false, playerSeat: ref(0), fetchPickChoices,
    });

    const started = controller.start('board');
    const filled = controller.fill('ship', 'dory');
    await vi.waitFor(() => expect(held.has('crew')).toBe(true));
    held.get('ship')?.({ success: true, choices: [{ value: 'dory', display: 'Dory' }, { value: 'skiff', display: 'Skiff' }] });
    if (!oneTick) {
      await started;
      expect(controller.isLoadingChoices.value).toBe(true);
    }

    held.get('crew')?.({ success: true, choices: [{ value: 'ann', display: 'Ann' }, { value: 'bo', display: 'Bo' }] });
    await Promise.all([started, filled]);
    expect(controller.isLoadingChoices.value).toBe(false);
  });

  it("does not auto-fill the next pick from a fill whose answer was cleared while its fetch was out (#1358 review F1)", async () => {
    const { controller, settle } = boardWithHeldCrew();
    await controller.start('board');

    const doryFill = controller.fill('ship', 'dory');
    await nextTick();
    controller.clear('ship');
    await settle('dory');

    expect(await doryFill).toMatchObject({ valid: false });
    expect(controller.currentArgs.value).toEqual({});
  });

  it("does not auto-fill the next pick from a start whose answer was cleared while its fetch was out (#1358 review F3)", async () => {
    const { controller, settle } = boardWithHeldCrew();

    const starting = controller.start('board', { args: { ship: 'dory' } });
    await nextTick();
    controller.clear('ship');
    await settle('dory');
    await starting;

    expect(controller.currentArgs.value).toEqual({});
  });

  it("applies a pick's prefill against the fetch for an earlier pick's new answer, not the dropped one (#1358 review F4)", async () => {
    const { controller, settle } = boardWithHeldCrew();
    const starting = controller.start('board', { args: { ship: 'dory' }, prefill: { crew: 'bo' } });
    await nextTick();

    const skiffFill = controller.fill('ship', 'skiff');
    await settle('dory');
    await settle('skiff');
    await Promise.all([starting, skiffFill]);

    await vi.waitFor(() => expect(controller.currentArgs.value).toEqual({ ship: 'skiff', crew: 'bo' }));
    expect(controller.lastError.value).toBeNull();
  });

  it("asks a pick again when it comes up while its fetch for an earlier pick's old answer is still out (#1358)", async () => {
    actionMetadata.value = {
      ...createTestMetadata(),
      board: {
        name: 'board',
        selections: [
          { name: 'ship', type: 'choice', prompt: 'Ship', choices: [{ value: 'dory', display: 'Dory' }] },
          { name: 'crew', type: 'choice', prompt: 'Crew' },
        ],
      },
    };
    availableActions.value = [...availableActions.value, 'board'];
    let settleFirst: (() => void) | undefined;
    let crewAsks = 0;
    const fetchPickChoices = vi.fn(async (_action: string, pick: string): Promise<PickChoicesResult> => {
      if (pick !== 'crew') return { success: true, choices: [{ value: 'dory', display: 'Dory' }] };
      crewAsks++;
      if (crewAsks === 1) await new Promise<void>(resolve => { settleFirst = resolve; });
      return { success: true, prompt: `Crew, ask ${crewAsks}`, choices: [{ value: 'ann', display: 'Ann' }, { value: 'bo', display: 'Bo' }] };
    });
    const controller = useActionController({
      sendAction, availableActions, actionMetadata, isMyTurn,
      autoExecute: false, playerSeat: ref(0), fetchPickChoices,
    });

    const starting = controller.start('board');
    await vi.waitFor(() => expect(settleFirst).toBeDefined());
    controller.clear('ship');
    await vi.waitFor(() => expect(crewAsks).toBe(2));
    settleFirst?.();
    await starting;

    await vi.waitFor(() => expect(controller.actionSnapshot.value?.pickSnapshots.get('crew')?.prompt).toBe('Crew, ask 2'));
  });

  describe('multiSelect validation', () => {
    it('should store multiSelect array in wizard mode', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoExecute: false,
      });

      await controller.start('discardMultiple');
      await controller.fill('cards', [1, 2]);

      expect(controller.currentArgs.value.cards).toEqual([1, 2]);
      expect(controller.isReady.value).toBe(true);
    });

    it('should send multiSelect array via sendAction when ready', async () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
        autoFill: false,
        autoExecute: true,
      });

      await controller.start('discardMultiple');
      await controller.fill('cards', [1, 2, 3]);

      expect(controller.isReady.value).toBe(true);
      await nextTick();
      await nextTick();

      expect(sendAction).toHaveBeenCalledWith('discardMultiple', { cards: [1, 2, 3] });
    });

    it('should have multiSelect metadata available', () => {
      const controller = useActionController({
        sendAction,
        availableActions,
        actionMetadata,
        isMyTurn,
      });

      const meta = controller.getActionMetadata('discardMultiple');
      expect(meta).toBeDefined();
      expect(meta!.selections[0].multiSelect).toEqual({ min: 2, max: 3 });
    });

    describe('function-valued multiSelect reading a prior sibling selection (v4.8-WR01)', () => {
      it('uses the server-resolved snapshot (real prior args) instead of the stale metadata baked with knownArgs={}', async () => {
        // Static metadata is baked with no args bound, so this bound is deliberately wrong; the fetch has the real one.
        const pickByCountMeta: Record<string, EnrichedActionMetadata> = {
          pickByCount: {
            name: 'pickByCount',
            prompt: 'Pick items by count',
            selections: [
              {
                name: 'count',
                type: 'choice',
                prompt: 'How many?',
                choices: [
                  { value: 1, display: 'One' },
                  { value: 3, display: 'Three' },
                ],
              },
              {
                name: 'items',
                type: 'elements',
                prompt: 'Select items',
                multiSelect: { min: 1, max: 1 },
                validElements: [{ id: 1 }, { id: 2 }, { id: 3 }],
              },
            ],
          },
        };

        actionMetadata.value = { ...createTestMetadata(), ...pickByCountMeta };
        availableActions.value = [...availableActions.value, 'pickByCount'];

        const fetchPickChoices = vi.fn().mockImplementation(
          async (_actionName: string, selectionName: string, _player: number, currentArgs: Record<string, unknown>): Promise<PickChoicesResult> => {
            if (selectionName === 'items') {
              return {
                success: true,
                validElements: [{ id: 1 }, { id: 2 }, { id: 3 }],
                multiSelect: { min: 1, max: currentArgs.count as number },
              };
            }
            return { success: true, choices: [{ value: 1, display: 'One' }, { value: 3, display: 'Three' }] };
          }
        );

        const controller = useActionController({
          sendAction,
          availableActions,
          actionMetadata,
          isMyTurn,
          autoExecute: false,
          autoFill: false,
          playerSeat: ref(0),
          fetchPickChoices,
        });

        await controller.start('pickByCount');
        await controller.fill('count', 3);

        await controller.toggleMultiSelect('items', 1);
        await controller.toggleMultiSelect('items', 2);
        await controller.toggleMultiSelect('items', 3);

        expect(controller.multiSelectDraft.value?.values).toEqual([1, 2, 3]);
      });
    });

    describe('fill() rejects a scalar for a multiSelect pick (UIX-02)', () => {
      it('rejects a scalar with the UI-SPEC error and does not mutate state or forward to the server', async () => {
        const controller = useActionController({
          sendAction,
          availableActions,
          actionMetadata,
          isMyTurn,
          autoExecute: false,
        });

        await controller.start('discardMultiple');
        const result = await controller.fill('cards', 5);

        expect(result.valid).toBe(false);
        expect(result.error).toContain("'cards' is a multiSelect selection");
        expect(result.error).toContain('min 2, max 3');
        expect(result.error).toContain('requires an array');
        expect(controller.lastError.value).toBe(result.error);
        expect(controller.currentArgs.value.cards).toBeUndefined();
        expect(sendAction).not.toHaveBeenCalled();
      });

      it('still accepts an array for a multiSelect pick', async () => {
        const controller = useActionController({
          sendAction,
          availableActions,
          actionMetadata,
          isMyTurn,
          autoExecute: false,
        });

        await controller.start('discardMultiple');
        const result = await controller.fill('cards', [1, 2]);

        expect(result.valid).toBe(true);
        expect(controller.currentArgs.value.cards).toEqual([1, 2]);
      });

      it('still accepts a scalar for a non-multiSelect pick', async () => {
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
      });

      it('unwraps a single choice-object for a multiSelect pick, then rejects it via the multiSelect guard', async () => {
        const controller = useActionController({
          sendAction,
          availableActions,
          actionMetadata,
          isMyTurn,
          autoExecute: false,
        });

        await controller.start('discardMultiple');
        const result = await controller.fill('cards', { value: 1, display: 'Card 1' });

        expect(result.valid).toBe(false);
        expect(result.error).toContain("'cards' is a multiSelect selection");
        expect(controller.currentArgs.value.cards).toBeUndefined();
      });
    });
  });
});
