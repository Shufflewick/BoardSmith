// No helper reads the current key: every un-updated call site would silently take it as a bypass.

import { flowBoundaryKey, type BoundaryKeyState } from '../../engine/flow/boundary-key.js';
import { snapshotFlowState, type GameStateSnapshot } from '../../engine/utils/index.js';
import type { GameStatus } from '../stateless-ops.js';

export function boundaryKeyOf(snapshot: GameStateSnapshot | null): string {
  return flowBoundaryKey((snapshot && snapshotFlowState(snapshot)) as BoundaryKeyState | undefined);
}

export function boundaryKeyOfView(view: unknown): string {
  return flowBoundaryKey((view as { flowState?: BoundaryKeyState } | null | undefined)?.flowState);
}

export function boundaryKeyOfHost(host: { readonly status: GameStatus | null }): string {
  if (host.status === null) throw new Error('The host has no game yet: start it before stamping an op with its boundary key.');
  return host.status.turnBoundary.key;
}
