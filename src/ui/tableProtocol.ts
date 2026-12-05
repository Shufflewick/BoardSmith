// The postMessage wire between a table page and the host that frames it. The platform protocol fingerprint reads these types (#1946).

import type { SeatView } from '../session/utils.js';
import type { ViewPatch } from '../session/view-patch.js';

export const TABLE_HOST_SOURCE = 'shufflewick';

export const TABLE_PAGE_SOURCE = 'shufflewick-game';

type GameStateView = { view: SeatView; patch?: undefined } | { patch: ViewPatch; view?: undefined };

// Any frame can post, so the page still checks each value; these say what a host sends.
export type TableHostMessage =
  | {
      source: typeof TABLE_HOST_SOURCE;
      type: 'init';
      seat: number;
      teachingDisabled?: boolean;
      actionPanel?: 'open' | 'closed';
      theme?: Record<string, string>;
      scheme?: 'light' | 'dark' | 'auto';
    }
  | { source: typeof TABLE_HOST_SOURCE; type: 'safe_area'; top: number; right: number; bottom: number; left: number }
  | { source: typeof TABLE_HOST_SOURCE; type: 'server_response'; requestId: string; result: Record<string, unknown> }
  | ({
      source: typeof TABLE_HOST_SOURCE;
      type: 'game_state';
      winners?: number[];
      isDraw?: boolean;
      deadlineAt?: number | null;
      watchEndsAt?: number | null;
      serverNow?: number;
      // Stamped by the parent page on its own clock when the frame came off the socket; the rest are host-clock epoch ms.
      receivedAt?: number;
    } & GameStateView)
  | { source: typeof TABLE_HOST_SOURCE; type: 'heartbeat' };

export type TablePageMessage =
  | { source: typeof TABLE_PAGE_SOURCE; type: 'game_ready'; revealsGameOver: true }
  | { source: typeof TABLE_PAGE_SOURCE; type: 'request-state' }
  | { source: typeof TABLE_PAGE_SOURCE; type: 'game_over_shown' }
  | {
      source: typeof TABLE_PAGE_SOURCE;
      type: 'server_request';
      requestId: string;
      op: string;
      payload: Record<string, unknown>;
    };

// Only `boardsmith dev` sends these, so they stay out of the platform protocol.
export type DevBridgeMessage = { source: typeof TABLE_HOST_SOURCE; type: `dev-${string}`; [key: string]: unknown };

export type TableHostMessageOf<T extends TableHostMessage['type']> = Extract<TableHostMessage, { type: T }>;
