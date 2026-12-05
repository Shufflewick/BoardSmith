// The postMessage wire between a table page and the host that frames it. The platform protocol fingerprint reads these types (#1946).

import type { SeatView } from '../session/utils.js';
import type { ViewPatch } from '../session/view-patch.js';

/** The `source` of every message the host posts to a table page. */
export const TABLE_HOST_SOURCE = 'shufflewick';

/** The `source` of every message a table page posts to its host. */
export const TABLE_PAGE_SOURCE = 'shufflewick-game';

/** The seat's view whole, or the patch that turns the view the page holds into it. */
type GameStateView = { view: SeatView; patch?: undefined } | { patch: ViewPatch; view?: undefined };

/**
 * What the host posts to a table page. The page checks each value before using it, since any
 * frame can post; these say what a host sends.
 */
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
      /** Epoch ms on the host clock when the open step times out, or null when it has no deadline. */
      deadlineAt?: number | null;
      watchEndsAt?: number | null;
      /** Epoch ms on the host clock when the frame was sent. */
      serverNow?: number;
      /** Epoch ms on the parent page's clock, stamped when the frame came off the socket. */
      receivedAt?: number;
    } & GameStateView)
  | { source: typeof TABLE_HOST_SOURCE; type: 'heartbeat' };

/** What a table page posts to its host. */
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

/** What `boardsmith dev` alone posts to a table page. Left out of the platform protocol: no platform sends it. */
export type DevBridgeMessage = { source: typeof TABLE_HOST_SOURCE; type: `dev-${string}`; [key: string]: unknown };

/** The host message of type `T`. */
export type TableHostMessageOf<T extends TableHostMessage['type']> = Extract<TableHostMessage, { type: T }>;
