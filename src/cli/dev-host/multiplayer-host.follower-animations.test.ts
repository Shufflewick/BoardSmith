import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { effectScope, nextTick, shallowRef, type EffectScope } from 'vue';

import { executeOp } from '../../session/index.js';
import type { PlayerGameState } from '../../session/types.js';
import { secretDeploymentDefinition } from '../../session/testing/fixtures/secret-deployment-fixture.js';
import { createAnimationEvents } from '../../ui/composables/useAnimationEvents.js';
import { MultiplayerHost, type HostOutbound } from './multiplayer-host.js';
import { createDevHostClientMemory } from './test-client-memory.js';
import { applyViewPatch } from '../../session/view-patch.js';

const clients = createDevHostClientMemory();
let scope: EffectScope;
beforeEach(() => {
  clients.reset();
  scope = effectScope();
});
afterEach(() => scope.stop());

describe('a page that changes seat plays the new seat its animations (#489)', () => {
  it('the follower plays seat 2 its signal after seat 1 played private ones', async () => {
    const shown = shallowRef<{ state: PlayerGameState } | undefined>();
    const played: string[] = [];
    let seat = 0;
    const host = new MultiplayerHost({
      playerCount: 2,
      minPlayers: 2,
      maxPlayers: 2,
      makeSeed: () => 'bs489',
      executeOp: (gameOptions, snap, pend, op, hostOptions) =>
        // No seats on botSuggest, so the bot covering seat 2 never moves before the follower takes it.
        executeOp(secretDeploymentDefinition, gameOptions, snap, pend, op.type === 'botSuggest' ? { ...op, seats: [] } as typeof op : op, hostOptions),
      send: (clientId, msg: HostOutbound) => {
        clients.remember(clientId, msg);
        if (clientId !== 'A') return;
        if (msg.type === 'init') seat = msg.seat;
        if (msg.type === 'game_state') {
          shown.value = ('patch' in msg ? applyViewPatch(shown.value, msg.patch) : msg.view) as { state: PlayerGameState };
        }
      },
    });
    const queue = scope.run(() =>
      createAnimationEvents({
        frame: () => shown.value?.state,
        handlerWaitTimeout: 0,
      }),
    )!;
    for (const type of ['packPlaced', 'signal']) {
      scope.run(() => queue.registerHandler(type, async (event) => {
        played.push(`${type} by ${String(event.data.seat ?? seat)}`);
      }, { skip: 'drop' }));
    }

    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'follow', enabled: true });
    let request = 0;
    const act = async (actionName: string) => {
      await host.handleMessage('A', {
        type: 'server_request',
        requestId: `${actionName}-${++request}`,
        op: 'action',
        payload: { actionName, args: {}, boundaryKey: clients.key('A') },
      });
      await nextTick();
      while (queue.isAnimating.value) await new Promise((resolve) => setTimeout(resolve, 0));
    };

    expect(seat).toBe(1);
    for (const move of ['placePack', 'placePack', 'placePack', 'signal', 'done']) await act(move);
    expect(seat).toBe(2);
    await act('signal');

    expect(played).toEqual([
      'packPlaced by 1',
      'packPlaced by 1',
      'packPlaced by 1',
      'signal by 1',
      'signal by 2',
    ]);
  });
});
