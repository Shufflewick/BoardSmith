import { describe, expect, it } from 'vitest';
import guide from '../../../docs/ui.md?raw';
import { HOST_EXAMPLES, PAGE_EXAMPLES } from '../../contract/page-examples.js';
import { FIRST_PAGE_FORMAT, PAGE_FORMAT_VERSION, posted, readFromHost, readFromPage } from './format.js';

describe('the messages between a game page and its host (#2229)', () => {
  it.each(PAGE_EXAMPLES)('reads a page\'s $type as it was sent, and drops anything added to it', (message) => {
    expect(readFromPage({ ...posted(message), extra: true })).toEqual(message);
  });

  it.each(HOST_EXAMPLES)('reads a host\'s $type as it was sent, and drops anything added to it', (message) => {
    expect(readFromHost({ ...posted(message), extra: true })).toEqual(message);
  });

  it('drops what a page adds inside a request, so it cannot name another seat for a host that spreads it', () => {
    const asked = { type: 'request', requestId: 'r', op: 'play', payload: { move: 'roll', picks: {}, step: 0, seat: 2 } };
    expect(readFromPage({ boardsmith: 1, ...asked })).toEqual({ ...asked, payload: { move: 'roll', picks: {}, step: 0 } });
  });

  it.each([null, 'ready', 7, [], { type: 'ready' }, { source: 'shufflewick-game', type: 'game_ready' }])('passes over %j, which another sender posted', (data) => {
    expect(readFromPage(data)).toBeNull();
    expect(readFromHost(data)).toBeNull();
  });

  it('passes over a kind of message a newer version added, and reads the ones it knows', () => {
    expect(readFromPage({ boardsmith: PAGE_FORMAT_VERSION + 1, type: 'confetti' })).toBeNull();
    expect(readFromPage({ boardsmith: PAGE_FORMAT_VERSION + 1, type: 'game_over_shown', how: 'loudly' })).toEqual({ type: 'game_over_shown' });
  });

  it('refuses a message of a version it no longer reads, or of none, saying how to put it right', () => {
    expect(() => readFromPage({ boardsmith: FIRST_PAGE_FORMAT - 1, type: 'ready' })).toThrow(/^\[boardsmith\] The game page's ready message was ignored: .*Rebuild and publish the game/);
    expect(() => readFromHost({ boardsmith: '1', type: 'init' })).toThrow('version "1"');
  });

  it.each(['__proto__', 'constructor', 'toString', 'teleport', undefined, 3])('refuses the type %j, naming the messages there are', (type) => {
    expect(() => readFromHost({ boardsmith: 1, type })).toThrow('there is no such message. It may be one of init, safe_area');
  });

  it.each([
    [{ type: 'host_action', action: 'https://evil.example' }, 'action must be "home", '],
    [{ type: 'request', requestId: 'r', op: 'cheat', payload: {} }, 'op must be "nextPick", "play" or "undo".'],
    [{ type: 'request', requestId: 'r', op: 'play', payload: { move: 'roll', picks: {} } }, 'payload.step must be a whole number of 0 or more.'],
    [{ type: 'request', requestId: 'r', op: 'undo' }, 'payload must be given.'],
    [{ type: 'playback', playing: true }, 'holding must be true or false.'],
    [{ type: 'relay_request', requestId: '' }, 'requestId must be text that is not blank.'],
    [{ type: 'game_over', ending: null }, 'ending must be an object.'],
    [{ type: 'game_over', ending: {} }, 'ending.winners must list the winning seats, or be left out with draw: true for a draw.'],
    [{ type: 'game_over', ending: { winners: [1], draw: true } }, 'ending.winners must list'],
    [{ type: 'game_over', ending: { winners: [1, 1] } }, 'ending.winners must name each seat once.'],
    [{ type: 'solo_over', seed: 's', moves: [], ending: { winners: [1], scores: { 1: Infinity } } }, 'ending.scores["1"] must be a finite number.'],
    [{ type: 'solo_progress', seed: 's', moves: [{ seat: 1, move: 'roll' }] }, 'moves[0].picks must be an object.'],
    [{ type: 'solo_progress', seed: 's', moves: [{ seat: 0, undo: true }] }, 'moves[0].seat must be a seat, a whole number of 1 or more.'],
  ])("refuses a page's %j, saying what is wrong", (message, problem) => {
    expect(() => readFromPage({ boardsmith: 1, ...message })).toThrow(problem);
  });

  const state = { type: 'game_state', view: { data: {}, derived: {} }, log: [], ending: null };
  it.each([
    [{ type: 'init', scheme: 'sepia' }, 'scheme must be "light", "dark" or "auto".'],
    [{ type: 'init', theme: { color: 'red' } }, 'theme must map --bsg- tokens to text'],
    [{ type: 'init', theme: { '--bsg-accent': 1 } }, 'theme["--bsg-accent"] must be text.'],
    [{ type: 'init', theme: new Map([['--bsg-accent', 'red']]) }, 'theme must map --bsg- tokens to text'],
    [{ type: 'safe_area', top: -1, right: 0, bottom: 0, left: 0 }, 'top must be a number of CSS pixels, 0 or more.'],
    [{ type: 'host_chrome', items: ['home', 'home'] }, 'items must name each item once.'],
    [{ type: 'host_chrome', items: ['navigate'] }, 'items[0] must be "home"'],
    [{ type: 'host_chrome', items: ['help'], helpUrl: 'javascript:alert(1)' }, 'helpUrl must be an http:// or https:// address.'],
    [{ type: 'host_chrome', items: [], helpUrl: 'https://example.com/help' }, "items must include 'help' to send a helpUrl"],
    [{ type: 'host_chrome', items: [], notice: ' ' }, 'notice must be text that is not blank.'],
    [{ type: 'roster', viewer: 2, players: [{ seat: 1, name: 'Ivy' }] }, 'viewer must be one of the seats players lists'],
    [{ type: 'roster', viewer: 1, players: [{ seat: 1, name: 'Ivy' }, { seat: 1, name: 'Rook' }] }, 'players must name each seat once.'],
    [{ type: 'roster', viewer: 'spectator', players: new Array(1) }, 'players[0] must be an object.'],
    [{ ...state, log: undefined }, 'log must be a list.'],
    [{ ...state, ending: undefined }, 'ending must be an object.'],
    [{ ...state, events: [] }, 'eventsId must be sent with events, and only with them.'],
    [{ ...state, eventsId: 1 }, 'eventsId must be sent with events, and only with them.'],
    [{ ...state, awaiting: ['2'] }, 'awaiting[0] must be a seat'],
    [{ ...state, timeLimit: { deadlineAt: 30 } }, 'timeLimit.serverNow must be a time in milliseconds.'],
    [{ ...state, view: { ...state.view, offers: { step: 1, moves: [] } } }, 'view.offers.first must be an object.'],
    [{ type: 'answer', requestId: 'r', result: { ok: false } }, 'result.reason must be text.'],
    [{ type: 'relay_address', requestId: 'r', url: 'https://relay.example/t' }, 'url must be a ws:// or wss:// address with no #fragment.'],
    [{ type: 'relay_address', requestId: 'r', url: 'wss://relay.example/t#a' }, 'url must be a ws:// or wss:// address with no #fragment.'],
    [{ type: 'relay_address', requestId: 'r', url: 'wss://relay.example/t', names: [' '] }, 'names[0] must be text that is not blank.'],
    [{ type: 'solo_start', moves: [] }, 'seed must be sent with moves'],
  ])("refuses a host's %j, saying what is wrong", (message, problem) => {
    expect(() => readFromHost({ boardsmith: 1, ...message })).toThrow(problem);
  });

  it('is described in docs/ui.md, message by message, for a host to follow', () => {
    for (const { type } of [...PAGE_EXAMPLES, ...HOST_EXAMPLES]) expect(guide).toContain(`- \`${type}\`:`);
  });
});
