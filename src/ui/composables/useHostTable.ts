import { ref, watch, type Ref } from 'vue';
import { newestWins, type DebugBridge } from './useDebugBridge.js';

// The host's unfiltered table, since a seat sees face-down elements as stand-ins whose ids no edit can name (#898).
export function useHostTable(
  bridge: DebugBridge,
  source: () => readonly [view: unknown, historyIndex: number | null],
): { table: Ref<unknown>; loadError: Ref<string | null>; fetchTable: () => Promise<void> } {
  const table = ref<unknown>(undefined);
  const loadError = ref<string | null>(null);
  const ticket = newestWins();

  async function fetchTable(): Promise<void> {
    const isNewest = ticket();
    try {
      const fetched = await bridge.deckView(source()[1]);
      if (!isNewest()) return;
      table.value = fetched;
      loadError.value = null;
    } catch (err) {
      if (isNewest()) loadError.value = err instanceof Error ? err.message : String(err);
    }
  }

  watch(source, ([view]) => {
    if (view !== undefined) void fetchTable();
  }, { immediate: true });

  return { table, loadError, fetchTable };
}
