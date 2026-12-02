import { seatDisplayName } from '../engine/element/seat-defaults.js';

/** A seat as the UI shows it: its number, its name, and its player's colour. */
export interface SeatIdentity {
  seat: number;
  name: string;
  color?: string;
}

/** How every UI surface shows a seat: the library's one seat name, and its player's colour. */
export function seatDisplay(
  players: ReadonlyArray<{ seat: number; name?: unknown; color?: unknown }>,
  seat: number,
): SeatIdentity {
  const player = players.find((p) => p.seat === seat);
  return {
    seat,
    name: seatDisplayName(seat, typeof player?.name === 'string' ? player.name : undefined),
    color: typeof player?.color === 'string' ? player.color : undefined,
  };
}
