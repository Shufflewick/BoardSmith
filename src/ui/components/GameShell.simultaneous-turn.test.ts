// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { defineComponent, h, nextTick } from 'vue';
import { useGameContext } from '../composables/useGameContext.js';
import {
  enterIframe,
  leaveIframe,
  mountPlatformShell,
} from './GameShell.platform-mount.test-helper.js';
import { watchLiveRegion } from '../../testing/live-region.js';

const PLAYERS = [
  { seat: 0, name: 'Alice' },
  { seat: 1, name: 'Bob' },
  { seat: 2, name: 'Carol' },
];

const DueSeatsBoard = defineComponent({
  name: 'DueSeatsBoard',
  setup() {
    const { dueSeats, isMyTurn, availableActions } = useGameContext();
    return () => h('div', [
      h('span', { 'data-testid': 'board-actions' }, availableActions.value.join(',')),
      h('span', { 'data-testid': 'board-due' }, dueSeats.value.join(',')),
      h('span', { 'data-testid': 'board-my-turn' }, String(isMyTurn.value)),
    ]);
  },
});

function post(data: Record<string, unknown>): void {
  window.dispatchEvent(new MessageEvent('message', { source: window.parent, data: { source: 'shufflewick', ...data } }));
}

function simultaneousFrame(done: number[] = []): Record<string, unknown> {
  const awaitingPlayers = PLAYERS.map((p) => ({
    playerIndex: p.seat,
    availableActions: ['discard'],
    completed: done.includes(p.seat),
  }));
  const viewerDue = !done.includes(0);
  return {
    type: 'game_state',
    view: {
      flowState: { awaitingInput: true, complete: false, awaitingPlayers },
      state: {
        view: {},
        players: PLAYERS,
        isMyTurn: viewerDue,
        availableActions: viewerDue ? ['discard'] : [],
        actionMetadata: viewerDue
          ? { discard: { name: 'discard', prompt: 'Discard a card', selections: [] } }
          : {},
      },
    },
    winners: [],
  };
}

function bobsTurnFrame(): Record<string, unknown> {
  return {
    type: 'game_state',
    view: {
      flowState: { awaitingInput: true, complete: false, currentPlayer: 1, availableActions: ['play'] },
      state: { view: {}, players: PLAYERS, currentPlayer: 1, isMyTurn: false, availableActions: [] },
    },
    winners: [],
  };
}

const mounted: Array<{ unmount(): void }> = [];

async function mountAsAlice() {
  enterIframe();
  const wrapper = mountPlatformShell({ board: DueSeatsBoard });
  mounted.push(wrapper);
  await nextTick();
  post({ type: 'init', seat: 0 });
  await nextTick();
  await nextTick();
  return wrapper;
}

type Wrapper = Awaited<ReturnType<typeof mountAsAlice>>;

function cardStatuses(wrapper: Wrapper): Record<string, string> {
  const out: Record<string, string> = {};
  for (const card of wrapper.findAll('.side-scroll .player-card')) {
    out[card.find('.player-name').text()] = card.find('.turn-status').exists()
      ? card.find('.turn-status').text()
      : '';
  }
  return out;
}

function currentCards(wrapper: Wrapper): string[] {
  return wrapper.findAll('.side-scroll .player-card')
    .filter((card) => card.attributes('aria-current') === 'true')
    .map((card) => card.find('.player-name').text());
}

const stripStatus = (wrapper: Wrapper) =>
  wrapper.find('.mobile-strip .strip-status').text();

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount();
  leaveIframe();
});

describe('GameShell in a simultaneous step (#337)', () => {
  it('tells the viewer it is their move, and shows every other deciding seat as playing', async () => {
    const wrapper = await mountAsAlice();
    post(simultaneousFrame());
    await nextTick();

    expect(cardStatuses(wrapper)).toEqual({
      Alice: 'Your move',
      Bob: 'Bob is playing',
      Carol: 'Carol is playing',
    });
    expect(currentCards(wrapper)).toEqual(['Alice', 'Bob', 'Carol']);
    expect(stripStatus(wrapper)).toBe('Your move · Bob and Carol are playing');
  });

  it('gives a custom UI the same seats through useGameContext().dueSeats', async () => {
    const wrapper = await mountAsAlice();
    post(simultaneousFrame());
    await nextTick();

    expect(wrapper.find('[data-testid="board-due"]').text()).toBe('0,1,2');
    expect(wrapper.find('[data-testid="board-my-turn"]').text()).toBe('true');
    const panel = wrapper.find('#bs-actionbar .action-panel-root');
    expect(panel.exists()).toBe(true);
    expect(panel.find('.waiting-message').exists()).toBe(false);
  });

  it('once the viewer has committed, shows only the seats still deciding, on every surface', async () => {
    const wrapper = await mountAsAlice();
    post(simultaneousFrame([0]));
    await nextTick();

    expect(cardStatuses(wrapper)).toEqual({ Alice: '', Bob: 'Bob is playing', Carol: 'Carol is playing' });
    expect(currentCards(wrapper)).toEqual(['Bob', 'Carol']);
    expect(stripStatus(wrapper)).toBe('Bob and Carol are playing');
    expect(wrapper.find('[data-testid="board-due"]').text()).toBe('1,2');
    expect(wrapper.find('[data-testid="board-my-turn"]').text()).toBe('false');
    expect(wrapper.find('.waiting-message').text()).toContain('Bob, Carol');
    expect(wrapper.find('[data-testid="board-actions"]').text()).toBe('');
  });

  it('never names the viewer in its own waiting line, whoever has committed (D27)', async () => {
    const wrapper = await mountAsAlice();
    for (const done of [[], [0], [1], [2], [0, 1], [0, 2], [1, 2]]) {
      post(simultaneousFrame(done));
      await nextTick();
      const line = wrapper.find('.waiting-message');
      if (!done.includes(0)) {
        expect(line.exists(), `done=${done}`).toBe(false);
        continue;
      }
      const deciding = ['Bob', 'Carol'].filter((_, i) => !done.includes(i + 1));
      expect(line.findAll('.awaiting-seat').map((n) => n.text()), `done=${done}`).toEqual(deciding);
    }
  });

  it('names the one acting seat in a turn-based step, through the same list', async () => {
    const wrapper = await mountAsAlice();
    post(bobsTurnFrame());
    await nextTick();

    expect(cardStatuses(wrapper)).toEqual({ Alice: '', Bob: 'Bob is playing', Carol: '' });
    expect(stripStatus(wrapper)).toBe('Bob is playing');
    expect(wrapper.find('[data-testid="board-due"]').text()).toBe('1');
    expect(wrapper.find('[data-testid="board-actions"]').text()).toBe('');
  });

  it('announces "Your move" once when the step opens, not on every frame after', async () => {
    const wrapper = await mountAsAlice();
    post(bobsTurnFrame());
    await nextTick();
    const said = watchLiveRegion(wrapper, 'polite');

    post(simultaneousFrame());
    await nextTick();
    post(simultaneousFrame([1]));
    await nextTick();
    post(simultaneousFrame([1, 2]));
    await nextTick();

    expect(await said()).toEqual(['Your move']);
  });

  it('announces who is still deciding once after the viewer commits, not on every frame', async () => {
    const wrapper = await mountAsAlice();
    post(simultaneousFrame());
    await nextTick();
    const said = watchLiveRegion(wrapper, 'polite');

    post(simultaneousFrame([0]));
    await nextTick();
    post(simultaneousFrame([0]));
    await nextTick();
    post(simultaneousFrame([0]));
    await nextTick();

    expect(await said()).toEqual(['Bob and Carol are playing']);
  });

  it('draws a frame whose view carries no flowState as a step nobody is deciding at once', async () => {
    const wrapper = await mountAsAlice();
    const errors: unknown[] = [];
    wrapper.vm.$.appContext.config.errorHandler = (error) => { errors.push(error); };
    post({ type: 'game_state', view: { state: { view: {}, players: PLAYERS, isMyTurn: false, availableActions: [] } }, winners: [] });
    await nextTick();

    expect(errors).toEqual([]);
    expect(wrapper.find('[data-testid="board-due"]').exists()).toBe(true);
  });
});
