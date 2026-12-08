import { defineComponent, h } from 'vue';
import type { StartLobbyView } from './start-lobby.js';
import './start-lobby.css';

interface StartLobbyProps {
  game: string;
  roster: StartLobbyView;
  error?: string | null;
  onStart(): void;
}

function lobbyStatus({ host, missing, starting }: StartLobbyView): string {
  if (starting) return 'Starting the game…';
  if (missing > 0) return `Waiting for ${missing} more ${missing === 1 ? 'player' : 'players'}.`;
  return host ? '' : 'Waiting for the host to start.';
}

function rosterRow(name: string, role: string | null) {
  return h('li', { key: name }, [
    h('span', name),
    role === null ? null : h('span', { class: 'start-lobby__role' }, role),
  ]);
}

export default defineComponent((props: StartLobbyProps) => () => {
  const { roster } = props;
  const players = roster.players.map((player) => rosterRow(player.name, player.mine ? 'You' : null));
  const bots = roster.bots.map((seat) => rosterRow(`Seat ${seat}`, 'Bot'));
  const start = roster.host ? h('button', {
    type: 'button',
    disabled: roster.missing > 0 || roster.starting,
    onClick: props.onStart,
  }, 'Start') : null;

  return h('main', { class: 'bs-start-lobby', 'aria-labelledby': 'start-lobby-game' }, [
    h('h1', { id: 'start-lobby-game' }, props.game),
    h('ul', { 'aria-label': 'Players' }, [...players, ...bots]),
    h('div', { class: 'start-lobby__footer' }, [h('p', { role: 'status' }, lobbyStatus(roster)), start]),
    props.error ? h('p', { role: 'alert' }, props.error) : null,
  ]);
}, { props: ['game', 'roster', 'error', 'onStart'] });
