// Seats named in `sequence` first, in its order, then every other seat in seat order; each seat once.
export function orderSeats(allSeats: number[], sequence: number[]): number[] {
  const present = new Set(allSeats);
  const ordered: number[] = [];
  const placed = new Set<number>();
  for (const seat of sequence) {
    if (!present.has(seat) || placed.has(seat)) continue;
    ordered.push(seat);
    placed.add(seat);
  }
  for (const seat of [...allSeats].sort((a, b) => a - b)) {
    if (!placed.has(seat)) ordered.push(seat);
  }
  return ordered;
}
