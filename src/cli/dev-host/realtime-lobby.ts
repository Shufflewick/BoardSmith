import type { WebSocket } from 'ws';
import type { createRealtimeRelay } from './realtime-relay.js';
import { LOBBY_DUPLICATE_TAB, sameLobbyBrowser } from './dev-client-id.js';
import { parseSocketMessage } from './socket-message.js';
import { checkInLobby, lobbyCheckIn, type CheckInLobby, type LobbySeatRange } from './lobby.js';

type RealtimeRelay = ReturnType<typeof createRealtimeRelay>;
type Reservation = { client: string; socket?: WebSocket | null };

function send(socket: WebSocket, message: CheckInLobby | { type: 'lobby_started' }): void {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
}

export function createRealtimeLobby(range: LobbySeatRange, startMatch: (seats: number) => RealtimeRelay) {
  const clients = new Map<string, WebSocket>();
  let match: { relay: RealtimeRelay; seats: readonly Reservation[] } | null = null;

  const broadcast = () => {
    const checkIn = lobbyCheckIn(range, clients.keys());
    for (const [id, socket] of clients) send(socket, checkInLobby(range, checkIn, id, false));
  };

  const checkIn = (socket: WebSocket, id: string) => {
    if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)?$/i.test(id) || id.length > 128) return socket.close(1008, 'Reload the lobby to check in.');
    const prior = clients.get(id) ?? match?.seats.find((seat) => seat.client === id)?.socket;
    if (prior?.readyState === socket.OPEN) return socket.close(LOBBY_DUPLICATE_TAB, 'Check in as a new tab.');
    if (match !== null) {
      send(socket, { type: 'lobby_started' });
      return socket.close();
    }
    clients.set(id, socket);
    broadcast();

    socket.on('message', (raw) => {
      if (match !== null || clients.get(id) !== socket || parseSocketMessage(raw)?.type !== 'start') return;
      const checkedIn = lobbyCheckIn(range, clients.keys());
      if (checkedIn.host !== id || checkedIn.missing > 0) return;
      const seats = checkedIn.players.map((client) => ({ client }));
      match = { relay: startMatch(checkedIn.seatCount), seats };
      for (const client of clients.values()) {
        send(client, { type: 'lobby_started' });
        client.close();
      }
      clients.clear();
    });
    socket.on('close', () => {
      if (clients.get(id) !== socket) return;
      clients.delete(id);
      broadcast();
    });
  };

  const claimSeat = (id: string | null, socket: WebSocket): number | null => {
    if (match === null || id === null) return null;
    const { seats } = match;
    const reservation = seats.find((seat) => seat.client === id)
      ?? seats.find((seat) => seat.socket === null && sameLobbyBrowser(seat.client, id));
    if (reservation === undefined) return null;
    reservation.client = id;
    reservation.socket = socket;
    socket.on('close', () => {
      if (reservation.socket === socket) reservation.socket = null;
    });
    return seats.indexOf(reservation) + 1;
  };

  return {
    get relay() { return match?.relay ?? null; },
    checkIn,
    claimSeat,
  };
}
