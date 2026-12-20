import { describe, expect, it } from 'vitest';

import { readHostAction, readHostChrome } from './hostChrome.js';

const IGNORED = "[boardsmith] The host's host_chrome message was ignored, so the page keeps the bar it had: ";

describe('a host_chrome message, as any frame reads it (#2083)', () => {
  it('takes a full bar and keeps only its own fields', () => {
    const chrome = {
      items: ['home', 'help', 'chat', 'leave', 'reload_update'],
      unread: { chat: 2, messages: 0 },
      connection: 'slow',
      helpUrl: 'https://shufflewick.pub/games/hex',
      notice: 'Bots are taking their turns',
      theme: { '--bsg-accent': '#00d9ff' },
    };

    expect(readHostChrome({ source: 'shufflewick', type: 'host_chrome', ...chrome })).toEqual(chrome);
  });

  it('takes a bar with no items, which is what a frame has before any host speaks', () => {
    expect(readHostChrome({ items: [] })).toEqual({ items: [] });
  });

  it.each([
    [{}, 'items must list each item at most once'],
    [{ items: ['home', 'home'] }, 'items must list each item at most once'],
    [{ items: ['navigate'] }, "from 'home', 'help', 'chat', 'messages', 'report_bug', 'leave', 'copy_lesson_link', 'reload_update'"],
    [{ items: 'home' }, 'items must list'],
    [{ items: [], unread: { chat: -1 } }, 'unread must be { chat?, messages? }'],
    [{ items: [], unread: { chat: 1.5 } }, 'unread must be'],
    [{ items: [], unread: { squawks: 1 } }, 'unread must be'],
    [{ items: [], unread: 3 }, 'unread must be'],
    [{ items: [], connection: 'offline' }, "connection must be one of 'good', 'slow', 'lost'."],
    [{ items: ['help'], helpUrl: 'javascript:alert(1)' }, 'helpUrl must be an http:// or https:// address.'],
    [{ items: [], helpUrl: 'https://shufflewick.pub/help' }, "items must include 'help'"],
    [{ items: [], notice: '  ' }, 'notice must be text that is not blank'],
    [{ items: [], notice: 4 }, 'notice must be text'],
    [{ items: [], theme: { accent: 'red' } }, 'theme must be an object of --bsg-* tokens'],
    [{ items: [], theme: { '--bsg-accent': 1 } }, 'theme must be an object of --bsg-* tokens'],
  ])('ignores %j and says why', (message, why) => {
    const read = readHostChrome(message);
    expect(read).toEqual(expect.stringContaining(IGNORED));
    expect(read).toEqual(expect.stringContaining(why));
  });
});

describe('a host_action message, as a frame sends it to its host (#2083)', () => {
  it.each(['home', 'help', 'chat', 'messages', 'report_bug', 'leave', 'copy_lesson_link', 'reload_update'])('passes %s on', (action) => {
    expect(readHostAction({ type: 'host_action', action })).toEqual({ action });
  });

  it.each([['https://evil.example'], ['delete_account'], [undefined], [7]])('refuses %j, naming the actions a frame may ask for', (action) => {
    expect(readHostAction({ type: 'host_action', action })).toEqual(
      expect.stringMatching(/^\[boardsmith\] A host_action message was not passed to the host: action must be one of 'home', .*'reload_update', not /),
    );
  });
});
