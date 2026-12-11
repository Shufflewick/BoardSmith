import { describe, it, expect } from 'vitest';
import { Game, Player, Action, actionStep, loop, type GameOptions } from '../../engine/index.js';
import { executeOp, type GameDefinitionLike, type GameOptionSelection } from '../../session/index.js';
import { selectDesignerGameOptions } from '../../session/game-option-selection.js';
import type { GameOptionDefinition } from '../../session/types.js';
import { MultiplayerHost, type HostOutbound } from './multiplayer-host.js';
import type { SeatsLobby } from './lobby.js';

class DifficultyGame extends Game<DifficultyGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerAction(Action.create('pass').execute(() => ({ success: true })));
    this.setFlow({
      root: loop({
        maxIterations: 1000,
        do: actionStep({ actions: ['pass'], player: (ctx) => ctx.game.getPlayer(1)! }),
      }),
    });
  }
}

const def = {
  gameClass: DifficultyGame,
  gameType: 'difficulty-game',
  minPlayers: 1,
  maxPlayers: 4,
} satisfies GameDefinitionLike;

const declaredGameOptions: Record<string, GameOptionDefinition> = {
  difficulty: {
    type: 'select',
    label: 'Difficulty',
    default: 'easy',
    choices: [
      { value: 'easy', label: 'Easy' },
      { value: 'hard', label: 'Hard' },
    ],
  },
  rounds: { type: 'number', label: 'Rounds', default: 3, min: 1, max: 10 },
  // A raw string "false" must not arrive JS-truthy.
  hardMode: { type: 'boolean', label: 'Hard mode', default: false },
  lootScale: { type: 'number', label: 'Loot scale', default: 1, designerOnly: true },
};

const declaredDefaults = selectDesignerGameOptions(
  declaredGameOptions,
  Object.fromEntries(Object.entries(declaredGameOptions).map(([id, def]) => [id, def.default])),
);

const presets = [
  {
    name: 'advanced',
    description: 'Advanced setup',
    options: { difficulty: 'hard', rounds: 7 },
    players: [{}, {}, {}],
  },
];

function makeHost(overrides: { baseGameOptions?: GameOptionSelection } = {}) {
  let startOptions: any = null;
  let startedKey: string | undefined;
  const sent: Array<{ clientId: string; msg: HostOutbound }> = [];
  const host = new MultiplayerHost({
    playerCount: 2,
    minPlayers: 1,
    maxPlayers: def.maxPlayers,
    makeSeed: () => 'go',
    baseGameOptions: overrides.baseGameOptions ?? declaredDefaults,
    declaredGameOptions,
    presets,
    executeOp: async (gameOptions, snap, pend, op, hostOptions) => {
      if (op.type === 'start') startOptions = gameOptions;
      const result = await executeOp(def, gameOptions, snap, pend, op, hostOptions);
      if (op.type === 'start' && result.success && 'snapshot' in result) {
        startedKey = (result.snapshot as { gameOptions?: { elementIdKey?: string } }).gameOptions?.elementIdKey;
      }
      return result;
    },
    send: (clientId, msg) => sent.push({ clientId, msg }),
  });
  const lastOfType = (clientId: string, type: HostOutbound['type']) =>
    [...sent].reverse().find((e) => e.clientId === clientId && e.msg.type === type)?.msg as
      | HostOutbound
      | undefined;
  return { host, getStartOptions: () => startOptions, getStartedKey: () => startedKey, sent, lastOfType };
}

describe('MultiplayerHost — gameOption/preset selection reaches the start op (D13/DEVHOST-01)', () => {
  it('the frozen default reaches the start op when nothing is selected (characterization)', async () => {
    const { host, getStartOptions } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    expect(getStartOptions().difficulty).toBe('easy');
  });

  it('a `configure` selection REPLACES the default in the (re)started op', async () => {
    const { host, getStartOptions } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'configure', gameOptions: { difficulty: 'hard' } });
    expect(getStartOptions().difficulty).toBe('hard');
  });

  it('a `configure` sets a designer-only option: the table setup is a designer tool (#687)', async () => {
    const { host, getStartOptions, lastOfType } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    expect(getStartOptions().lootScale).toBe(1);
    await host.handleMessage('A', { type: 'configure', gameOptions: { lootScale: 2 } });
    expect(lastOfType('A', 'error')).toBeUndefined();
    expect(getStartOptions().lootScale).toBe(2);
  });

  it('applying a preset by name sets EVERY option in its bundle', async () => {
    const { host, getStartOptions } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'configure', preset: 'advanced' });
    expect(getStartOptions().difficulty).toBe('hard');
    expect(getStartOptions().rounds).toBe(7);
  });

  it('rejects an UNDECLARED option key — the start op must not carry the bogus key', async () => {
    const { host, getStartOptions, lastOfType } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'configure', gameOptions: { notARealOption: 'x' } });
    const err = lastOfType('A', 'error');
    expect(err).toBeTruthy();
    expect((err as Extract<HostOutbound, { type: 'error' }>).message).toMatch(/notARealOption/);
    expect(getStartOptions().notARealOption).toBeUndefined();
    expect(getStartOptions().difficulty).toBe('easy');
  });

  it('rejects a configure playerCount above the game maxPlayers', async () => {
    const { host, getStartOptions, lastOfType } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    const startBefore = getStartOptions();
    await host.handleMessage('A', { type: 'configure', gameOptions: { playerCount: 6 } });
    const err = lastOfType('A', 'error');
    expect(err).toBeTruthy();
    expect((err as Extract<HostOutbound, { type: 'error' }>).message).toBe(
      'This game seats 1 to 4 players, so it cannot be dealt at 6. Choose a count from 1 to 4.',
    );
    expect(getStartOptions()).toBe(startBefore);
  });
});

describe('MultiplayerHost — adversarial: preset bundle, override precedence, restart persistence (Task 3)', () => {
  it('applying a preset sets EVERY option in its bundle AND its declared player count', async () => {
    const { host, getStartOptions } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'configure', preset: 'advanced' });
    const opts = getStartOptions();
    expect(opts.difficulty).toBe('hard');
    expect(opts.rounds).toBe(7);
    expect(opts.playerCount).toBe(3);
  });

  it('CR-01: a preset-applied player count keeps playerOptions/playerIsBot/playerConfigs SIZED to match — no length mismatch reaches the game constructor', async () => {
    const { host, getStartOptions, lastOfType } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'configure', preset: 'advanced' });
    expect(lastOfType('A', 'error')).toBeUndefined();
    const opts = getStartOptions();
    expect(opts.playerCount).toBe(3);
    expect((opts.playerOptions as unknown[]).length).toBe(3);
    expect((opts.playerIsBot as unknown[]).length).toBe(3);
    expect((opts.playerConfigs as unknown[]).length).toBe(3);
  });

  it('a `--game-option`-equivalent selection OVERRIDES the preset value for the same key', async () => {
    const { host, getStartOptions } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', {
      type: 'configure',
      preset: 'advanced',
      gameOptions: { rounds: 2 },
    });
    const opts = getStartOptions();
    expect(opts.difficulty).toBe('hard');
    expect(opts.rounds).toBe(2);
  });

  it('a selection PERSISTS across a subsequent restart (does not silently revert to `.default`)', async () => {
    const { host, getStartOptions } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'configure', gameOptions: { difficulty: 'hard' } });
    expect(getStartOptions().difficulty).toBe('hard');
    await host.handleMessage('A', { type: 'restart' });
    expect(getStartOptions().difficulty).toBe('hard');
  });
});

describe('MultiplayerHost — CR-02: configure values are coerced to their declared type before reaching the start op', () => {
  it('a `number` option arrives as a real number, not the wire string', async () => {
    const { host, getStartOptions } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'configure', gameOptions: { rounds: '5' } });
    const opts = getStartOptions();
    expect(opts.rounds).toBe(5);
    expect(typeof opts.rounds).toBe('number');
  });

  it('a `boolean` option string "false" arrives as boolean false, NOT JS-truthy', async () => {
    const { host, getStartOptions } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'configure', gameOptions: { hardMode: 'false' } });
    const opts = getStartOptions();
    expect(opts.hardMode).toBe(false);
    expect(typeof opts.hardMode).toBe('boolean');
  });

  it('a `boolean` option string "true" arrives as boolean true', async () => {
    const { host, getStartOptions } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'configure', gameOptions: { hardMode: 'true' } });
    expect(getStartOptions().hardMode).toBe(true);
  });

  it('an uncoercible `number` value is rejected with an actionable error naming the option + expected type', async () => {
    const { host, getStartOptions, lastOfType } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'configure', gameOptions: { rounds: 'not-a-number' } });
    const err = lastOfType('A', 'error') as Extract<HostOutbound, { type: 'error' }> | undefined;
    expect(err).toBeTruthy();
    expect(err?.message).toMatch(/"rounds"/);
    expect(err?.message).toMatch(/number/);
    expect(getStartOptions().rounds).toBe(3);
  });
});

describe('MultiplayerHost — a client cannot reach the seed or the element id key through configure (#447)', () => {
  it.each(['seed', 'elementIdKey'])('refuses %s by name and keeps the start op on the host\'s own seed', async (key) => {
    const { host, getStartOptions, lastOfType } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    const startBefore = getStartOptions();

    await host.handleMessage('A', { type: 'configure', gameOptions: { [key]: '0000000000000447' } });

    const err = lastOfType('A', 'error') as Extract<HostOutbound, { type: 'error' }> | undefined;
    expect(err?.message).toMatch(new RegExp(`"${key}"`));
    expect(getStartOptions()).toBe(startBefore);
    expect(getStartOptions().seed).toBe('go');
    expect(getStartOptions().elementIdKey).toBeUndefined();
  });

  it('never puts the started game\'s key in a game_state frame or any other frame', async () => {
    const { host, getStartedKey, sent } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'configure', gameOptions: { difficulty: 'hard' } });

    const key = getStartedKey();
    expect(key).toMatch(/^[0-9a-f]{16}$/);
    expect(sent.some((e) => e.msg.type === 'game_state')).toBe(true);
    for (const { msg } of sent) {
      expect(JSON.stringify(msg)).not.toContain(key);
    }
  });
});

describe('MultiplayerHost — every lobby message says which game options are applied (#541)', () => {
  const lobbyOf = (frame: HostOutbound | undefined) => frame as SeatsLobby | undefined;

  it('a selection made at startup (`--game-option`) is the one a lobby message carries, not the declared default', async () => {
    const baseGameOptions = selectDesignerGameOptions(declaredGameOptions, { ...declaredDefaults, difficulty: 'hard', rounds: 5 });
    const { host, lastOfType, getStartOptions } = makeHost({ baseGameOptions });
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'getLobby', requestId: 'q' });

    expect(getStartOptions().rounds).toBe(5);
    expect(lobbyOf(lastOfType('A', 'lobby'))?.gameOptions).toEqual({ difficulty: 'hard', rounds: 5, hardMode: false, lootScale: 1 });
  });

  it('an accepted `configure` is broadcast to every page, so a second page shows it too', async () => {
    const { host, lastOfType } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('B', { type: 'hello' });
    await host.handleMessage('A', { type: 'configure', gameOptions: { rounds: 2 } });

    expect(lobbyOf(lastOfType('B', 'lobby'))?.gameOptions).toMatchObject({ rounds: 2, difficulty: 'easy' });
  });
});

describe('MultiplayerHost — a deal from a seed names the game options it is dealt with (#1684)', () => {
  it('deals from the seed with the options it names, and a deal naming none keeps them', async () => {
    const { host, getStartOptions, lastOfType } = makeHost();
    await host.handleMessage('A', { type: 'hello' });

    await host.handleMessage('A', { type: 'restart', seed: 'tarry', gameOptions: { difficulty: 'hard', rounds: '7' } });
    expect(getStartOptions()).toMatchObject({ seed: 'tarry', difficulty: 'hard', rounds: 7 });
    expect((lastOfType('A', 'lobby') as { gameOptions: Record<string, unknown> }).gameOptions).toMatchObject({ difficulty: 'hard', rounds: 7 });

    await host.handleMessage('A', { type: 'restart', seed: 'plain' });
    expect(getStartOptions()).toMatchObject({ seed: 'plain', difficulty: 'hard', rounds: 7 });
  });

  it('refuses options the game does not admit, saying why, and leaves the game as it was', async () => {
    const { host, getStartOptions, lastOfType } = makeHost();
    await host.handleMessage('A', { type: 'hello' });

    await host.handleMessage('A', { type: 'restart', seed: 'tarry', playerCount: 3, gameOptions: { rounds: 11 } });

    expect(getStartOptions()).toMatchObject({ seed: 'go', rounds: 3, playerCount: 2 });
    expect((lastOfType('A', 'error') as { message: string }).message).toBe('Game option "rounds" must be between 1 and 10, got 11.');
  });
});

describe('MultiplayerHost — a loaded state plays its own game options (#1989 review F4)', () => {
  it('the table adopts the options the loaded state was saved with, so Table setup and the next New game match the game in play', async () => {
    const { host, getStartOptions, lastOfType } = makeHost();
    await host.handleMessage('A', { type: 'hello' });
    await host.handleMessage('A', { type: 'restart', seed: 'saved', gameOptions: { difficulty: 'hard', rounds: 7 } });
    await host.handleMessage('A', { type: 'server_request', requestId: 's', op: 'debug:save-state', payload: {} });
    const saved = (lastOfType('A', 'server_response') as Extract<HostOutbound, { type: 'server_response' }>).result.state;

    await host.handleMessage('A', { type: 'restart', seed: 'other', gameOptions: { difficulty: 'easy', rounds: 3 } });
    await host.handleMessage('A', { type: 'server_request', requestId: 'l', op: 'debug:load-state', payload: { state: saved } });
    expect((lastOfType('A', 'server_response') as Extract<HostOutbound, { type: 'server_response' }>).result).toEqual({ success: true });
    expect((lastOfType('A', 'lobby') as SeatsLobby).gameOptions).toMatchObject({ difficulty: 'hard', rounds: 7 });

    await host.handleMessage('A', { type: 'restart' });
    expect(getStartOptions()).toMatchObject({ difficulty: 'hard', rounds: 7 });
  });
});
