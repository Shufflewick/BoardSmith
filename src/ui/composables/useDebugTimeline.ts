import { ref, computed, type Ref, type ComputedRef } from 'vue';
import { newestWins, type DebugBridge, type ElementDiff, type HistoryEntry } from './useDebugBridge.js';
import type { PlayerGameState } from '../../session/types.js';

export interface DebugTimelineOptions {
  bridge: DebugBridge;
  onTimeTravel: (state: PlayerGameState | null, actionIndex: number | null, diff: ElementDiff | null) => void;
}

export interface DebugTimeline {
  actionHistory: Ref<HistoryEntry[]>;
  actionHistoryBase: Ref<number>;
  historyLoading: Ref<boolean>;
  historyError: Ref<string | null>;
  fetchHistory: () => Promise<void>;
  refreshHistoryIfStale: (maxAgeMs: number) => Promise<void>;

  selectedActionIndex: Ref<number | null>;
  historicalState: Ref<PlayerGameState | null>;
  historicalStateLoading: Ref<boolean>;
  historicalStateError: Ref<string | null>;
  stateDiff: Ref<ElementDiff | null>;
  isViewingHistory: ComputedRef<boolean>;
  selectAction: (index: number) => Promise<void>;
  fetchStateAtAction: (actionIndex: number) => Promise<void>;
  clearHistoricalState: () => void;

  // Never window.confirm: it blocks the live page, Chrome silently returns false in cross-origin iframes, and can be muted for good.
  pendingRewindIndex: Ref<number | null>;
  pendingRewindDiscardCount: ComputedRef<number>;
  rewindLoading: Ref<boolean>;
  rewindError: Ref<string | null>;
  requestRewind: (actionIndex: number) => void;
  cancelRewind: () => void;
  confirmRewind: () => Promise<void>;
}

export function useDebugTimeline(options: DebugTimelineOptions): DebugTimeline {
  const { bridge, onTimeTravel } = options;

  const actionHistory = ref<HistoryEntry[]>([]);
  const actionHistoryBase = ref(0);
  const actionCount = computed(() => actionHistoryBase.value + actionHistory.value.length);
  const historyLoading = ref(false);
  const historyError = ref<string | null>(null);
  const historyLastFetched = ref(0);

  const selectedActionIndex = ref<number | null>(null);
  const historicalState = ref<PlayerGameState | null>(null);
  const historicalStateLoading = ref(false);
  const historicalStateError = ref<string | null>(null);
  const stateDiff = ref<ElementDiff | null>(null);
  // Bumped by every load and return to live, so a late answer is dropped instead of putting the shell back into history (#589).
  let stateAtGeneration = 0;

  const rewindLoading = ref(false);
  const rewindError = ref<string | null>(null);
  const pendingRewindIndex = ref<number | null>(null);

  const historyTicket = newestWins();

  async function fetchHistory(): Promise<void> {
    const isNewest = historyTicket();
    historyLoading.value = true;
    historyError.value = null;
    try {
      const history = await bridge.history();
      if (!isNewest()) return;
      actionHistory.value = history.actionHistory;
      actionHistoryBase.value = history.actionHistoryBase;
      historyLastFetched.value = Date.now();
    } catch (e) {
      if (isNewest()) historyError.value = e instanceof Error ? e.message : 'Unknown error';
    } finally {
      if (isNewest()) historyLoading.value = false;
    }
  }

  async function refreshHistoryIfStale(maxAgeMs: number): Promise<void> {
    if (Date.now() - historyLastFetched.value <= maxAgeMs) return;
    await fetchHistory();
  }

  function clearHistoricalState(): void {
    stateAtGeneration++;
    historicalStateLoading.value = false;
    selectedActionIndex.value = null;
    historicalState.value = null;
    historicalStateError.value = null;
    stateDiff.value = null;
    onTimeTravel(null, null, null);
  }

  async function fetchStateAtAction(actionIndex: number): Promise<void> {
    const generation = ++stateAtGeneration;
    historicalStateLoading.value = true;
    historicalStateError.value = null;

    try {
      const [state, diff] = await Promise.all([
        bridge.stateAt(actionIndex),
        actionIndex > 0
          ? bridge.stateDiff(actionIndex - 1, actionIndex)
          : Promise.resolve(null),
      ]);
      if (generation !== stateAtGeneration) return;

      historicalState.value = state;
      stateDiff.value = diff;
      onTimeTravel(state, actionIndex, diff);
    } catch (e) {
      if (generation !== stateAtGeneration) return;
      historicalStateError.value = e instanceof Error ? e.message : 'Unknown error';
      historicalState.value = null;
      stateDiff.value = null;
      onTimeTravel(null, null, null);
    } finally {
      if (generation === stateAtGeneration) historicalStateLoading.value = false;
    }
  }

  async function selectAction(index: number): Promise<void> {
    if (index === actionCount.value || selectedActionIndex.value === index) {
      clearHistoricalState();
      return;
    }
    selectedActionIndex.value = index;
    await fetchStateAtAction(index);
  }

  function requestRewind(actionIndex: number): void {
    rewindError.value = null;
    pendingRewindIndex.value = actionIndex;
  }

  function cancelRewind(): void {
    pendingRewindIndex.value = null;
  }

  const pendingRewindDiscardCount = computed(() =>
    pendingRewindIndex.value === null ? 0 : actionCount.value - pendingRewindIndex.value
  );

  async function confirmRewind(): Promise<void> {
    const actionIndex = pendingRewindIndex.value;
    if (actionIndex === null) return;
    pendingRewindIndex.value = null;

    rewindLoading.value = true;
    rewindError.value = null;
    try {
      await bridge.rewind(actionIndex);
      clearHistoricalState();
      await fetchHistory();
    } catch (err) {
      rewindError.value = err instanceof Error ? err.message : 'Rewind failed';
    } finally {
      rewindLoading.value = false;
    }
  }

  return {
    actionHistory,
    actionHistoryBase,
    historyLoading,
    historyError,
    fetchHistory,
    refreshHistoryIfStale,

    selectedActionIndex,
    historicalState,
    historicalStateLoading,
    historicalStateError,
    stateDiff,
    isViewingHistory: computed(() => selectedActionIndex.value !== null),
    selectAction,
    fetchStateAtAction,
    clearHistoricalState,

    pendingRewindIndex,
    pendingRewindDiscardCount,
    rewindLoading,
    rewindError,
    requestRewind,
    cancelRewind,
    confirmRewind,
  };
}
