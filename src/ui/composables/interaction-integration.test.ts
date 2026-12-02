// @vitest-environment jsdom

import { describe, it, expect, vi } from 'vitest';
import { nextTick, ref } from 'vue';
import { useActionController } from './useActionController.js';
import { useBoardActionBridge } from './useBoardActionBridge.js';
import { createBoardInteraction } from './useBoardInteraction.js';
import { shouldDeferChoicePickToBoard } from '../components/auto-ui/action-panel-helpers.js';
import type { EnrichedActionMetadata, ChoiceWithRefs } from './useActionControllerTypes.js';
import type { RunnerIdentity } from './useBoardActionBridge.js';
import GridBoardRenderer from '../components/auto-ui/renderers/GridBoardRenderer.vue';
import { mountBoardRenderer } from '../components/auto-ui/renderers/board-renderer-a11y.test-helper.js';
import type { GameElement } from '../components/auto-ui/auto-ui-helpers.js';

const offersAll = () => true;

const A_GAME: RunnerIdentity = { gameInstanceId: 'game-a', restoreEpoch: 0 };

async function flush(n = 6): Promise<void> {
  for (let i = 0; i < n; i++) {
    await nextTick();
    await Promise.resolve();
  }
}

function wireActionToBoard(
  action: EnrichedActionMetadata,
  fetchPickChoices: NonNullable<Parameters<typeof useActionController>[0]['fetchPickChoices']>,
  runnerIdentity = ref<RunnerIdentity | undefined>(A_GAME),
) {
  const isMyTurn = ref(true);
  const availableActions = ref([action.name]);
  const actionMetadata = ref({ [action.name]: action });
  const controller = useActionController({
    sendAction: vi.fn().mockResolvedValue({ success: true }),
    availableActions, actionMetadata, isMyTurn,
    autoFill: false, autoExecute: false, fetchPickChoices,
  });
  const board = createBoardInteraction();
  useBoardActionBridge({
    controller, boardInteraction: board, isMyTurn, autoEndTurn: ref(true), actionMetadata, availableActions,
    disabledActions: ref(undefined), isViewingHistory: ref(false), runnerIdentity,
  });
  return { controller, board };
}

const checkersMoveAction: EnrichedActionMetadata = {
  name: 'move',
  prompt: 'Move',
  selections: [
    { name: 'piece', type: 'element', prompt: 'Select a piece' },
    {
      name: 'destination',
      type: 'choice',
      prompt: 'Select destination',
      filterBy: { key: 'pieceId', selectionName: 'piece' },
    },
  ],
};

const simpleDestinationChoices = [
  {
    value: { pieceId: 42, toNotation: 'a5' },
    display: 'a5',
    refs: [
      { ref: { notation: 'b6' }, role: 'source' as const },
      { ref: { notation: 'a5' }, role: 'target' as const },
    ],
  },
  {
    value: { pieceId: 42, toNotation: 'c5' },
    display: 'c5',
    refs: [
      { ref: { notation: 'b6' }, role: 'source' as const },
      { ref: { notation: 'c5' }, role: 'target' as const },
    ],
  },
];

const multiJumpChoices = [
  {
    value: { pieceId: 42, fromNotation: 'b6', toNotation: 'd4', capturedNotations: ['c5', 'c3'] },
    display: 'd4 (capture)',
    refs: [
      { ref: { notation: 'b6' }, role: 'source' as const },
      { ref: { notation: 'd4' }, role: 'target' as const },
      { ref: { notation: 'c5' }, role: 'highlight' as const },
      { ref: { notation: 'c3' }, role: 'highlight' as const },
    ],
  },
];

const hexPlacementAction: EnrichedActionMetadata = {
  name: 'place',
  prompt: 'Place stone',
  selections: [
    { name: 'hex', type: 'element', prompt: 'Choose a hex' },
  ],
};

describe('Board + controller interaction integration', () => {

  it('A1: board-select of Checkers piece populates destination choices on the board and in currentChoices', async () => {
    const isMyTurn = ref(true);
    const autoEndTurn = ref(true);
    const availableActions = ref(['move']);
    const actionMetadata = ref({ move: checkersMoveAction });
    const sendAction = vi.fn().mockResolvedValue({ success: true });

    const fetchPickChoices = vi.fn(async (_action: string, selectionName: string) => {
      if (selectionName === 'piece') {
        return { success: true, validElements: [{ id: 42, display: 'b6' }] };
      }
      if (selectionName === 'destination') {
        return { success: true, choices: simpleDestinationChoices };
      }
      return { success: false, error: `Unknown selection: ${selectionName}` };
    });

    // A mock controller would miss the fill, fetch, snapshotVersion, currentChoices chain.
    const controller = useActionController({
      sendAction,
      availableActions,
      actionMetadata,
      isMyTurn,
      autoFill: false,
      autoExecute: false,
      fetchPickChoices,
    });

    const board = createBoardInteraction();

    useBoardActionBridge({
      controller,
      boardInteraction: board,
      isMyTurn,
      autoEndTurn,
      actionMetadata,
      availableActions,
      disabledActions: ref(undefined), isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
    });

    await flush();

    expect(controller.currentAction.value).toBe('move');
    expect(controller.currentPick.value?.name).toBe('piece');
    expect(board.isSelectableElement({ id: 42 })).toBe(true);

    board.triggerElementSelect({ id: 42 });

    await flush();

    expect(controller.currentPick.value?.name).toBe('destination');
    expect(controller.currentChoices.value.length).toBe(2);

    expect(board.isSelectableElement({ notation: 'a5' })).toBe(true);
    expect(board.isSelectableElement({ notation: 'c5' })).toBe(true);

    // Two is under the reading threshold, so the pick stays in the panel rather than handed to the board.
    expect(controller.validElements.value).toEqual([]);
    expect(shouldDeferChoicePickToBoard(controller.currentChoices.value, offersAll)).toBe(false);
    expect(controller.currentChoices.value.map((c) => c.display)).toEqual(['a5', 'c5']);
  });

  it('A2: multi-jump destination highlights source + target + 2 captured cells simultaneously', () => {
    const board = createBoardInteraction();

    const choice = multiJumpChoices[0];
    board.setHoveredChoice({
      value: choice.value,
      display: choice.display,
      sourceRefs: choice.refs.filter(r => r.role === 'source').map(r => r.ref),
      targetRefs: choice.refs.filter(r => r.role === 'target' || r.role === 'highlight').map(r => r.ref),
    });

    expect(board.isHighlighted({ notation: 'b6' })).toBe(true);
    expect(board.isHighlighted({ notation: 'd4' })).toBe(true);
    expect(board.isHighlighted({ notation: 'c5' })).toBe(true);
    expect(board.isHighlighted({ notation: 'c3' })).toBe(true);

    expect(board.isHighlighted({ notation: 'e7' })).toBe(false);
    expect(board.isHighlighted({ notation: 'a1' })).toBe(false);
  });

  function setupChurn(initialActions: string[]) {
    const isMyTurn = ref(true);
    const autoEndTurn = ref(true);
    const availableActions = ref<string[]>(initialActions);
    const actionMetadata = ref<Record<string, EnrichedActionMetadata>>({
      move: checkersMoveAction,
      endTurn: { name: 'endTurn', prompt: 'End Turn', selections: [] },
    });
    const sendAction = vi.fn().mockResolvedValue({ success: true });
    const fetchPickChoices = vi.fn(async (_action: string, selectionName: string) => {
      if (selectionName === 'piece') return { success: true, validElements: [{ id: 42, display: 'b6' }] };
      if (selectionName === 'destination') return { success: true, choices: simpleDestinationChoices };
      return { success: false, error: `Unknown selection: ${selectionName}` };
    });
    const controller = useActionController({
      sendAction, availableActions, actionMetadata, isMyTurn,
      autoFill: false, autoExecute: false, fetchPickChoices,
    });
    const board = createBoardInteraction();
    useBoardActionBridge({ controller, boardInteraction: board, isMyTurn, autoEndTurn, actionMetadata, availableActions, disabledActions: ref(undefined), isViewingHistory: ref(false), runnerIdentity: ref(A_GAME) });
    return { isMyTurn, autoEndTurn, availableActions, actionMetadata, sendAction, controller, board };
  }

  it('RACE-1: turn-transition churn — sole move auto-starts and survives (not a manual button)', async () => {
    const s = setupChurn([]);
    await flush();

    s.availableActions.value = ['endTurn'];
    await flush();
    s.availableActions.value = ['move'];
    await flush();
    await flush();

    expect(s.controller.currentAction.value).toBe('move');
    expect(s.controller.currentPick.value?.name).toBe('piece');
    expect(s.board.isSelectableElement({ id: 42 })).toBe(true);
  });

  it('RACE-2: a transient empty availableActions does not tear down a started action', async () => {
    const s = setupChurn(['move']);
    await flush();
    expect(s.controller.currentAction.value).toBe('move');

    s.availableActions.value = [];
    await flush();

    expect(s.controller.currentAction.value).toBe('move');
    expect(s.controller.currentPick.value?.name).toBe('piece');
  });

  it('RACE-3: a sole no-selection endTurn still auto-executes (auto-advance not regressed)', async () => {
    const isMyTurn = ref(false);
    const autoEndTurn = ref(true);
    const availableActions = ref<string[]>([]);
    const actionMetadata = ref<Record<string, EnrichedActionMetadata>>({
      endTurn: { name: 'endTurn', prompt: 'End Turn', selections: [] },
    });
    const sendAction = vi.fn(async (name: string) => {
      if (name === 'endTurn') {
        isMyTurn.value = false;
        availableActions.value = [];
      }
      return { success: true };
    });
    const controller = useActionController({
      sendAction, availableActions, actionMetadata, isMyTurn,
      autoFill: false, autoExecute: false,
      fetchPickChoices: vi.fn(async () => ({ success: false, error: 'n/a' })),
    });
    const board = createBoardInteraction();
    useBoardActionBridge({ controller, boardInteraction: board, isMyTurn, autoEndTurn, actionMetadata, availableActions, disabledActions: ref(undefined), isViewingHistory: ref(false), runnerIdentity: ref(A_GAME) });
    await flush();

    isMyTurn.value = true;
    availableActions.value = ['endTurn'];
    await flush();

    expect(sendAction).toHaveBeenCalledWith('endTurn', {});
  });

  it('A3: Hex single-step placement — one board click selects+auto-executes (regression guard)', async () => {
    const isMyTurn = ref(true);
    const autoEndTurn = ref(true);
    const availableActions = ref(['place']);
    const actionMetadata = ref({ place: hexPlacementAction });
    const sendAction = vi.fn().mockResolvedValue({ success: true });

    const fetchPickChoices = vi.fn(async (_action: string, selectionName: string) => {
      if (selectionName === 'hex') {
        return {
          success: true,
          validElements: [{ id: 10, display: '0,0' }, { id: 11, display: '1,0' }],
        };
      }
      return { success: false, error: `Unknown selection: ${selectionName}` };
    });

    const controller = useActionController({
      sendAction,
      availableActions,
      actionMetadata,
      isMyTurn,
      autoFill: false,
      autoExecute: true,
      fetchPickChoices,
    });

    const board = createBoardInteraction();

    useBoardActionBridge({
      controller,
      boardInteraction: board,
      isMyTurn,
      autoEndTurn,
      actionMetadata,
      availableActions,
      disabledActions: ref(undefined), isViewingHistory: ref(false), runnerIdentity: ref(A_GAME),
    });

    await flush();

    expect(board.isSelectableElement({ id: 10 })).toBe(true);
    expect(board.isSelectableElement({ id: 11 })).toBe(true);

    board.triggerElementSelect({ id: 10 });

    await flush();

    expect(sendAction).toHaveBeenCalledWith('place', { hex: 10 });
    expect(sendAction).toHaveBeenCalledTimes(1);
  });

  it('B17: an undo (restoreEpoch bump) discards the open pick and re-offers from the restored position', async () => {
    const isMyTurn = ref(true);
    const autoEndTurn = ref(true);
    // Byte-identical across the undo on purpose: an in-turn undo leaves availableActions unchanged.
    const availableActions = ref(['move']);
    const actionMetadata = ref<Record<string, EnrichedActionMetadata>>({
      move: { name: 'move', prompt: 'Move', selections: [{ name: 'destination', type: 'element', prompt: 'Where to?' }] },
    });
    const sendAction = vi.fn().mockResolvedValue({ success: true });
    const runnerIdentity = ref<RunnerIdentity | undefined>(A_GAME);

    let pawnRoom = 2;
    const fetchPickChoices = vi.fn(async (_action: string, selectionName: string) => {
      if (selectionName !== 'destination') return { success: false, error: `Unknown selection: ${selectionName}` };
      return {
        success: true,
        validElements: [1, 2, 3].filter((id) => id !== pawnRoom).map((id) => ({ id, display: `room${id}` })),
      };
    });

    const controller = useActionController({
      sendAction, availableActions, actionMetadata, isMyTurn,
      autoFill: false, autoExecute: false, fetchPickChoices,
    });
    const board = createBoardInteraction();
    useBoardActionBridge({
      controller, boardInteraction: board, isMyTurn, autoEndTurn, actionMetadata, availableActions,
      disabledActions: ref(undefined),
      isViewingHistory: ref(false),
      runnerIdentity,
    });

    await flush();
    expect(controller.currentAction.value).toBe('move');
    expect(board.isSelectableElement({ id: 1 })).toBe(true);
    expect(board.isSelectableElement({ id: 3 })).toBe(true);
    expect(board.isSelectableElement({ id: 2 })).toBe(false);

    pawnRoom = 1;
    runnerIdentity.value = { ...A_GAME, restoreEpoch: 1 };
    await flush();

    expect(board.isSelectableElement({ id: 1 })).toBe(false);
    expect(controller.currentAction.value).toBe('move');
    expect(board.isSelectableElement({ id: 2 })).toBe(true);
    expect(board.isSelectableElement({ id: 3 })).toBe(true);

    expect(sendAction).not.toHaveBeenCalled();
  });

  it('B17: the first observed epoch is not a restore, and an unchanged epoch never tears down a pick', async () => {
    const runnerIdentity = ref<RunnerIdentity | undefined>(undefined);
    const fetchPickChoices = vi.fn(async () => ({
      success: true,
      validElements: [{ id: 10, display: 'a1' }, { id: 11, display: 'a2' }],
    }));
    const { controller, board } = wireActionToBoard(hexPlacementAction, fetchPickChoices, runnerIdentity);

    await flush();
    // Epoch 7 on the first state means undone before this client connected, not a restore for it.
    runnerIdentity.value = { ...A_GAME, restoreEpoch: 7 };
    await flush();
    expect(controller.currentAction.value).toBe('place');
    expect(board.isSelectableElement({ id: 10 })).toBe(true);

    board.triggerElementSelect({ id: 10 });
    await flush();
    // A new object, the same identity: a re-broadcast builds a fresh one each time.
    runnerIdentity.value = { ...A_GAME, restoreEpoch: 7 };
    await flush();
    expect(controller.currentAction.value).toBe('place');
    expect(controller.currentArgs.value.hex).toBe(10);
  });

  it('#356: a new game at the same step discards the open multi-select and offers the new deal', async () => {
    // availableActions and restoreEpoch match across a new game, so only gameInstanceId can tear the pick down.
    const discard: EnrichedActionMetadata = {
      name: 'discard',
      prompt: 'Discard',
      selections: [{ name: 'cards', type: 'elements', prompt: 'Select 2 cards', multiSelect: { min: 2, max: 2 } }],
    };
    let hand = [11, 12, 13, 14, 15, 16];
    const fetchPickChoices = vi.fn(async () => ({
      success: true,
      validElements: hand.map((id) => ({ id, display: `card ${id}` })),
      multiSelect: { min: 2, max: 2 },
    }));
    const runnerIdentity = ref<RunnerIdentity | undefined>(A_GAME);
    const { controller, board } = wireActionToBoard(discard, fetchPickChoices, runnerIdentity);

    await flush();
    expect(controller.currentAction.value).toBe('discard');
    await controller.toggleMultiSelect('cards', 11);
    expect(controller.multiSelectDraft.value?.values).toEqual([11]);

    hand = [41, 42, 43, 44, 45, 46];
    runnerIdentity.value = { gameInstanceId: 'game-b', restoreEpoch: 0 };
    await flush();

    expect(controller.currentAction.value).toBe('discard');
    expect(controller.multiSelectDraft.value).toBeNull();
    expect(controller.validElements.value.map((e) => e.id)).toEqual(hand);
    expect(board.isSelectableElement({ id: 11 })).toBe(false);
    expect(board.isSelectableElement({ id: 41 })).toBe(true);
  });


  it('a 3,720-space chooseFrom the panel hands over is reachable, space by space, on the board', async () => {
    const placePack: EnrichedActionMetadata = {
      name: 'placePack',
      prompt: 'Buy and place a pack',
      selections: [{ name: 'space', type: 'choice', prompt: 'Choose where the pack goes' }],
    };
    const spaceChoices = Array.from({ length: 3720 }, (_, i) => ({
      value: `s${i}`,
      display: `Space ${i}`,
      refs: [{ ref: { notation: `s${i}` }, role: 'target' as const }],
      ...(i === 5 ? { disabled: 'Too close to the enemy' } : {}),
    }));
    const { controller, board } = wireActionToBoard(
      placePack,
      vi.fn(async () => ({ success: true, choices: spaceChoices })),
    );
    await flush();

    expect(controller.currentPick.value?.name).toBe('space');
    expect(shouldDeferChoicePickToBoard(controller.currentChoices.value, offersAll)).toBe(true);
    for (let i = 0; i < 3720; i++) {
      expect(board.isSelectableElement({ notation: `s${i}` })).toBe(true);
    }
    expect(board.isDisabledElement({ notation: 's5' })).toBe('Too close to the enemy');

    board.triggerElementSelect({ notation: 's3000' });
    await flush();
    expect(controller.currentArgs.value.space).toBe('s3000');
  });


  function wireRecruit(choices: ChoiceWithRefs[]) {
    const recruit: EnrichedActionMetadata = {
      name: 'recruit',
      prompt: 'Recruit a piece',
      selections: [{ name: 'piece', type: 'choice', prompt: 'Choose a piece to recruit' }],
    };
    return wireActionToBoard(recruit, vi.fn(async () => ({ success: true, choices })));
  }

  it('a 3,720-piece chooseFrom anchored by element id is reachable, piece by piece, on the board', async () => {
    const pieceChoices = Array.from({ length: 3720 }, (_, i) => ({
      value: `p${i}`,
      display: `Piece ${i}`,
      refs: [{ ref: { id: 1000 + i }, role: 'target' as const }],
      ...(i === 5 ? { disabled: 'Already recruited' } : {}),
    }));
    const { controller, board } = wireRecruit(pieceChoices);
    await flush();

    expect(controller.currentPick.value?.name).toBe('piece');
    expect(shouldDeferChoicePickToBoard(controller.currentChoices.value, offersAll)).toBe(true);
    for (let i = 0; i < 3720; i++) {
      expect(board.isSelectableElement({ id: 1000 + i })).toBe(true);
    }
    expect(board.isDisabledElement({ id: 1005 })).toBe('Already recruited');
    expect(board.candidateLabel({ id: 1300 })).toBe('Piece 300');

    board.triggerElementSelect({ id: 4000 });
    await flush();
    expect(controller.currentArgs.value.piece).toBe('p3000');
  });

  it.each([
    ['an element id', { id: 1000 }],
    ['a notation', { notation: 'a1' }],
  ])('two candidates naming one element by %s: the board chooses the first, whichever kind', async (_kind, shared) => {
    const { controller, board } = wireRecruit([
      { value: 'first', display: 'First', refs: [{ ref: shared, role: 'target' }] },
      { value: 'second', display: 'Second', refs: [{ ref: shared, role: 'target' }] },
    ]);
    await flush();

    const element = { id: 1000, notation: 'a1' };
    expect(board.candidateLabel(element)).toBe('First');
    board.triggerElementSelect(element);
    await flush();
    expect(controller.currentArgs.value.piece).toBe('first');
  });

  function gridBoard(): GameElement {
    const cells: GameElement[] = [];
    for (let r = 0; r < 2; r++) {
      for (let c = 0; c < 3; c++) {
        cells.push({
          id: 100 + r * 3 + c,
          className: 'Space',
          name: `cell-${r * 3 + c}`,
          attributes: { row: r, col: c, notation: String.fromCharCode(97 + c) + (r + 1) },
          children: [],
        });
      }
    }
    return {
      id: 1,
      className: 'Board',
      name: 'Board',
      attributes: { $layout: 'grid', $rowCoord: 'row', $colCoord: 'col' },
      children: cells,
    };
  }

  it.each([
    ['element id', (cell: number) => ({ id: 100 + cell })],
    ['notation', (cell: number) => ({ notation: String.fromCharCode(97 + (cell % 3)) + (Math.floor(cell / 3) + 1) })],
  ])('the keyboard walks a chooseFrom anchored by %s on the board and Enter chooses', async (_kind, refOf) => {
    const { controller, board } = wireRecruit(
      [1, 2, 4].map((cell) => ({
        value: `cell${cell}`,
        display: `Cell ${cell}`,
        refs: [{ ref: refOf(cell), role: 'target' as const }],
      })),
    );
    await flush();
    const { wrapper } = mountBoardRenderer(GridBoardRenderer, gridBoard(), board);
    await nextTick();
    const cells = wrapper.findAll('[role="gridcell"]');

    board.requestBoardFocus();
    await nextTick();
    await nextTick();
    expect(document.activeElement).toBe(cells[1].element);

    await wrapper.find('[role="grid"]').trigger('keydown', { key: 'ArrowRight' });
    await nextTick();
    expect(document.activeElement).toBe(cells[2].element);
    await wrapper.find('[role="grid"]').trigger('keydown', { key: 'Enter' });
    await flush();
    expect(controller.currentArgs.value.piece).toBe('cell2');
    wrapper.unmount();
  });

});
