// No helper reads the current key: every un-updated call site would silently take it as a bypass.

import { flowBoundaryKey, type BoundaryKeyState } from '../../engine/flow/boundary-key.js';

export function boundaryKeyOf(rendered: unknown): string {
  return flowBoundaryKey((rendered as { flowState?: BoundaryKeyState } | null | undefined)?.flowState);
}

export function boundaryKeyOfHost(host: { readonly flowState: unknown }): string {
  return flowBoundaryKey(host.flowState as BoundaryKeyState | null);
}
