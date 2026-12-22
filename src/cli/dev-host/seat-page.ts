import type { Viewer } from '../../stepped/ui/index.js';
import type { DevTableShown, SeatFrame } from './stepped-dev-table.js';

// What a dev page on a seat shows: the seat it plays while the table holds that seat, and otherwise what a watcher sees, such as on a world's seat before it arrives.
export function seatPage(shown: DevTableShown, seat: number): { readonly viewer: Viewer; readonly frame: SeatFrame | undefined } {
  if (shown.players.some((player) => player.seat === seat)) return { viewer: seat, frame: shown.frames[seat] };
  return { viewer: 'spectator', frame: shown.watcher };
}
