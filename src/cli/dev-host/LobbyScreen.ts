import { defineComponent, h, vModelSelect, vModelText, withDirectives } from 'vue';
import type { DevHostConfig } from './config-types.js';
import GameOptionField from './GameOptionField.js';
import { canTakeSeat, type CheckInLobby, type LobbySeat } from './lobby.js';
import './lobby.css';

export interface SeatForm {
  name: string;
  color: string | undefined;
  options: Record<string, unknown>;
  preset: string;
  // '' is the game's normal start.
  scenario: string;
}

interface CheckInScreen {
  stage: 'check-in';
  view: CheckInLobby;
  start(): void;
}

interface SeatPickerScreen {
  stage: 'seats';
  seats: readonly LobbySeat[];
  config: Pick<DevHostConfig, 'colorPalette' | 'gameOptions' | 'presets'>;
  scenarios: readonly string[];
  form: SeatForm;
  reloading: boolean;
  setForm(form: SeatForm): void;
  take(seat: number): void;
  applyOptions(): void;
}

export type LobbyScreenStage = CheckInScreen | SeatPickerScreen;

interface LobbyScreenProps {
  game: string;
  screen: LobbyScreenStage;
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

function checkIn(game: string, { view, start }: CheckInScreen, error: string | null) {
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

function seatLabel(seat: LobbySeat): string {
  if (!seat.held) return `Seat ${seat.seat}`;
  return seat.name + (seat.connected ? '' : ' (away)');
}

function seatCard(seat: LobbySeat, take: (seat: number) => void) {
  const open = canTakeSeat(seat);
  return h('div', { key: seat.seat, class: ['seat-card', { 'seat-card--open': open }] }, [
    h('span', { class: 'seat-card__num' }, `Seat ${seat.seat}`),
    seat.color ? h('span', { class: 'seat-card__swatch', style: { background: seat.color } }) : null,
    h('span', { class: 'seat-card__name' }, seatLabel(seat)),
    seat.held ? h('span', { class: ['seat-card__dot', seat.connected ? 'is-online' : 'is-offline'] }) : null,
    open
      ? h('button', { type: 'button', class: 'lobby__btn', 'aria-label': `Take seat ${seat.seat}`, onClick: () => take(seat.seat) }, 'Take seat')
      : null,
  ]);
}

function colorPicker(picker: SeatPickerScreen) {
  const { seats, config, form } = picker;
  const taken = new Set(seats.filter((s) => s.color && !s.mine).map((s) => s.color as string));
  const shared = config.colorPalette.length < seats.length;
  const swatches = config.colorPalette.map((c) => {
    const takenByOther = taken.has(c.value) && form.color !== c.value;
    return h('button', {
      key: c.value,
      type: 'button',
      class: ['color-swatch', { 'color-swatch--on': form.color === c.value, 'color-swatch--taken': takenByOther }],
      style: { background: c.value },
      title: c.label,
      'aria-label': c.label,
      'aria-pressed': form.color === c.value,
      disabled: takenByOther && !shared,
      onClick: () => picker.setForm({ ...form, color: c.value }),
    });
  });
  return h('div', { class: 'lobby__colors' }, [
    h('span', { class: 'lobby__label' }, 'Color'),
    ...swatches,
    h('span', { class: 'lobby__hint' }, 'Applies from the next game'),
  ]);
}

function presetPicker(picker: SeatPickerScreen) {
  const { config, form } = picker;
  const choose = (preset: string) => {
    const chosen = config.presets.find((p) => p.name === preset);
    picker.setForm({ ...form, preset, options: chosen ? { ...form.options, ...chosen.options } : form.options });
  };
  const select = withDirectives(
    h('select', { 'data-testid': 'lobby-preset-picker', 'onUpdate:modelValue': choose }, [
      h('option', { value: '' }, 'Custom'),
      ...config.presets.map((p) => h('option', { key: p.name, value: p.name }, p.name)),
    ]),
    [[vModelSelect, form.preset]],
  );
  return h('label', { class: 'lobby__option' }, [h('span', { class: 'lobby__label' }, 'Preset'), select]);
}

function scenarioPicker(picker: SeatPickerScreen) {
  const { scenarios, form } = picker;
  const select = withDirectives(
    h('select', {
      'data-testid': 'lobby-scenario-picker',
      'onUpdate:modelValue': (scenario: string) => picker.setForm({ ...form, scenario }),
    }, [
      h('option', { value: '' }, 'Normal start'),
      ...scenarios.map((name) => h('option', { key: name, value: name }, name)),
    ]),
    [[vModelSelect, form.scenario]],
  );
  return h('label', { class: 'lobby__option' }, [h('span', { class: 'lobby__label' }, 'Scenario'), select]);
}

function gameOptions(picker: SeatPickerScreen) {
  const { config, form } = picker;
  if (config.gameOptions.length === 0 && config.presets.length === 0 && picker.scenarios.length === 0) return [];
  const fields = config.gameOptions.map((opt) => h('label', { key: opt.id, class: 'lobby__option' }, [
    h('span', { class: 'lobby__label' }, opt.label || opt.id),
    opt.designerOnly
      ? h('span', {
        class: 'lobby__badge',
        'data-testid': 'designer-only',
        title: 'No player sees this option: only boardsmith simulate and this table set it',
      }, 'Designer only')
      : null,
    h(GameOptionField, {
      opt,
      testid: `lobby-option-${opt.id}`,
      modelValue: form.options[opt.id],
      'onUpdate:modelValue': (value: unknown) => picker.setForm({ ...form, options: { ...form.options, [opt.id]: value } }),
    }),
  ]));
  return [
    picker.scenarios.length ? scenarioPicker(picker) : null,
    config.presets.length ? presetPicker(picker) : null,
    ...fields,
    h('button', { type: 'button', class: 'lobby__btn', 'data-testid': 'lobby-apply-options', onClick: picker.applyOptions }, 'Apply'),
  ];
}

function seatPicker(game: string, picker: SeatPickerScreen, error: string | null) {
  const { form } = picker;
  const name = withDirectives(
    h('input', { type: 'text', placeholder: 'optional', 'onUpdate:modelValue': (value: string) => picker.setForm({ ...form, name: value }) }),
    [[vModelText, form.name]],
  );
  return h('div', { class: 'lobby' }, [
    h('header', { class: 'lobby__head' }, [h('strong', game), h('span', { class: 'lobby__badge' }, 'join · pick a seat')]),
    h('p', { class: 'lobby__hint' },
      'This game is in progress — pick an open seat to join. Open seats are played by bot until someone takes them.'),
    h('div', { class: 'lobby__seats' }, picker.seats.map((seat) => seatCard(seat, picker.take))),
    h('div', { class: 'lobby__claim' }, [
      h('label', ['Name', name]),
      picker.config.colorPalette.length ? colorPicker(picker) : null,
      ...gameOptions(picker),
    ]),
    picker.reloading ? h('div', { class: 'lobby__reloading', role: 'status', 'data-testid': 'rules-reloading' }, 'Reloading rules…') : null,
    error ? h('div', { class: 'lobby__error' }, error) : null,
  ]);
}

export default defineComponent((props: LobbyScreenProps) => () => props.screen.stage === 'check-in'
  ? checkIn(props.game, props.screen, props.error)
  : seatPicker(props.game, props.screen, props.error), { props: ['game', 'screen', 'error'] });
