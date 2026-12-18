import { describe, it, expect } from 'vitest';
import { Game, Player, Action, actionStep, type GameOptions } from '../../engine/index.js';
import { snapshotFlowState, type GameStateSnapshot } from '../../engine/utils/index.js';
import { executeOp, type GameDefinitionLike } from '../../session/index.js';
import { MultiplayerHost, type HostOutbound, type MultiplayerHostOptions } from './multiplayer-host.js';
import type { SeatsLobby } from './lobby.js';
import { reloadTableRules } from './table-rules-reload.js';

class OpenerGame extends Game<OpenerGame, Player> {
  opener = 1;
  constructor(options: GameOptions) {
    super(options);
    this.registerAction(Action.create('pass').execute(() => ({ success: true })));
    this.setFlow({ root: actionStep({ actions: ['pass'], player: (ctx) => ctx.game.getPlayerOrThrow((ctx.game as OpenerGame).opener) }) });
  }
}

const def = {
  gameClass: OpenerGame,
  gameType: 'opener',
  minPlayers: 2,
  maxPlayers: 2,
  scenarios: { 'Second seat opens': (game: Game) => { (game as OpenerGame).opener = 2; } },
} satisfies GameDefinitionLike;

function makeHost(overrides: Partial<MultiplayerHostOptions> = {}) {
  let opener: number | undefined;
  let starts = 0;
  const sent: Array<{ clientId: string; msg: HostOutbound }> = [];
  const running = (definition: GameDefinitionLike): MultiplayerHostOptions['executeOp'] =>
    (async (gameOptions, snap, pend, op, hostOptions) => {
      const result = await executeOp(definition, gameOptions, snap, pend, op, hostOptions);
      if (op.type === 'start' && result.success && 'snapshot' in result) {
        starts++;
        opener = snapshotFlowState(result.snapshot as GameStateSnapshot)?.currentPlayer;
      }
      return result;
    }) as MultiplayerHostOptions['executeOp'];
  const host = new MultiplayerHost({
    playerCount: 2,
    minPlayers: 2,
    maxPlayers: 2,
    makeSeed: () => 'go',
    scenarios: Object.keys(def.scenarios),
    executeOp: running(def),
    send: (clientId, msg) => sent.push({ clientId, msg }),
    ...overrides,
  });
  const last = <T extends HostOutbound['type']>(type: T) =>
    [...sent].reverse().find((e) => e.clientId === 'A' && e.msg.type === type)?.msg as Extract<HostOutbound, { type: T }> | undefined;
  return { host, running, opener: () => opener, starts: () => starts, last };
}

describe('MultiplayerHost starts a game from the scenario the lobby picked (#1988)', () => {
  it('a configure naming a scenario starts the game from it, and the lobby says which', async () => {
    const { host, opener, last } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    expect(opener()).toBe(1);
    expect((last('lobby') as SeatsLobby).scenario).toBeNull();

    await host.handleMessage('A', { type: 'configure', scenario: 'Second seat opens' });
    expect(last('error')).toBeUndefined();
    expect(opener()).toBe(2);
    expect((last('lobby') as SeatsLobby).scenario).toBe('Second seat opens');
  });

  it('a new game starts from the same scenario until the lobby picks the normal start again', async () => {
    const { host, opener } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'configure', scenario: 'Second seat opens' });
    await host.handleMessage('A', { type: 'restart' });
    expect(opener()).toBe(2);

    await host.handleMessage('A', { type: 'configure', scenario: null });
    expect(opener()).toBe(1);
  });

  it('refuses a scenario the game does not declare, and does not restart', async () => {
    const { host, starts, last } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    const before = starts();
    await host.handleMessage('A', { type: 'configure', scenario: 'Second seat open' });
    expect(last('error')?.message).toBe(
      'This game has no scenario named "Second seat open". Its scenarios are "Second seat opens"; pick one of those.',
    );
    expect(starts()).toBe(before);
  });

  it('offers no scenario on a table started from a --seed file, which fixes the board, and refuses one', async () => {
    const recorded = await executeOp(def, { playerCount: 2, seed: 'go' }, null, null, { type: 'start' });
    if (!recorded.success) throw new Error(recorded.error);
    const { host, last } = makeHost({ seedSnapshot: recorded.snapshot as GameStateSnapshot });
    await host.handleMessage('A', { type: 'hello' });
    expect((last('lobby') as SeatsLobby).scenarios).toEqual([]);
    await host.handleMessage('A', { type: 'configure', scenario: 'Second seat opens' });
    expect(last('error')?.message).toMatch(/--seed/);
  });
});

describe('MultiplayerHost keeps the scenarios of the rules it runs across a rules reload (#1988 review F1, F2)', () => {
  function editedRules(running: (definition: GameDefinitionLike) => MultiplayerHostOptions['executeOp'], scenarios: GameDefinitionLike['scenarios']) {
    const edited = { ...def, scenarios };
    const carried: Array<{ scenario?: boolean }> = [];
    return {
      carried,
      rules: {
        executeOp: running(edited),
        carry: (gameOptions: { playerCount: number }, snapshot: unknown, hostOptions: Parameters<typeof reloadTableRules>[3]) => {
          carried.push(hostOptions);
          return reloadTableRules(edited, gameOptions, snapshot as GameStateSnapshot, hostOptions);
        },
        scenarios: Object.keys(scenarios ?? {}),
      },
    };
  }

  it('lists and starts a scenario the edited rules add', async () => {
    const { host, running, last } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    const { rules } = editedRules(running, { ...def.scenarios, 'Added later': () => {} });
    await host.reloadRules(rules);
    expect((last('lobby') as SeatsLobby).scenarios).toEqual(['Second seat opens', 'Added later']);

    await host.handleMessage('A', { type: 'configure', scenario: 'Added later' });
    expect(last('error')).toBeUndefined();
    expect((last('lobby') as SeatsLobby).scenario).toBe('Added later');
  });

  it('tells the reload the game started from a scenario, and drops the scenario the edited rules remove', async () => {
    const { host, running, opener, last } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'configure', scenario: 'Second seat opens' });
    const { rules, carried } = editedRules(running, {});
    await host.reloadRules(rules);
    expect(carried.map((h) => h.scenario)).toEqual([true]);
    expect((last('lobby') as SeatsLobby).scenario).toBeNull();

    await host.handleMessage('A', { type: 'restart' });
    expect(last('error')).toBeUndefined();
    expect(opener()).toBe(1);
  });
});
