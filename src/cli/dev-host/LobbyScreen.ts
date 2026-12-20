import { defineComponent, h } from 'vue';
import type { CheckInLobby } from './lobby.js';
import './lobby.css';

interface LobbyScreenProps {
  game: string;
  view: CheckInLobby;
  start(): void;
  error: string | null;
}

function checkInStatus({ host, missing, starting }: CheckInLobby): string {
  if (starting) return 'Starting the game…';
  if (missing > 0) return `Waiting for ${missing} more ${missing === 1 ? 'player' : 'players'}.`;
  return host ? '' : 'Waiting for the host to start.';
}

function rosterRow(name: string, role: string | null) {
  return h('li', { key: name }, [
    h('span', name),
    role === null ? null : h('span', { class: 'lobby-check-in__role' }, role),
  ]);
}

function checkIn({ game, view, start, error }: LobbyScreenProps) {
  const players = view.players.map((player) => rosterRow(player.name, player.mine ? 'You' : null));
  const bots = view.bots.map((seat) => rosterRow(`Seat ${seat}`, 'Bot'));
  const startButton = view.host
    ? h('button', { type: 'button', disabled: view.missing > 0 || view.starting, onClick: start }, 'Start')
    : null;
  return h('main', { class: 'lobby-check-in', 'aria-labelledby': 'lobby-check-in-game' }, [
    h('h1', { id: 'lobby-check-in-game' }, game),
    h('ul', { 'aria-label': 'Players' }, [...players, ...bots]),
    h('div', { class: 'lobby-check-in__footer' }, [h('p', { role: 'status' }, checkInStatus(view)), startButton]),
    error ? h('p', { role: 'alert' }, error) : null,
  ]);
}

export default defineComponent((props: LobbyScreenProps) => () => checkIn(props), { props: ['game', 'view', 'start', 'error'] });
