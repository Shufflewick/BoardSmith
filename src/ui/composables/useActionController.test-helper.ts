import { vi } from 'vitest';
import { nextTick, type Ref } from 'vue';
import type { EnrichedActionMetadata, ControllerActionResult } from './useActionController.js';

export async function startHeld(heldFollowUp: Ref<{ action: string } | undefined>, action: string): Promise<void> {
  heldFollowUp.value = { action };
  for (let i = 0; i < 5; i++) await nextTick();
}

export function createMockSendAction() {
  return vi.fn().mockImplementation(async (actionName: string, args: Record<string, unknown>): Promise<ControllerActionResult> => {
    return { success: true, data: { actionName, args } };
  });
}

export function createTestMetadata(): Record<string, EnrichedActionMetadata> {
  return {
    endTurn: {
      name: 'endTurn',
      prompt: 'End your turn',
      selections: [],
    },
    playCard: {
      name: 'playCard',
      prompt: 'Play a card',
      selections: [
        {
          name: 'card',
          type: 'choice',
          prompt: 'Select a card',
          choices: [
            { value: 1, display: 'Ace of Spades' },
            { value: 2, display: 'King of Hearts' },
            { value: 3, display: 'Queen of Diamonds' },
          ],
        },
      ],
    },
    forcedPlay: {
      name: 'forcedPlay',
      prompt: 'Play the only valid card',
      selections: [
        {
          name: 'card',
          type: 'choice',
          prompt: 'Select a card',
          choices: [
            { value: 42, display: 'Only Option' },
          ],
        },
      ],
    },
    optionalDiscard: {
      name: 'optionalDiscard',
      prompt: 'Discard a card',
      selections: [
        {
          name: 'card',
          type: 'choice',
          prompt: 'Select a card to discard',
          optional: true,
          choices: [
            { value: 1, display: 'Card 1' },
            { value: 2, display: 'Card 2' },
          ],
        },
      ],
    },
    optionalSingleChoice: {
      name: 'optionalSingleChoice',
      prompt: 'Take optional equipment',
      selections: [
        {
          name: 'item',
          type: 'choice',
          prompt: 'Select equipment (or skip)',
          optional: 'Done equipping',
          choices: [
            { value: 'sword', display: 'Sword' },
          ],
        },
      ],
    },
    twoStepOptionalSecond: {
      name: 'twoStepOptionalSecond',
      prompt: 'First auto-fills, second is optional single choice',
      selections: [
        {
          name: 'first',
          type: 'choice',
          prompt: 'Select first (only one option)',
          choices: [
            { value: 'auto', display: 'Auto Value' },
          ],
        },
        {
          name: 'second',
          type: 'choice',
          prompt: 'Optional second (single choice)',
          optional: true,
          choices: [
            { value: 'optional', display: 'Optional Value' },
          ],
        },
      ],
    },
    movePiece: {
      name: 'movePiece',
      prompt: 'Move a piece',
      selections: [
        {
          name: 'piece',
          type: 'element',
          prompt: 'Select a piece',
          validElements: [
            { id: 100, display: 'Pawn A' },
            { id: 101, display: 'Pawn B' },
            { id: 102, display: 'Knight' },
          ],
        },
      ],
    },
    attack: {
      name: 'attack',
      prompt: 'Attack an enemy',
      selections: [
        {
          name: 'attacker',
          type: 'element',
          prompt: 'Select attacker',
          validElements: [
            { id: 1, display: 'Warrior' },
            { id: 2, display: 'Archer' },
          ],
        },
        {
          name: 'target',
          type: 'element',
          prompt: 'Select target',
          validElements: [
            { id: 10, display: 'Goblin' },
            { id: 11, display: 'Orc' },
          ],
        },
      ],
    },
    twoStepSingle: {
      name: 'twoStepSingle',
      prompt: 'Move a piece (tutorial two-step)',
      selections: [
        {
          name: 'from',
          type: 'choice',
          prompt: 'Select piece to move',
          choices: [
            { value: 'c3', display: 'Piece at c3' },
          ],
        },
        {
          name: 'to',
          type: 'choice',
          prompt: 'Select destination',
          choices: [
            { value: 'd4', display: 'Square d4' },
          ],
        },
      ],
    },
    discardMultiple: {
      name: 'discardMultiple',
      prompt: 'Discard cards',
      selections: [
        {
          name: 'cards',
          type: 'choice',
          prompt: 'Select cards to discard',
          multiSelect: { min: 2, max: 3 },
          choices: [
            { value: 1, display: 'Card 1' },
            { value: 2, display: 'Card 2' },
            { value: 3, display: 'Card 3' },
            { value: 4, display: 'Card 4' },
          ],
        },
      ],
    },
  };
}
