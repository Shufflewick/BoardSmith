// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { nextTick } from 'vue';
import ControlsTab from './debug/ControlsTab.vue';
import { Game, Player, Action, loop, eachPlayer, actionStep } from '../../engine/index.js';
import { GameRunner } from '../../runtime/runner.js';
import { buildPlayerState } from '../../session/utils.js';
import {
  enterIframe,
  leaveIframe,
  mountPlatformShell,
} from './GameShell.platform-mount.test-helper.js';

function post(data: Record<string, unknown>): void {
  window.dispatchEvent(new MessageEvent('message', { source: window.parent, data: { source: 'shufflewick', ...data } }));
}

class FiveSeatGame extends Game<FiveSeatGame, Player> {
  constructor(options: { playerCount: number; playerNames?: string[]; seed?: string }) {
    super(options);
    this.registerActions(Action.create('pass').prompt('Pass').execute(() => {}));
    this.setFlow({
      root: loop({
        while: () => true,
        maxIterations: 20,
        do: eachPlayer({ do: actionStep({ actions: ['pass'] }) }),
      }),
    });
  }
}

function fiveSeatView() {
  const names = ['P1', 'P2', 'P3', 'P4', 'P5'];
  const runner = new GameRunner({
    GameClass: FiveSeatGame,
    gameType: 'five-seat',
    gameOptions: { playerCount: 5, playerNames: names, seed: 'seats' },
  });
  runner.start();
  return { flowState: runner.getFlowState(), state: buildPlayerState(runner, 1) };
}

afterEach(() => {
  leaveIframe();
  document.body.innerHTML = '';
});

async function openControlsWithFiveSeats() {
  const posted = enterIframe();
  const wrapper = mountPlatformShell();
  await nextTick();

  post({ type: 'init', seat: 1 });
  post({ type: 'dev-debug-available', available: true });
  post({ type: 'dev-debug-toggle' });
  post({
    type: 'game_state',
    view: fiveSeatView(),
    winners: [],
  });
  // The shell loads the debug panel with a dynamic import, so wait for that to settle too.
  await flushPromises();

  const controls = wrapper.findComponent(ControlsTab);
  expect(controls.exists()).toBe(true);
  return { wrapper, controls, posted };
}

describe('Debug panel seat buttons (#525)', () => {
  it('renders one seat button per seat in a 5-seat game, with no count handed to the shell', async () => {
    const { wrapper, controls } = await openControlsWithFiveSeats();
    const seatButtons = controls.find('.player-buttons').findAll('button');
    expect(seatButtons.map((b) => b.text())).toEqual([
      'Player 1', 'Player 2', 'Player 3', 'Player 4', 'Player 5',
    ]);
    expect(controls.text()).toContain('1 / 5');
    wrapper.unmount();
  });

  it('marks the seat being viewed and asks the host for the seat a button names', async () => {
    const { wrapper, controls, posted } = await openControlsWithFiveSeats();
    const seatButtons = controls.find('.player-buttons').findAll('button');
    expect(seatButtons.map((b) => b.classes().includes('active'))).toEqual([
      true, false, false, false, false,
    ]);

    await seatButtons[4].trigger('click');

    expect(posted).toContainEqual(expect.objectContaining({
      type: 'server_request',
      op: 'debug:switch-seat',
      payload: expect.objectContaining({ seat: 5 }),
    }));
    wrapper.unmount();
  });
});
