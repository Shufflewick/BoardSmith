// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import CheckersBoard from '../examples/CheckersBoard.vue';
import { checkers } from '../examples/checkers.js';
import { nextPick, offers, play, view, type State } from '../index.js';
import { connectFrame, type FrameHostMessage, type FramePageMessage } from './frame.js';
import TablePage from './TablePage.vue';
import { jumpPosition, sent } from './table.test-helper.js';

// A host page as the Pub's play page is: it holds the table, answers each request from the rules, and posts the whole view after a move.
function hostPage(first: State<unknown>) {
  let state = first;
  const posted: FramePageMessage[] = [];
  const frame = connectFrame((message) => {
    posted.push(sent(message));
    if (message.type !== 'server_request') return;
    const { requestId } = message;
    const reply = (result: Extract<FrameHostMessage, { type: 'server_response' }>['result']) =>
      queueMicrotask(() => frame.receive(sent({ source: 'shufflewick', type: 'server_response', requestId, result })));
    if (message.op === 'nextPick') return reply(nextPick(checkers as never, state, { seat: 1, ...message.payload }));
    if (message.op === 'undo') return reply({ ok: false, reason: 'You have no moves to take back.' });
    const played = play(checkers as never, state, { seat: 1, ...message.payload });
    if (!played.ok) return reply(played);
    state = played.state;
    showState();
    reply({ ok: true });
  });
  const showState = () =>
    frame.receive(sent({ source: 'shufflewick', type: 'game_state', view: { ...view(checkers as never, state, 1), offers: offers(checkers as never, state)[1] }, log: ['Seat 1 moved.'], isComplete: false, winners: [] }));
  return { frame, posted, showState };
}

describe('a table page in the host frame', () => {
  it('shows the board the host sends, and plays a move made on it through server_request', async () => {
    const host = hostPage(jumpPosition());
    const wrapper = mount(TablePage, { props: { frame: host.frame, board: CheckersBoard } });
    host.showState();
    await flushPromises();
    expect(wrapper.find('[data-square="c7"] .checkers__piece').exists()).toBe(true);

    await wrapper.get('[data-square="c7"]').trigger('click');
    await flushPromises();
    await wrapper.get('[data-square="e5"]').trigger('click');
    await wrapper.get('[data-square="g3"]').trigger('click');
    await flushPromises();

    expect(wrapper.find('[data-square="g3"] .checkers__piece').exists()).toBe(true);
    expect(wrapper.find('[data-square="d6"] .checkers__piece').exists()).toBe(false);
    expect(host.posted.filter((message) => message.type === 'server_request').map((message) => message.type === 'server_request' && message.op)).toContain('play');
    expect(wrapper.text()).toContain('Seat 1 moved.');
  });

  it("shows a refused move's reason and ignores messages that are not the host's", async () => {
    const host = hostPage(jumpPosition());
    const wrapper = mount(TablePage, { props: { frame: host.frame } });
    host.frame.receive({ source: 'someone-else', type: 'game_state', view: null });
    host.showState();
    await flushPromises();
    await wrapper.findAll('.bs-stepped-panel button').find((button) => button.text() === 'End Turn')!.trigger('click');
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toBe('Move a piece first');
  });

  it("shows the game's state as its fields when the game has no board", async () => {
    const host = hostPage(jumpPosition());
    const wrapper = mount(TablePage, { props: { frame: host.frame } });
    host.showState();
    await flushPromises();
    expect(wrapper.get('[aria-label="Game state"]').text()).toContain('turn1');
  });

  it("asks the host to undo at the seat's step, and shows why it was refused", async () => {
    const host = hostPage(jumpPosition());
    const wrapper = mount(TablePage, { props: { frame: host.frame } });
    host.showState();
    await flushPromises();
    await wrapper.findAll('.bs-stepped-panel button').find((button) => button.text() === 'Undo')!.trigger('click');
    await flushPromises();
    expect(host.posted.at(-1)).toMatchObject({ type: 'server_request', op: 'undo', payload: { step: 0 } });
    expect(wrapper.get('[role="alert"]').text()).toBe('You have no moves to take back.');
  });

  it('says the game is over and who won, and offers no move or Undo', async () => {
    const host = hostPage(jumpPosition());
    const wrapper = mount(TablePage, { props: { frame: host.frame } });
    host.frame.receive({ source: 'shufflewick', type: 'game_state', view: { data: {}, derived: {}, offers: { step: 4, moves: [] } }, isComplete: true, winners: [2] });
    await flushPromises();
    expect(wrapper.get('[role="status"]').text()).toBe('The game is over. Seat 2 won.');
    expect(wrapper.findAll('.bs-stepped-panel button')).toEqual([]);
  });
});

describe("the host's bar on a table page", () => {
  const offer = (chrome: object) => ({ source: 'shufflewick', type: 'host_chrome', ...chrome });

  it("draws the items the host offers and sends the one picked as host_action", async () => {
    const host = hostPage(jumpPosition());
    const wrapper = mount(TablePage, { props: { frame: host.frame } });
    expect(wrapper.find('nav[aria-label="Shufflewick"]').exists()).toBe(false);
    host.frame.receive(offer({ items: ['leave', 'home', 'chat'], unread: { chat: 2 }, theme: { '--bsg-accent': '#00d9ff' } }));
    await flushPromises();
    const bar = wrapper.get('nav[aria-label="Shufflewick"]');
    expect(bar.findAll('button').map((button) => button.attributes('aria-label'))).toEqual(['Back to Shufflewick', 'Table chat, 2 unread', 'Leave table']);
    expect(bar.attributes('style')).toContain('--bsg-accent: #00d9ff');
    await bar.get('button[aria-label="Leave table"]').trigger('click');
    expect(host.posted.at(-1)).toEqual({ source: 'shufflewick-game', type: 'host_action', action: 'leave' });
  });

  it("shows the host's notice, its waiting update and a lost connection, and Reload sends reload_update", async () => {
    const host = hostPage(jumpPosition());
    const wrapper = mount(TablePage, { props: { frame: host.frame } });
    host.frame.receive(offer({ items: ['reload_update'], notice: 'Bots are taking their turns', connection: 'lost' }));
    await flushPromises();
    expect(wrapper.findAll('[role="status"]').map((status) => status.text())).toEqual([
      'Your connection was lost. Reconnecting...',
      'Bots are taking their turnsA new version of the game is ready.Reload',
    ]);
    await wrapper.findAll('button').find((button) => button.text() === 'Reload')!.trigger('click');
    expect(host.posted.at(-1)).toEqual({ source: 'shufflewick-game', type: 'host_action', action: 'reload_update' });
  });

  it("opens Help at the host's helpUrl rather than asking the host", async () => {
    const host = hostPage(jumpPosition());
    const wrapper = mount(TablePage, { props: { frame: host.frame } });
    host.frame.receive(offer({ items: ['help'], helpUrl: 'https://example.com/rules' }));
    await flushPromises();
    const help = wrapper.get('nav a[aria-label="Rules and tutorials"]');
    expect(help.attributes('href')).toBe('https://example.com/rules');
    await help.trigger('click');
    expect(host.posted.some((message) => message.type === 'host_action')).toBe(false);
  });

  it('keeps the bar it had and says why when a host_chrome message is malformed', async () => {
    const host = hostPage(jumpPosition());
    const wrapper = mount(TablePage, { props: { frame: host.frame } });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    host.frame.receive(offer({ items: ['home'] }));
    host.frame.receive(offer({ items: ['home', 'teleport'] }));
    await flushPromises();
    expect(wrapper.findAll('nav button').map((button) => button.attributes('aria-label'))).toEqual(['Back to Shufflewick']);
    expect(errors).toHaveBeenCalledWith(expect.stringContaining("The host's host_chrome message was ignored"));
    errors.mockRestore();
  });

  it("applies the host's safe area, so the bar clears a notch", () => {
    const host = hostPage(jumpPosition());
    host.frame.receive({ source: 'shufflewick', type: 'safe_area', top: 47, right: 0, bottom: 34, left: 0 });
    expect(document.documentElement.style.getPropertyValue('--bsg-safe-top')).toBe('47px');
    expect(document.documentElement.style.getPropertyValue('--bsg-safe-bottom')).toBe('34px');
    for (const side of ['top', 'right', 'bottom', 'left']) document.documentElement.style.removeProperty(`--bsg-safe-${side}`);
  });
});
