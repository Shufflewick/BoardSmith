import { ref, computed, type Ref, type ComputedRef } from 'vue';
import type { DebugBridge, TransferPosition } from './useDebugBridge.js';
import type { CardContainerInfo, DeckInfo } from '../components/debug/debug-view-tree.js';

export interface DeckWorkbenchOptions {
  bridge: DebugBridge;
  cardContainers: ComputedRef<CardContainerInfo[]> | Ref<CardContainerInfo[]>;
  // An edit inside a face-down deck changes no seat's view, so no new state arrives to say it landed (#898).
  afterEdit: () => void;
}

export interface DeckWorkbench {
  deckManipulationLoading: Ref<boolean>;
  deckManipulationError: Ref<string | null>;

  moveCardToTop: (cardId: number) => Promise<void>;
  reorderCard: (cardId: number, targetIndex: number) => Promise<void>;
  transferCard: (cardId: number, targetDeckId: number, position?: TransferPosition) => Promise<void>;
  shuffleDeck: (deckId: number) => Promise<void>;
  moveCardUp: (deck: DeckInfo, cardId: number) => void;
  moveCardDown: (deck: DeckInfo, cardId: number) => void;

  transferDialogOpen: Ref<boolean>;
  transferDialogCardId: Ref<number | null>;
  transferDialogSourceDeckId: Ref<number | null>;
  transferDialogTargetDeckId: Ref<number | null>;
  transferDialogPosition: Ref<TransferPosition>;
  availableTargetContainers: ComputedRef<CardContainerInfo[]>;
  openTransferDialog: (cardId: number, sourceDeckId: number) => void;
  closeTransferDialog: () => void;
  confirmTransfer: () => Promise<void>;
}

export function useDeckWorkbench(options: DeckWorkbenchOptions): DeckWorkbench {
  const { bridge, cardContainers, afterEdit } = options;

  const deckManipulationLoading = ref(false);
  const deckManipulationError = ref<string | null>(null);

  async function runEdit(edit: () => Promise<void>): Promise<void> {
    deckManipulationLoading.value = true;
    deckManipulationError.value = null;
    try {
      await edit();
      afterEdit();
    } catch (err) {
      deckManipulationError.value = err instanceof Error ? err.message : 'Debug request failed';
    } finally {
      deckManipulationLoading.value = false;
    }
  }

  const moveCardToTop = (cardId: number) => runEdit(() => bridge.moveCardToTop(cardId));
  const reorderCard = (cardId: number, targetIndex: number) =>
    runEdit(() => bridge.reorderCard(cardId, targetIndex));
  const transferCard = (cardId: number, targetDeckId: number, position: TransferPosition = 'first') =>
    runEdit(() => bridge.transferCard(cardId, targetDeckId, position));
  const shuffleDeck = (deckId: number) => runEdit(() => bridge.shuffleDeck(deckId));

  function moveCardUp(deck: DeckInfo, cardId: number): void {
    const currentIndex = deck.cards.findIndex(c => c.id === cardId);
    if (currentIndex > 0) void reorderCard(cardId, currentIndex - 1);
  }

  function moveCardDown(deck: DeckInfo, cardId: number): void {
    const currentIndex = deck.cards.findIndex(c => c.id === cardId);
    if (currentIndex > -1 && currentIndex < deck.cards.length - 1) {
      void reorderCard(cardId, currentIndex + 1);
    }
  }

  const transferDialogOpen = ref(false);
  const transferDialogCardId = ref<number | null>(null);
  const transferDialogSourceDeckId = ref<number | null>(null);
  const transferDialogTargetDeckId = ref<number | null>(null);
  const transferDialogPosition = ref<TransferPosition>('first');

  function openTransferDialog(cardId: number, sourceDeckId: number): void {
    transferDialogCardId.value = cardId;
    transferDialogSourceDeckId.value = sourceDeckId;
    transferDialogTargetDeckId.value = null;
    transferDialogPosition.value = 'first';
    transferDialogOpen.value = true;
  }

  function closeTransferDialog(): void {
    transferDialogOpen.value = false;
    transferDialogCardId.value = null;
    transferDialogSourceDeckId.value = null;
  }

  const availableTargetContainers = computed(() => {
    if (transferDialogSourceDeckId.value === null) return [];
    return cardContainers.value.filter(c => c.id !== transferDialogSourceDeckId.value);
  });

  async function confirmTransfer(): Promise<void> {
    if (transferDialogCardId.value === null || transferDialogTargetDeckId.value === null) return;
    await transferCard(
      transferDialogCardId.value,
      transferDialogTargetDeckId.value,
      transferDialogPosition.value,
    );
    closeTransferDialog();
  }

  return {
    deckManipulationLoading,
    deckManipulationError,
    moveCardToTop,
    reorderCard,
    transferCard,
    shuffleDeck,
    moveCardUp,
    moveCardDown,
    transferDialogOpen,
    transferDialogCardId,
    transferDialogSourceDeckId,
    transferDialogTargetDeckId,
    transferDialogPosition,
    availableTargetContainers,
    openTransferDialog,
    closeTransferDialog,
    confirmTransfer,
  };
}
