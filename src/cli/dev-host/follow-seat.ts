// The seat a dev tab following whose turn it is plays, from the seat it is on (null before it has one): never a bot's, and the one it is on while the game awaits that seat or nobody else.
export function followedSeat(table: { readonly seats: number; readonly bots: readonly number[]; readonly awaiting: readonly number[] }, on: number | null): number {
  const playable = (seat: number) => seat >= 1 && seat <= table.seats && !table.bots.includes(seat);
  if (on !== null && playable(on) && table.awaiting.includes(on)) return on;
  const turn = table.awaiting.find(playable);
  if (turn !== undefined) return turn;
  if (on !== null && playable(on)) return on;
  return Array.from({ length: table.seats }, (_, i) => i + 1).find(playable)!;
}
