export interface SeatIdentity {
  seat: number;
  name: string;
  color?: string;
}

// Two guests can share a name, and one can be called "You" as a page calls its reader, or "Sam (seat 2)" as it calls another, so each is told apart by seat wherever a page names them.
export function namesBySeat(players: readonly Pick<SeatIdentity, 'seat' | 'name'>[]): ReadonlyMap<number, string> {
  const named = players.map(({ seat, name }) => ({ seat, name: name.trim() }));
  const sharing = new Map<string, number>();
  for (const { name } of named) sharing.set(name, (sharing.get(name) ?? 0) + 1);
  return new Map(named.map(({ seat, name }) => [seat, sharing.get(name)! > 1 || /^you$|\(seat \d+\)$/i.test(name) ? `${name} (seat ${seat})` : name]));
}
