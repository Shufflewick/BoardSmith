import { describe, it, expect } from 'vitest';
import {
  GAME_BACKENDS,
  capabilityContradictions,
  isGameBackend,
  resolveCapabilities,
  type CapabilityInputs,
} from './capabilities.js';
import { Game, Player, type GameOptions } from '../engine/index.js';
import { DeployGame, FixedDeployGame, UntimedDeployGame, WatchDeployGame } from './testing/fixtures/timed-step-fixture.js';
import { withDeclaredGameOptions } from './game-option-selection.js';

class PlainGame extends Game<PlainGame, Player> {}

type TableDefinition = Extract<CapabilityInputs, { backend: 'table' | 'world' }>['definition'];

const tableDefinition = { gameClass: PlainGame, minPlayers: 2, maxPlayers: 4 };

const worldDefinition = { gameClass: PlainGame, world: { maxPlayers: 40 } };

const timedDefinition = { ...tableDefinition, gameClass: FixedDeployGame };

function capabilities(
  backend: CapabilityInputs['backend'],
  definition: CapabilityInputs['definition'],
  declared: CapabilityInputs['declared'] = {},
) {
  return resolveCapabilities({ backend, definition, declared } as CapabilityInputs);
}

describe('GAME_BACKENDS', () => {
  it('names the three backends the engine runs', () => {
    expect([...GAME_BACKENDS]).toEqual(['table', 'world', 'realtime']);
  });

  it('recognises only a declared backend name', () => {
    expect(isGameBackend('table')).toBe(true);
    expect(isGameBackend('world')).toBe(true);
    expect(isGameBackend('realtime')).toBe(true);
    expect(isGameBackend('tables')).toBe(false);
    expect(isGameBackend(undefined)).toBe(false);
  });
});

describe('resolveCapabilities — the table backend', () => {
  it('offers a table and no world', () => {
    const set = capabilities('table', tableDefinition);
    expect(set.table).toBe(true);
    expect(set.world).toBe(false);
  });

  it('offers undo and spectators, which a per-action snapshot pays for', () => {
    const set = capabilities('table', tableDefinition);
    expect(set.undo).toBe(true);
    expect(set.spectators).toBe(true);
  });

  it('offers bots exactly when the bundle compiles one', () => {
    expect(capabilities('table', tableDefinition).bots).toBe(false);
    expect(capabilities('table', { ...tableDefinition, bot: { objectives: [] } }).bots).toBe(true);
  });

  it('reads crossSessionState from the compiled definition, never from the config', () => {
    expect(capabilities('table', tableDefinition).crossSessionState).toBe(false);
    expect(
      capabilities('table', { ...tableDefinition, persistence: true }).crossSessionState,
    ).toBe(true);
  });

  it('offers timedSteps exactly when a step of the compiled flow is timed', () => {
    expect(capabilities('table', tableDefinition).timedSteps).toBe(false);
    expect(capabilities('table', { ...tableDefinition, gameClass: UntimedDeployGame }).timedSteps).toBe(false);
    expect(capabilities('table', timedDefinition).timedSteps).toBe(true);
  });
});

describe('resolveCapabilities — the world backend', () => {
  it('offers a world and no table', () => {
    const set = capabilities('world', worldDefinition);
    expect(set.world).toBe(true);
    expect(set.table).toBe(false);
  });

  it('offers no undo, no spectators, no bots and no timed steps', () => {
    const set = capabilities('world', worldDefinition);
    expect(set.undo).toBe(false);
    expect(set.spectators).toBe(false);
    expect(set.bots).toBe(false);
    expect(set.timedSteps).toBe(false);
  });

  it('implies crossSessionState from the backend', () => {
    expect(capabilities('world', worldDefinition).crossSessionState).toBe(true);
  });
});

describe('resolveCapabilities — the realtime backend', () => {
  it('offers only watching: no table, world, undo, bots, lasting state or timed steps', () => {
    expect(capabilities('realtime', { seats: { min: 1, max: 4 } })).toEqual({
      table: false, world: false, undo: false, spectators: true, bots: false, crossSessionState: false, timedSteps: false,
    });
  });

  it('offers bots exactly when the game defines botInput', () => {
    expect(capabilities('realtime', { seats: { min: 1, max: 4 }, botInput: () => null }).bots).toBe(true);
  });
});

describe('capabilityContradictions — the realtime backend', () => {
  const realtime = (seats: unknown, declared: CapabilityInputs['declared'] = {}) => capabilityContradictions({ backend: 'realtime', definition: { seats }, declared });

  it('is silent on a real-time game with a seat range', () => {
    expect(realtime({ min: 1, max: 4 })).toEqual([]);
  });

  it('refuses a seat range that holds no seat count, saying how to declare one', () => {
    expect(realtime(undefined)).toEqual([expect.stringContaining('declares no usable seat range. Declare it as whole numbers, e.g. `seats: { min: 1, max: 4 }`')]);
    expect(realtime({ min: 0, max: 2 })).toEqual(['realtimeGame.seats.min is 0, but a game needs at least one seat. Set it to 1 or more.']);
    expect(realtime({ min: 3, max: 2 })).toEqual([expect.stringContaining('realtimeGame.seats.min (3) is more than seats.max (2)')]);
  });

  it('refuses a botInput that is not a function, since a host would seat bots that cannot play', () => {
    expect(capabilityContradictions({ backend: 'realtime', definition: { seats: { min: 1, max: 2 }, botInput: { level: 3 } }, declared: {} })).toEqual([
      'realtimeGame.botInput is an object, but it must be a function, (state, { seat, random }) => input or null, or be left out for a game without bots.',
    ]);
  });

  it('refuses the turn and round policies a real-time game has nothing to apply to', () => {
    expect(realtime({ min: 1, max: 2 }, { idleAction: { name: 'pass' }, roundDeadline: {}, maxWatchSeconds: 5 })).toEqual(
      ['roundDeadline', 'idleAction', 'maxWatchSeconds'].map((key) => expect.stringContaining(`declares "${key}" on a game whose backend is "realtime"`)),
    );
  });
});

describe('capabilityContradictions', () => {
  const contradictions = (
    backend: 'table' | 'world',
    definition: TableDefinition,
    declared: CapabilityInputs['declared'] = {},
  ) => capabilityContradictions({ backend, definition, declared });

  it('is silent on a consistent table game', () => {
    expect(contradictions('table', tableDefinition)).toEqual([]);
    expect(
      contradictions('table', { ...tableDefinition, bot: {}, persistence: true }),
    ).toEqual([]);
  });

  it('is silent on a consistent world game', () => {
    expect(contradictions('world', worldDefinition)).toEqual([]);
  });

  it('refuses a world backend whose rules export no world', () => {
    const [message] = contradictions('world', { gameClass: PlainGame });
    expect(message).toContain('"backend": "world"');
    expect(message).toContain('gameDefinition');
  });

  it('refuses a table backend whose rules export a world', () => {
    const [message] = contradictions('table', { ...tableDefinition, world: { maxPlayers: 40 } });
    expect(message).toContain('"backend": "table"');
    expect(message).toContain('world');
  });

  it('refuses round policy on a world, which has no rounds', () => {
    for (const key of ['roundDeadline', 'idleAction'] as const) {
      const [message] = contradictions('world', worldDefinition, { [key]: {} });
      expect(message).toContain(`"${key}"`);
      expect(message).toContain('a world has no rounds');
    }
  });

  it('refuses a world whose rules declare persistence, for the same reason', () => {
    const [message] = contradictions('world', { ...worldDefinition, persistence: true });
    expect(message).toContain('persistence');
    expect(message).toContain('world backend already answers');
  });

  it('refuses a world bundle that ships a bot, naming the backend', () => {
    const [message] = contradictions('world', { ...worldDefinition, bot: {} });
    expect(message).toContain('bot');
    expect(message).toContain('world backend');
  });

  it('refuses a world that declares a table roster', () => {
    const [message] = contradictions('world', { ...worldDefinition, minPlayers: 2, maxPlayers: 40 });
    expect(message).toContain('minPlayers');
    expect(message).toContain('world.maxPlayers');
  });

  it('refuses a world whose world block declares no seats', () => {
    const [message] = contradictions('world', { gameClass: PlainGame, world: {} });
    expect(message).toContain('world.maxPlayers');
  });

  it('refuses a table that declares no seat range', () => {
    const [message] = contradictions('table', { gameClass: PlainGame });
    expect(message).toContain('minPlayers');
    expect(message).toContain('maxPlayers');
  });

  it('refuses a timed step without an idleAction, naming the step and the fix', () => {
    const [message] = contradictions('table', timedDefinition);
    expect(message).toContain("'deploy'");
    expect(message).toContain('timed: true');
    expect(message).toContain('"idleAction"');
    expect(message).toContain('boardsmith.json');
  });

  it('refuses it even when the game ships a bot: a bot is not how a timed step closes', () => {
    const [message] = contradictions('table', { ...timedDefinition, bot: {} });
    expect(message).toContain('"idleAction"');
    expect(message).toContain('not');
    expect(message).toMatch(/bot/);
  });

  it('is silent on a timed step whose game declares an idleAction', () => {
    expect(contradictions('table', timedDefinition, { idleAction: { name: 'commit' } })).toEqual([]);
  });
});

describe('watch time agrees with maxWatchSeconds (#1831)', () => {
  const watching = { ...tableDefinition, gameClass: WatchDeployGame };
  const idleAction = { name: 'commit' };
  const contradictions = (definition: TableDefinition, maxWatchSeconds?: number) =>
    capabilityContradictions({ backend: 'table', definition, declared: { idleAction, maxWatchSeconds } });

  it('refuses a step that reports watch time when boardsmith.json declares no maxWatchSeconds, naming the step', () => {
    const [message] = contradictions(watching);
    expect(message).toContain("'deploy'");
    expect(message).toContain('watchSeconds');
    expect(message).toContain('"maxWatchSeconds"');
  });

  it('refuses a maxWatchSeconds no step can use', () => {
    const [message] = contradictions(timedDefinition, 120);
    expect(message).toContain('"maxWatchSeconds"');
    expect(message).toContain('no step');
  });

  it('is silent when a watching step and maxWatchSeconds come together, or neither is there', () => {
    expect(contradictions(watching, 123)).toEqual([]);
    expect(contradictions(timedDefinition)).toEqual([]);
  });
});

class OptionTimedGame extends DeployGame {
  constructor(options: GameOptions & { blitz?: boolean; pace?: string; minutes?: number; teams?: boolean }) {
    if (options.teams === true && options.playerCount === 3) throw new Error('teams need an even seat count');
    const timed = options.blitz === true || options.pace === 'rapid' || options.minutes === 5;
    super(options, timed);
  }
}

function optionTimedDefinition(gameOptions: unknown[]) {
  return withDeclaredGameOptions({ ...tableDefinition, gameClass: OptionTimedGame }, gameOptions);
}

const blitz = (defaultValue: boolean) => ({ id: 'blitz', type: 'boolean', label: 'Blitz', default: defaultValue });
const pace = {
  id: 'pace',
  type: 'select',
  label: 'Pace',
  default: 'calm',
  choices: [{ value: 'calm', label: 'Calm' }, { value: 'rapid', label: 'Rapid' }],
};

describe('timed steps that depend on game options (#812)', () => {
  it('builds the game with its declared defaults: a blitz that defaults on is timed', () => {
    const definition = optionTimedDefinition([blitz(true)]);
    expect(capabilities('table', definition).timedSteps).toBe(true);
    const [message] = capabilityContradictions({ backend: 'table', definition, declared: {} });
    expect(message).toContain("'deploy'");
    expect(message).toContain('default game options');
  });

  it('finds a timer that only a non-default select choice turns on, naming that choice', () => {
    const definition = optionTimedDefinition([blitz(false), pace]);
    expect(capabilities('table', definition).timedSteps).toBe(true);
    const [message] = capabilityContradictions({ backend: 'table', definition, declared: {} });
    expect(message).toContain('"idleAction"');
    expect(message).toContain('pace: "rapid"');
    expect(capabilities('table', optionTimedDefinition([])).timedSteps).toBe(false);
  });

  it('refuses, by name, a game with more option combinations than it will build', () => {
    // 2 to the 7th combinations at each of 3 seat counts is 384 builds.
    const many = Array.from({ length: 7 }, (_, i) => ({ ...blitz(false), id: `flag${i}` }));
    const definition = optionTimedDefinition(many);
    const [message] = capabilityContradictions({ backend: 'table', definition, declared: {} });
    expect(message).toContain('384');
    expect(message).toContain('256');
    expect(message).toContain('timed: true');
    expect(() => capabilities('table', definition)).toThrow(/384/);
  });

  it('needs no search when the default options already have a timed step', () => {
    const many = Array.from({ length: 7 }, (_, i) => ({ ...blitz(false), id: `flag${i}` }));
    const definition = optionTimedDefinition([blitz(true), ...many]);
    expect(capabilities('table', definition).timedSteps).toBe(true);
    expect(capabilityContradictions({ backend: 'table', definition, declared: { idleAction: { name: 'commit' } } })).toEqual([]);
  });

  it('stops at the first timed build when no maxWatchSeconds asks for a watching step (#1831)', () => {
    const definition = optionTimedDefinition([blitz(true), { ...blitz(false), id: 'teams' }]);
    expect(capabilityContradictions({ backend: 'table', definition, declared: { idleAction: { name: 'commit' } } })).toEqual([]);
  });

  it('names the seat count and options of a combination whose constructor throws', () => {
    const definition = optionTimedDefinition([{ ...blitz(false), id: 'teams' }]);
    expect(() => capabilityContradictions({ backend: 'table', definition, declared: {} })).toThrow(
      'Constructing this game at 3 players with game options teams: true threw: teams need an even seat count',
    );
  });

  it('leaves designer-only and number options at their defaults, unsearched', () => {
    const designerBlitz = { ...blitz(false), designerOnly: true };
    const minutes = { id: 'minutes', type: 'number', label: 'Minutes', default: 10 };
    expect(capabilities('table', optionTimedDefinition([designerBlitz, minutes])).timedSteps).toBe(false);
    expect(capabilities('table', optionTimedDefinition([{ ...designerBlitz, default: true }])).timedSteps).toBe(true);
  });
});

describe('the game is built with the colours boardsmith.json declares (#1552)', () => {
  const palette = ['#E74C3C', '#3498DB', '#27AE60', '#E67E22'];
  class PaletteGame extends Game<PaletteGame, Player> {
    constructor(options: GameOptions) {
      super(options);
      for (const p of this.players) if (!palette.includes(p.color!)) throw new Error(`Player colour ${p.color} is not in the palette`);
    }
  }
  const declared = { colorPalette: palette.map((hex, i) => ({ id: `c${i}`, hex, label: `Colour ${i}` })) };

  it('builds every seat count with the palette, so a game that refuses another colour agrees', () => {
    const definition = { gameClass: PaletteGame, minPlayers: 2, maxPlayers: 4 };
    expect(capabilityContradictions({ backend: 'table', definition, declared })).toEqual([]);
    expect(capabilities('table', definition, declared).timedSteps).toBe(false);
  });
});

describe('a table seat range must hold a seat count (#1303)', () => {
  const contradictions = (backend: 'table' | 'world', definition: TableDefinition) =>
    capabilityContradictions({ backend, definition, declared: {} });

  it('refuses a minPlayers above maxPlayers, and one below a single seat, naming both numbers', () => {
    expect(contradictions('table', { ...tableDefinition, minPlayers: 4, maxPlayers: 2 })).toEqual([
      'minPlayers (4) is more than maxPlayers (2), so there is no seat count to build this game at. ' +
        'Set minPlayers to at most maxPlayers in your gameDefinition (src/rules/index.ts).',
    ]);
    expect(contradictions('table', { ...tableDefinition, minPlayers: 0, maxPlayers: 2 })).toEqual([
      'minPlayers is 0, but a table needs at least one seat. Set minPlayers to 1 or more in your gameDefinition (src/rules/index.ts).',
    ]);
  });

  it('refuses a seat range too wide to build each seat count, rather than building it', () => {
    const [message] = contradictions('table', { ...tableDefinition, minPlayers: 2, maxPlayers: 1000 });
    expect(message).toMatch(/^This game would have to be built 999 times to find every step declared timed: true/);
  });

  it('does not tell a game too wide to build at all to time a step with its default options, which builds nothing either', () => {
    const [message] = contradictions('table', { ...timedDefinition, minPlayers: 2, maxPlayers: 1000 });
    expect(message).not.toMatch(/time a step with its default options/);
  });
});
