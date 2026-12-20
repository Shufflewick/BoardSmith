// The postMessage wire between a table page and the host that frames it. The platform protocol fingerprint reads these types (#1946).

import type { RunOutcome } from '../engine/index.js';
import type { GameStateSnapshot } from '../engine/utils/snapshot.js';
import type { SeatView } from '../session/utils.js';
import type { ViewPatch } from '../session/view-patch.js';
import type { HostAction, HostChrome } from './hostChrome.js';

export const TABLE_HOST_SOURCE = 'shufflewick';

export const TABLE_PAGE_SOURCE = 'shufflewick-game';

// How a host wants the page to look: --bsg-* token overrides and a pinned colour scheme.
export type TableLook = { theme?: Record<string, string>; scheme?: 'light' | 'dark' | 'auto' };

type GameStateView = { view: SeatView; patch?: undefined } | { patch: ViewPatch; view?: undefined };

// Any frame can post, so the page still checks each value; these say what a host sends.
export type TableHostMessage =
  | ({
      source: typeof TABLE_HOST_SOURCE;
      type: 'init';
      seat: number;
      teachingDisabled?: boolean;
      actionPanel?: 'open' | 'closed';
      gameId?: string;
      firstTurnTip?: string;
      helpUrl?: string;
      helpAction?: boolean;
    } & TableLook)
  | { source: typeof TABLE_HOST_SOURCE; type: 'safe_area'; top: number; right: number; bottom: number; left: number }
  | { source: typeof TABLE_HOST_SOURCE; type: 'server_response'; requestId: string; result: Record<string, unknown> }
  | ({
      source: typeof TABLE_HOST_SOURCE;
      type: 'game_state';
      winners?: number[];
      isDraw?: boolean;
      outcome?: RunOutcome;
      deadlineAt?: number | null;
      watchEndsAt?: number | null;
      serverNow?: number;
      // Stamped by the parent page on its own clock when the frame came off the socket; the rest are host-clock epoch ms.
      receivedAt?: number;
    } & GameStateView)
  | { source: typeof TABLE_HOST_SOURCE; type: 'heartbeat' }
  // What the host offers in the bar the frame draws; a frame that never hears one offers no host items.
  | ({ source: typeof TABLE_HOST_SOURCE; type: 'host_chrome' } & HostChrome);

// A page sets hostBar when it draws the host's bar itself, so the host can drop its own.
export type TablePageMessage =
  | { source: typeof TABLE_PAGE_SOURCE; type: 'game_ready'; revealsGameOver: true; hostBar?: true }
  | { source: typeof TABLE_PAGE_SOURCE; type: 'host_action'; action: HostAction }
  | { source: typeof TABLE_PAGE_SOURCE; type: 'request-state' }
  | { source: typeof TABLE_PAGE_SOURCE; type: 'game_over_shown' }
  | { source: typeof TABLE_PAGE_SOURCE; type: 'help_requested' }
  | {
      source: typeof TABLE_PAGE_SOURCE;
      type: 'server_request';
      requestId: string;
      op: string;
      payload: Record<string, unknown>;
    };

// A lesson of a game's tutorial course, as tutorial.html lists it to its host.
export type TutorialLessonEntry = { id: string; title: string; chapter?: string };

// How one attempt at a lesson ended. Only 'completed' earns the lesson.
export type TutorialEnding = 'completed' | 'defeated' | 'exited';

// What a host may send tutorial.html besides safe_area and host_chrome: a lesson to start or resume, the lessons its learner completed before, and how the page and its games look.
export type TutorialHostMessage =
  | { source: typeof TABLE_HOST_SOURCE; type: 'tutorial_select'; lesson: string }
  // `snapshot` is one the page sent in tutorial_snapshot; `lesson` is left out for a single tutorial.
  | { source: typeof TABLE_HOST_SOURCE; type: 'tutorial_resume'; lesson?: string; snapshot: GameStateSnapshot }
  | { source: typeof TABLE_HOST_SOURCE; type: 'tutorial_progress'; completed: string[] }
  | ({ source: typeof TABLE_HOST_SOURCE; type: 'tutorial_theme' } & TableLook);

// What tutorial.html tells its host besides game_ready and host_action. Its game_over_shown means the whole course is done, never one lesson's game.
export type TutorialPageMessage =
  | { source: typeof TABLE_PAGE_SOURCE; type: 'tutorial_course'; lessons: TutorialLessonEntry[]; hostBar?: true }
  | { source: typeof TABLE_PAGE_SOURCE; type: 'tutorial_started'; attempt: number; lesson?: string }
  | { source: typeof TABLE_PAGE_SOURCE; type: 'tutorial_ended'; attempt: number; lesson?: string; outcome: TutorialEnding }
  | { source: typeof TABLE_PAGE_SOURCE; type: 'tutorial_snapshot'; attempt: number; lesson?: string; actionCount: number; snapshot: GameStateSnapshot }
  | { source: typeof TABLE_PAGE_SOURCE; type: 'tutorial_play_requested' };

// What a host may send solo.html besides safe_area and host_chrome: start or resume a browser-only solo run, and how the page and its game look.
export type SoloHostMessage =
  | ({
      source: typeof TABLE_HOST_SOURCE;
      type: 'solo_start';
      seed?: string;
      snapshot?: GameStateSnapshot;
      gameId?: string;
      firstTurnTip?: string;
      helpUrl?: string;
      helpAction?: boolean;
    } & TableLook)
  | ({ source: typeof TABLE_HOST_SOURCE; type: 'solo_theme' } & TableLook);

// What solo.html tells its host besides game_ready, game_over_shown, help_requested and host_action.
export type SoloPageMessage =
  | { source: typeof TABLE_PAGE_SOURCE; type: 'solo_ready' }
  | { source: typeof TABLE_PAGE_SOURCE; type: 'solo_started'; seed: string; restored: boolean }
  | { source: typeof TABLE_PAGE_SOURCE; type: 'solo_snapshot'; seed: string; actionCount: number; snapshot: GameStateSnapshot }
  | {
      source: typeof TABLE_PAGE_SOURCE;
      type: 'solo_ended';
      seed: string;
      winners: number[];
      isDraw: boolean;
      places: number[][];
      outcome?: RunOutcome;
    }
  | { source: typeof TABLE_PAGE_SOURCE; type: 'solo_failed'; message: string };

// Only `boardsmith dev` and the shell it frames exchange these, so they stay out of the platform protocol.
export type DevHostMessage =
  | { source: typeof TABLE_HOST_SOURCE; type: 'dev-ui-select'; name: string }
  | { source: typeof TABLE_HOST_SOURCE; type: 'dev-ui-list-request' }
  | { source: typeof TABLE_HOST_SOURCE; type: 'dev-debug-available'; available: boolean }
  | { source: typeof TABLE_HOST_SOURCE; type: 'dev-debug-toggle' };

export type DevPageMessage =
  | { source: typeof TABLE_PAGE_SOURCE; type: 'dev-ui-list'; uis: string[] }
  | { source: typeof TABLE_PAGE_SOURCE; type: 'dev-debug-state'; open: boolean };

// A message as it arrives, before its reader checks each value.
export type Unchecked<T> = { readonly [K in keyof T]?: unknown };

export type TableHostMessageOf<T extends TableHostMessage['type']> = Extract<TableHostMessage, { type: T }>;
