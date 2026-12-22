import type { Viewer } from '../../stepped/ui/index.js';
import type { DevTableShown, SeatFrame } from './stepped-dev-table.js';

// What a dev page on a seat shows: the seat it plays while the table holds that seat, and otherwise a watcher's view with no move to make, such as a world's seat before it arrives.
export function seatPage(shown: DevTableShown, seat: number): { readonly viewer: Viewer; readonly frame: SeatFrame | undefined } {
  const frame = shown.frames[seat];
  if (shown.players.some((player) => player.seat === seat)) return { viewer: seat, frame };
  if (frame === undefined) return { viewer: 'spectator', frame };
  const { data, derived } = frame.view;
  return { viewer: 'spectator', frame: { ...frame, view: { data, derived } } };
}
