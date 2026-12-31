export interface SeatIdentity {
  seat: number;
  name: string;
  color?: string;
}

// What a page calls some other seat, when that is not the seat the name is for.
function readsAsAnother(name: string, seat: number): boolean {
  const said = /^seat (\d+)$|\(seat (\d+)\)$/i.exec(name);
  return said !== null && Number(said[1] ?? said[2]) !== seat;
}

// Two guests can share a name, and one can be called "You" as a page calls its reader, or "Seat 2" as it calls another, so each is told apart by seat wherever a page names them. Names already told apart come out as they went in.
export function namesBySeat(players: readonly Pick<SeatIdentity, 'seat' | 'name'>[]): ReadonlyMap<number, string> {
  // As a browser draws them: runs of spaces as one, and an accent the same however it is encoded.
  const named = players.map(({ seat, name }) => ({ seat, name: name.normalize('NFC').replace(/\s+/g, ' ').trim() }));
  const sharing = new Map<string, number>();
  for (const { name } of named) sharing.set(name, (sharing.get(name) ?? 0) + 1);
  return new Map(named.map(({ seat, name }) => {
    const alike = sharing.get(name)! > 1 || name.toLowerCase() === 'you' || readsAsAnother(name, seat);
    return [seat, alike && !name.toLowerCase().endsWith(`(seat ${seat})`) ? `${name} (seat ${seat})` : name];
  }));
}
