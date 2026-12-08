import type { WebSocket } from 'ws';
import type { createRealtimeRelay } from './realtime-relay.js';
import { parseSocketMessage } from './socket-message.js';
import { lobbyCheckIn, startLobbyView, type LobbySeatRange, type RealtimeLobbyMessage } from './start-lobby.js';

type RealtimeRelay = ReturnType<typeof createRealtimeRelay>;

function send(socket: WebSocket, message: RealtimeLobbyMessage): void {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
}

export function createRealtimeLobby(range: LobbySeatRange, startMatch: (seats: number) => RealtimeRelay) {
  const clients = new Map<string, WebSocket>();
  let match: { relay: RealtimeRelay; seats: ReadonlyMap<string, number> } | null = null;

  const broadcast = () => {
    const checkIn = lobbyCheckIn(range, clients.keys());
    for (const [id, socket] of clients) send(socket, startLobbyView(range, checkIn, id, false));
  };

  const checkIn = (socket: WebSocket, id: string) => {
    if (!/^[a-zA-Z0-9-]{1,128}$/.test(id)) return socket.close(1008, 'Reload the lobby to check in.');
    if (match !== null) {
      send(socket, { type: 'lobby_started' });
      return socket.close();
    }
    const prior = clients.get(id);
    clients.set(id, socket);
    prior?.close();
    broadcast();

    socket.on('message', (raw) => {
      if (match !== null || clients.get(id) !== socket || parseSocketMessage(raw)?.type !== 'start') return;
      const checkedIn = lobbyCheckIn(range, clients.keys());
      if (checkedIn.host !== id || checkedIn.missing > 0) return;
      const seats = new Map(checkedIn.players.map((player, i) => [player, i + 1]));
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

  return {
    get relay() { return match?.relay ?? null; },
    checkIn,
    seatOf: (id: string | null) => match?.seats.get(id ?? '') ?? null,
  };
}
