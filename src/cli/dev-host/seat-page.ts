import type { Viewer } from '../../stepped/ui/index.js';
import type { DevTableShown, SeatFrame } from './stepped-dev-table.js';

// What a dev page on a seat shows: the seat it plays while the table holds that seat, and otherwise what a watcher sees, such as on a world's seat before it arrives.
export function seatPage(shown: DevTableShown, seat: number): { readonly viewer: Viewer; readonly frame: SeatFrame | undefined } {
  if (shown.players.some((player) => player.seat === seat)) return { viewer: seat, frame: shown.frames[seat] };
  return { viewer: 'spectator', frame: shown.watcher };
}

// A dev page answers a table with events at once unless its frame plays back its seat's share: a frame still loading plays nothing back, and the host may have sent the table for the seat the page had before (#2183).
export function answersAtOnce(shown: DevTableShown, seat: number, frameReady: boolean): boolean {
  const own = (seatPage(shown, seat).frame?.events.length ?? 0) > 0;
  const any = [...Object.values(shown.frames), shown.watcher].some((frame) => frame.events.length > 0);
  return any && !(own && frameReady);
}
