// Kept like a browser, not read off the host, so a harness can still send a stale submission; clear() does not reset it.

import { boundaryKeyOfView } from '../../session/testing/boundary-stamp.js';
import { applyViewPatch, type ViewPatch } from '../../session/view-patch.js';

interface DevHostClientMemory {
  remember(clientId: string, msg: { type: string; view?: unknown; patch?: ViewPatch }): void;
  key(clientId: string): string;
  view(clientId: string): unknown;
  reset(): void;
}

export function createDevHostClientMemory(): DevHostClientMemory {
  const lastRendered = new Map<string, unknown>();
  return {
    remember(clientId, msg) {
      if (msg.type !== 'game_state') return;
      lastRendered.set(clientId, msg.patch === undefined ? msg.view : applyViewPatch(lastRendered.get(clientId), msg.patch));
    },
    key(clientId) {
      return boundaryKeyOfView(lastRendered.get(clientId));
    },
    view(clientId) {
      return lastRendered.get(clientId);
    },
    reset() {
      lastRendered.clear();
    },
  };
}
