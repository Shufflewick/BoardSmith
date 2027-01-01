import { HOST_ACTIONS, type FromHost, type FromPage } from '../ui/host/format.js';

type Examples<M extends { readonly type: string }> = { readonly [T in M['type']]: readonly [Extract<M, { type: T }>, ...Extract<M, { type: T }>[]] };

const RUN = { seed: 'pint-7', moves: [{ seat: 1, move: 'roll', picks: { dice: 2 } }, { seat: 2, undo: true }, { seat: 2, move: 'pass', picks: {}, timedOut: true }] } as const;

// Every message, with each field it may have in one of its examples: the contract check changes them one value at a time.
const FROM_PAGE: Examples<FromPage> = {
  ready: [{ type: 'ready' }],
  host_action: [{ type: 'host_action', action: 'home' }, ...HOST_ACTIONS.slice(1).map((action) => ({ type: 'host_action', action }) as const)],
  request: [
    { type: 'request', requestId: 'r1', op: 'nextPick', payload: { move: 'roll', picks: {} } },
    { type: 'request', requestId: 'r2', op: 'play', payload: { move: 'roll', picks: { dice: 2 }, step: 3 } },
    { type: 'request', requestId: 'r3', viewer: 2, op: 'undo', payload: { step: 4 } },
  ],
  playback: [{ type: 'playback', holding: true, playing: true, eventsId: 2 }, { type: 'playback', holding: false, playing: false }],
  game_over_shown: [{ type: 'game_over_shown' }],
  lessons_passed: [{ type: 'lessons_passed' }],
  relay_request: [{ type: 'relay_request', requestId: 'r4' }],
  game_over: [{ type: 'game_over', ending: { winners: [1, 2] } }, { type: 'game_over', ending: { draw: true, scores: { 1: 3, 2: 3 } } }],
  solo_progress: [{ type: 'solo_progress', ...RUN }],
  solo_over: [{ type: 'solo_over', ...RUN, ending: { winners: [1], scores: { 1: 42 } } }],
  solo_failed: [{ type: 'solo_failed', reason: 'This run was made in an older version of the game.' }],
};

const FROM_HOST: Examples<FromHost> = {
  init: [{ type: 'init' }, { type: 'init', theme: { '--bsg-seat-1': '#123456' }, scheme: 'dark', actionPanel: 'open', firstTurnTip: false }],
  safe_area: [{ type: 'safe_area', top: 47, right: 0, bottom: 34.5, left: 0 }],
  host_chrome: [
    { type: 'host_chrome', items: [] },
    { type: 'host_chrome', items: ['home', 'help'], unread: { chat: 2, messages: 0 }, connection: 'slow', helpUrl: 'https://example.com/help', notice: 'Bots are moving', theme: { '--bsg-accent': '#00d9ff' } },
  ],
  roster: [{ type: 'roster', viewer: 1, players: [{ seat: 1, name: 'Ivy' }, { seat: 2, name: 'Rook' }] }, { type: 'roster', viewer: 'spectator', players: [] }],
  game_state: [
    {
      type: 'game_state',
      view: { data: { total: 1 }, derived: null, offers: { step: 3, moves: [{ move: 'roll', label: 'Roll', order: 0, available: true }], first: { roll: null } }, canUndo: true },
      log: ['Ivy rolled.'],
      events: [{ type: 'rolled' }],
      eventsId: 0,
      ending: null,
      awaiting: [1],
      timeLimit: { deadlineAt: 30, serverNow: 10, receivedAt: 11 },
    },
    { type: 'game_state', view: { data: {}, derived: {} }, log: [], ending: { winners: [], scores: { 1: 0, 2: -1.5 } }, timeLimit: null },
    { type: 'game_state', view: { data: {}, derived: {} }, log: [], ending: { draw: true } },
  ],
  answer: [
    { type: 'answer', requestId: 'r1', result: { ok: true, next: null } },
    { type: 'answer', requestId: 'r2', result: { ok: true } },
    { type: 'answer', requestId: 'r3', result: { ok: false, reason: 'It is not your turn.' } },
  ],
  unreachable: [{ type: 'unreachable', requestId: 'r1' }],
  relay_address: [{ type: 'relay_address', requestId: 'r4', url: 'wss://relay.example/t?code=a', names: ['Ada', null] }, { type: 'relay_address', requestId: 'r5', url: 'ws://localhost:8787/t' }],
  solo_start: [{ type: 'solo_start' }, { type: 'solo_start', seed: 'pint-7' }, { type: 'solo_start', ...RUN }],
};

export const PAGE_EXAMPLES: readonly FromPage[] = Object.values(FROM_PAGE).flat();
export const HOST_EXAMPLES: readonly FromHost[] = Object.values(FROM_HOST).flat();
