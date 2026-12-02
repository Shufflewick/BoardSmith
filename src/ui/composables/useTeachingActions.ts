import type { Ref } from 'vue';
import type { useToast } from './useToast.js';
import { hostRefusal } from './usePlatformTransport.js';

type TeachingAction =
  | 'hint'
  | 'demo-toggle'
  | 'heatmap-toggle'
  | 'start-tutorial'
  | 'exit-tutorial';

export interface TeachingActionsOptions {
  platformRequest: (op: string, payload: Record<string, unknown>) => Promise<Record<string, unknown>>;
  playerSeat: Ref<number>;
  isDemoRunning: Ref<boolean>;
  isHeatmapVisible: () => boolean;
  heatmapPending: Ref<boolean | null>;
  heatmapToggling: Ref<boolean>;
  toast: Pick<ReturnType<typeof useToast>, 'show' | 'remove'> & { error: (message: string) => void };
}

interface TeachingActionsReturn {
  handleTeachingAction: (action: TeachingAction) => Promise<void>;
}

export function useTeachingActions(options: TeachingActionsOptions): TeachingActionsReturn {
  const {
    platformRequest,
    playerSeat,
    isDemoRunning,
    isHeatmapVisible,
    heatmapPending,
    heatmapToggling,
    toast,
  } = options;

  async function request(op: string, payload: Record<string, unknown>, failure: string, feature: string): Promise<void> {
    const refusal = hostRefusal(await platformRequest(op, payload), failure, `This table does not support ${feature}.`);
    if (refusal) toast.error(refusal);
  }

  async function hint(): Promise<void> {
    const thinkingId = toast.show('Thinking about the best move…', { type: 'info', duration: 0 });
    try {
      await request('hint', { seat: playerSeat.value }, 'Hint unavailable — the bot could not suggest a move.', 'hints');
    } finally {
      toast.remove(thinkingId);
    }
  }

  async function demoToggle(): Promise<void> {
    if (isDemoRunning.value) {
      await request('demo-stop', {}, 'Failed to stop demo.', 'the bot demo');
    } else {
      await request('demo-start', {}, 'Failed to start demo.', 'the bot demo');
    }
  }

  async function heatmapToggle(): Promise<void> {
    if (heatmapToggling.value) return;
    const nextVisible = !isHeatmapVisible();
    heatmapPending.value = nextVisible;
    heatmapToggling.value = true;
    try {
      await request(
        'heatmap-toggle',
        { seat: playerSeat.value, visible: nextVisible },
        'Failed to toggle move quality display.',
        'the move quality display',
      );
    } finally {
      // The broadcast with the new heatmap state lands before the op response (WS order), so clearing here causes no flicker.
      heatmapToggling.value = false;
      heatmapPending.value = null;
    }
  }

  async function handleTeachingAction(action: TeachingAction): Promise<void> {
    switch (action) {
      case 'hint':
        return hint();
      case 'demo-toggle':
        return demoToggle();
      case 'heatmap-toggle':
        return heatmapToggle();
      case 'start-tutorial':
        return request('start-tutorial', { seat: playerSeat.value }, 'Failed to start tutorial.', 'tutorials');
      case 'exit-tutorial':
        return request('exit-tutorial', { seat: playerSeat.value }, 'Failed to exit tutorial.', 'tutorials');
    }
  }

  return { handleTeachingAction };
}
