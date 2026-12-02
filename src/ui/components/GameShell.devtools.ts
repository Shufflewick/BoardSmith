// Call these only inside GameShell's isDevBuild block, so production builds drop this whole module.

import type { BoardTarget } from '../composables/useBoardInteraction.js';
import type { SerializedFlowDebugInfo, SeatPendingAction } from '../../session/types.js';

export interface DevtoolsSnapshot {
  seat: number;
  state: unknown | null;
  availableActions: string[];
  actionMetadata: Record<string, unknown> | undefined;
  boardInteraction: {
    activeAction: string | null;
    currentSelectionStep: number;
    validElements: number[];
  };
  flowDebugInfo: SerializedFlowDebugInfo | undefined;
  pendingAction: SeatPendingAction | undefined;
}

export interface DevtoolsParams {
  seat: number;
  state: unknown | null;
  availableActions: string[];
  actionMetadata: Record<string, unknown> | undefined;
  boardInteraction: {
    currentAction: string | null;
    currentPickIndex: number;
    validElements: BoardTarget[];
  };
  flowDebugInfo: SerializedFlowDebugInfo | undefined;
  pendingAction: SeatPendingAction | undefined;
}

export function buildDevtoolsPayload(params: DevtoolsParams): DevtoolsSnapshot {
  return {
    seat: params.seat,
    state: params.state,
    availableActions: params.availableActions,
    actionMetadata: params.actionMetadata,
    boardInteraction: {
      activeAction: params.boardInteraction.currentAction,
      currentSelectionStep: params.boardInteraction.currentPickIndex,
      validElements: params.boardInteraction.validElements
        .filter(v => !v.disabled)
        .map(v => v.id),
    },
    flowDebugInfo: params.flowDebugInfo,
    pendingAction: params.pendingAction,
  };
}

declare global {
  interface Window {
    __boardsmithDevtoolsSnapshot?: () => DevtoolsSnapshot;
  }
}

export function exposeDevtoolsSnapshot(win: Window, read: () => DevtoolsParams): () => void {
  const reader = () => buildDevtoolsPayload(read());
  win.__boardsmithDevtoolsSnapshot = reader;
  // A hot reload sets the new shell's reader before the old shell unmounts.
  return () => { if (win.__boardsmithDevtoolsSnapshot === reader) delete win.__boardsmithDevtoolsSnapshot; };
}

export function readDevtoolsSnapshot(win: Window | null | undefined): DevtoolsSnapshot | null {
  const snapshot = win?.__boardsmithDevtoolsSnapshot?.();
  return snapshot ? structuredClone(snapshot) : null;
}
