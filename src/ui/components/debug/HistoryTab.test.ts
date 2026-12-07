// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import HistoryTab from './HistoryTab.vue';
import { Game, Player, Action, actionStep, loop, eachPlayer, type GameOptions } from '../../../engine/index.js';
import { createHeadlessSession } from '../../../testing/headless-session.js';
import type { GameDefinitionLike } from '../../../session/stateless-ops.js';
import { seatUndoDefinition } from '../../../session/testing/fixtures/seat-undo-fixture.js';
import { battleDefinition, battleOutcome, type BattleInput } from '../../../session/testing/fixtures/battle-fixture.js';

const GAME_COLOURS = ['#123456', '#b3b7bd', undefined];

class TurnsGame extends Game<TurnsGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    for (const player of this.all(Player)) player.color = GAME_COLOURS[player.seat - 1];
    this.registerAction(Action.create('pass').execute(() => ({ success: true })));
    this.setFlow({
      root: loop({
        maxIterations: 1000,
        do: eachPlayer({ do: actionStep({ actions: ['pass'] }) }),
      }),
    });
  }
}

const def: GameDefinitionLike = { gameClass: TurnsGame, gameType: 'history-seat-badge', minPlayers: 3, maxPlayers: 3 };

async function historyAfterEachSeatMoves() {
  const session = createHeadlessSession(def, { playerCount: 3, playerNames: ['Alice', 'Bob', 'Cleo'], seed: 'history-seat-badge' });
  await session.start();
  for (const seat of [1, 2, 3]) {
    const moved = await session.send(seat, { type: 'action', actionName: 'pass', player: seat, args: {} });
    if (!moved.success) throw new Error(moved.error);
  }
  const history = await session.send(1, { type: 'debugHistory' });
  if (!history.success) throw new Error(history.error);
  const views = session.broadcasts.at(-1) as Array<{ state: { players: Array<{ seat: number; color?: string }> } }>;
  return { actionHistory: history.actionHistory, players: views[0]!.state.players };
}

function mountHistory({ actionHistory, actionHistoryBase = 0, players }: Awaited<ReturnType<typeof historyAfterEachSeatMoves>> & { actionHistoryBase?: number }) {
  return mount(HistoryTab, {
    props: {
      actionHistory,
      actionHistoryBase,
      players,
      historyLoading: false,
      historyError: null,
      selectedActionIndex: null,
      isViewingHistory: false,
      pendingRewindIndex: null,
      pendingRewindDiscardCount: 0,
      rewindLoading: false,
      rewindError: null,
    },
  });
}

describe('HistoryTab seat badge (#622, #641)', () => {
  it('names the seat that made each move', async () => {
    const wrapper = mountHistory(await historyAfterEachSeatMoves());

    expect(wrapper.findAll('.history-player').map((badge) => badge.text())).toEqual(['P1', 'P2', 'P3']);
  });

  it("fills each badge with the moving player's own colour and inks it as the player cards do", async () => {
    const wrapper = mountHistory(await historyAfterEachSeatMoves());

    const badges = wrapper.findAll('.history-player').map((badge) => {
      const style = (badge.element as HTMLElement).style;
      return { fill: style.getPropertyValue('--badge-seat'), ink: style.color };
    });
    expect(badges).toEqual([
      { fill: '#123456', ink: 'rgb(255, 255, 255)' },
      { fill: '#b3b7bd', ink: 'rgb(0, 0, 0)' },
      { fill: '', ink: 'rgb(255, 255, 255)' },
    ]);
  });
});

describe('HistoryTab step back (#900)', () => {
  const history = [1, 2, 3, 4, 5].map(() => ({ name: 'pass', player: 1, args: {} }));

  it('steps back from the live position to the last action', async () => {
    const wrapper = mountHistory({ actionHistory: history, players: [] });
    const back = wrapper.findAll('.timeline-controls button')[0]!;
    expect(back.attributes('disabled')).toBeUndefined();
    await back.trigger('click');
    expect(wrapper.emitted('select-action')).toEqual([[4]]);
  });

  it('is disabled at the first position', async () => {
    const wrapper = mountHistory({ actionHistory: history, players: [] });
    await wrapper.setProps({ selectedActionIndex: 0, isViewingHistory: true });
    expect(wrapper.findAll('.timeline-controls button')[0]!.attributes('disabled')).toBeDefined();
  });
});

describe('HistoryTab when the game dropped the start of its history (#997)', () => {
  async function keptHistory() {
    const kept: GameDefinitionLike = { ...def, checkpoints: { actionHistory: 'undo' } };
    const session = createHeadlessSession(kept, { playerCount: 3, playerNames: ['Alice', 'Bob', 'Cleo'], seed: 'history-kept' });
    await session.start();
    for (const seat of [1, 2, 3, 1, 2]) {
      const moved = await session.send(seat, { type: 'action', actionName: 'pass', player: seat, args: {} });
      if (!moved.success) throw new Error(moved.error);
    }
    const history = await session.send(1, { type: 'debugHistory' });
    if (!history.success) throw new Error(history.error);
    return history;
  }

  it('numbers the kept actions by their place in the game and says how many earlier ones were not kept', async () => {
    const history = await keptHistory();
    expect(history.actionHistoryBase).toBe(4);
    const wrapper = mountHistory({ actionHistory: history.actionHistory, actionHistoryBase: history.actionHistoryBase, players: [] });

    expect(wrapper.find('.history-count').text()).toBe('5 actions, the first 4 not kept');
    expect(wrapper.findAll('.history-index').map((index) => index.text())).toEqual(['5']);
    expect(wrapper.find('.timeline-position').text()).toBe('5 / 5');
    const slider = wrapper.find('.timeline-slider');
    expect([slider.attributes('min'), slider.attributes('max')]).toEqual(['4', '5']);

    await wrapper.find('.history-item').trigger('click');
    expect(wrapper.emitted('select-action')).toEqual([[5]]);
  });

  it('cannot step back past the first kept action', async () => {
    const history = await keptHistory();
    const wrapper = mountHistory({ actionHistory: history.actionHistory, actionHistoryBase: history.actionHistoryBase, players: [] });
    await wrapper.setProps({ selectedActionIndex: 4, isViewingHistory: true });
    expect(wrapper.findAll('.timeline-controls button')[0]!.attributes('disabled')).toBeDefined();
  });
});

describe('HistoryTab seat undo (#1526)', () => {
  it("shows a seat taking back its own action in a step that undoes per seat", async () => {
    const session = createHeadlessSession(seatUndoDefinition, { playerCount: 2, seed: 'history-seat-undo' });
    await session.start();
    const placed = await session.send(1, { type: 'action', actionName: 'placePack', player: 1, args: {} });
    if (!placed.success) throw new Error(placed.error);
    const undone = await session.send(1, { type: 'undo', player: 1 });
    if (!undone.success) throw new Error(undone.error);
    const history = await session.send(1, { type: 'debugHistory' });
    if (!history.success) throw new Error(history.error);
    const views = session.broadcasts.at(-1) as Array<{ state: { players: Array<{ seat: number; color?: string }> } }>;

    const wrapper = mountHistory({ actionHistory: history.actionHistory, players: views[0]!.state.players });
    expect(wrapper.findAll('.history-action-name').map((name) => name.text())).toEqual(['Place Pack', 'Undid its last action']);
  });
});

describe('HistoryTab external results (#1973)', () => {
  it('shows a result the host applied, with no seat badge, since no seat took it', async () => {
    const session = createHeadlessSession(battleDefinition, { playerCount: 2, seed: 'history-battle' });
    await session.start();
    await session.send(1, { type: 'action', actionName: 'deploy', player: 1, args: { strength: 2 } });
    await session.send(2, { type: 'action', actionName: 'deploy', player: 2, args: { strength: 3 } });
    const work = session.host.status!.external!;
    const applied = await session.host.applyExternalResult(work.id, battleOutcome(work.input as BattleInput));
    if (!applied.success) throw new Error(applied.error);
    const history = await session.send(1, { type: 'debugHistory' });
    if (!history.success) throw new Error(history.error);

    const wrapper = mountHistory({ actionHistory: history.actionHistory, players: [] });
    expect(wrapper.findAll('.history-action-name').map((name) => name.text())).toEqual(['Deploy', 'Deploy', 'Result of battle applied']);
    expect(wrapper.findAll('.history-player')).toHaveLength(2);
  });
});
