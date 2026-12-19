// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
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
    await wrapper.findAll('.bs-next-panel button').find((button) => button.text() === 'End Turn')!.trigger('click');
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
    await wrapper.findAll('.bs-next-panel button').find((button) => button.text() === 'Undo')!.trigger('click');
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
    expect(wrapper.findAll('.bs-next-panel button')).toEqual([]);
  });
});
