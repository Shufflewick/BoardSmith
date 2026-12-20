// 16 to match the platform's seat ceiling; some pairs are hard to tell apart under colour blindness, so a token also carries shape and name.
export const DEFAULT_COLOR_PALETTE: readonly string[] = [
  '#e74c3c',
  '#3498db',
  '#27ae60',
  '#f39c12',
  '#9b59b6',
  '#1abc9c',
  '#e67e22',
  '#2c3e50',
  '#e84393',
  '#8bc34a',
  '#4834d4',
  '#a0522d',
  '#7f8c8d',
  '#0e6655',
  '#f1948a',
  '#85c1e9',
] as const;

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
