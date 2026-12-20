import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import type { GameDefinition } from '../../session/index.js';
import { createColorOption } from '../../session/colors.js';
import { Game, Player, PLATFORM_PROTOCOL_VERSION, type GameOptions } from '../../engine/index.js';
import { buildOutputDir, deriveManifest, readBackend, resolveUiBuild, type ManifestRules } from './build.js';
import { fixedDeployDefinition, watchDeployDefinition } from '../../session/testing/fixtures/timed-step-fixture.js';
import { leaveNothing } from '../../world/departure.test-helper.js';
import { ENGINE_CONTRACT } from '../../contract/index.js';

// Links the files this check reads, so `vitest run --changed` runs it when only one changes; nothing loads (#1504).
import.meta.glob('/src/cli/commands/{dev,evolve-bot-weights,simulate,validate}.ts');

const __dirname = dirname(fileURLToPath(import.meta.url));

function makeGameDefinition(minPlayers: number, maxPlayers: number): GameDefinition {
  return {
    gameClass: class FixtureGame extends Game<FixtureGame, Player> {},
    gameType: 'fixture',
    minPlayers,
    maxPlayers,
  };
}

function makeWorldDefinition(maxPlayers = 40): GameDefinition {
  return {
    gameClass: class FixtureWorld extends Game<FixtureWorld, Player> {},
    gameType: 'fixture-world',
    world: { maxPlayers, actions: [leaveNothing], view: () => [], vacate: 'leave' },
  };
}

const PKG = { name: 'fixture', version: '1.0.0' };

// The build reads the backend before it loads the rules, then derives the manifest from both.
function manifestOf(
  config: Record<string, unknown>,
  pkg: Record<string, unknown>,
  definition: GameDefinition | ManifestRules['definition'],
  engineRevision: number,
  artifacts: { tableUi: boolean; worldUi: boolean },
): Record<string, unknown> {
  return deriveManifest(config, pkg, { backend: readBackend(config), definition } as ManifestRules, engineRevision, artifacts);
}

function derive(
  config: Record<string, unknown>,
  gameDefinition: GameDefinition = makeGameDefinition(2, 4),
): Record<string, unknown> {
  return manifestOf(
    { backend: 'table', ...config },
    PKG,
    gameDefinition,
    7,
    { tableUi: true, worldUi: false },
  );
}

describe('deriveManifest', () => {
  it('builds the game once per seat count to find its timed steps (#818)', () => {
    const builtAt: number[] = [];
    class CountedGame extends Game<CountedGame, Player> {
      constructor(options: GameOptions) {
        super(options);
        builtAt.push(options.playerCount);
      }
    }
    derive({}, { ...makeGameDefinition(2, 4), gameClass: CountedGame });
    expect(builtAt).toEqual([2, 3, 4]);
  });

  it('derives playerCount from gameDefinition.minPlayers/maxPlayers', () => {
    const manifest = derive({ name: 'fixture', displayName: 'Fixture Game' });

    expect(manifest.playerCount).toEqual({ min: 2, max: 4 });
  });

  it('carries the round-policy blocks through the config spread untouched', () => {
    // The platform reads these straight from manifest.json, so the spread is their whole transport.
    const config = {
      name: 'fixture',
      idleAction: { name: 'pass' },
      roundDeadline: { defaultHours: 24, minHours: 6, maxHours: 72, mindingSafe: true },
    };

    const manifest = derive(config);

    expect(manifest.idleAction).toEqual({ name: 'pass' });
    expect(manifest.roundDeadline).toEqual(config.roundDeadline);
  });

  it('resolves the capability set, and does NOT leave the fields it was resolved from beside it', () => {
    const manifest = derive(
      { name: 'fixture' },
      { ...makeGameDefinition(2, 4), persistence: true },
    );

    expect(manifest.backend).toBe('table');
    expect(manifest.capabilities).toEqual({
      table: true,
      world: false,
      undo: true,
      spectators: true,
      bots: false,
      crossSessionState: true,
      timedSteps: false,
    });
    expect(manifest.persistence).toBeUndefined();
    expect(manifest.bot).toBeUndefined();
  });

  it('publishes boardsmith.json\'s game options without the designer-only ones, which no player may see (#701)', () => {
    const lobbyOption = { id: 'rounds', type: 'number', label: 'Rounds', default: 3 };
    const knob = { id: 'lootScale', type: 'number', label: 'Loot', default: 1, designerOnly: true };
    expect(derive({ name: 'fixture', gameOptions: [lobbyOption, knob] }).gameOptions).toEqual([lobbyOption]);
    expect(derive({ name: 'fixture', gameOptions: [knob] }).gameOptions).toEqual([]);
    expect(derive({ name: 'fixture' })).not.toHaveProperty('gameOptions');
  });

  it('refuses a boardsmith.json game options list it could not publish, naming the problem (#701)', () => {
    expect(() => derive({ name: 'fixture', gameOptions: [{ id: 'rounds', type: 'number', label: 'Rounds' }] })).toThrow(
      /"rounds" with no default/,
    );
  });

  it('publishes the player options the gameDefinition declares beside boardsmith.json\'s, without colour (#992)', () => {
    const botLevel = {
      id: 'botLevel',
      type: 'select',
      label: 'Difficulty',
      default: 'easy',
      choices: [{ value: 'easy', label: 'Easy' }],
    };
    const role = { type: 'exclusive' as const, label: 'Sheriff', default: 'last', choices: [{ value: 'd', label: 'D' }] };
    const gameDefinition: GameDefinition = {
      ...makeGameDefinition(2, 4),
      playerOptions: { role, color: createColorOption() },
    };
    expect(derive({ name: 'fixture', playerOptions: [botLevel] }, gameDefinition).playerOptions).toEqual([
      { id: 'role', ...role },
      botLevel,
    ]);
    expect(derive({ name: 'fixture' })).not.toHaveProperty('playerOptions');
  });

  it('refuses a player option the gameDefinition and boardsmith.json declare differently (#992)', () => {
    const select = { type: 'select' as const, label: 'Side', default: 'a', choices: [{ value: 'a', label: 'A' }] };
    const gameDefinition: GameDefinition = { ...makeGameDefinition(2, 4), playerOptions: { side: select } };
    expect(() =>
      derive({ name: 'fixture', playerOptions: [{ id: 'side', ...select, label: 'Team' }] }, gameDefinition),
    ).toThrow(/player option "side"/);
  });

  it.each([
    ['an exclusive option with no choices', { type: 'exclusive', label: 'Sheriff', default: 'last' }, /"choices"/],
    ['a select with plain string choices', { type: 'select', label: 'Side', default: 'a', choices: ['a', 'b'] }, /"choices"/],
    ['a select with no default', { type: 'select', label: 'Side', choices: [{ value: 'a', label: 'A' }] }, /"default"/],
    ['a text option', { type: 'text', label: 'Name' }, /type "text"/],
  ])('refuses to publish %s, which the platform cannot carry (#992)', (_, option, problem) => {
    // Types cannot express these shapes, so they come from untyped boardsmith.json.
    const config = { name: 'fixture', playerOptions: [{ id: 'odd', ...option }] };
    expect(() => derive(config)).toThrow(/Player option "odd"/);
    expect(() => derive(config)).toThrow(problem);
  });

  it('leaves the "agents" role mapping out of the manifest: it says how the game is built, not what is published (#454)', () => {
    const manifest = derive({ name: 'fixture', agents: { judgement: 'senior' } });

    expect(manifest.agents).toBeUndefined();
  });

  it('leaves the publish bookkeeping ("platforms" ids and the "publisher" slug) out of the manifest (#706)', () => {
    const manifest = derive({
      name: 'fixture',
      displayName: 'Fixture',
      publisher: 'acme',
      platforms: { dev: { gameId: 'g1', publisherId: 'p1' } },
    });

    expect(manifest).not.toHaveProperty('platforms');
    expect(manifest).not.toHaveProperty('publisher');
    expect(manifest).toMatchObject({ name: 'fixture', displayName: 'Fixture' });
  });

  it('stamps capabilities.timedSteps from the compiled flow', () => {
    const timed = fixedDeployDefinition as GameDefinition;
    expect(derive({ name: 'fixture', idleAction: { name: 'commit' } }, timed).capabilities).toMatchObject({
      timedSteps: true,
    });
    expect(derive({ name: 'fixture' }).capabilities).toMatchObject({ timedSteps: false });
  });

  it('carries the declared default time per turn and refuses one outside the host\'s set (#1830)', () => {
    expect(derive({ name: 'fixture', defaultTimePerTurn: '24h' }).defaultTimePerTurn).toBe('24h');
    expect(() => derive({ name: 'fixture', defaultTimePerTurn: '3m' })).toThrow(/"defaultTimePerTurn".*"3m"/s);
  });

  it('carries the declared maxWatchSeconds and refuses one past the ceiling (#1831)', () => {
    const watching = watchDeployDefinition as GameDefinition;
    expect(derive({ name: 'fixture', idleAction: { name: 'commit' }, maxWatchSeconds: 123 }, watching).maxWatchSeconds).toBe(123);
    expect(() => derive({ name: 'fixture', idleAction: { name: 'commit' }, maxWatchSeconds: 301 }, watching)).toThrow(/"maxWatchSeconds".*301/s);
  });

  it('carries firstTurnTip from boardsmith.json or gameDefinition, and refuses disagreement or invalid shapes (#2024)', () => {
    const tip = 'Place one stone on any empty hex to start connecting your sides.';
    expect(derive({ name: 'fixture', firstTurnTip: tip }).firstTurnTip).toBe(tip);
    expect(derive({ name: 'fixture' }, { ...makeGameDefinition(2, 4), firstTurnTip: tip }).firstTurnTip).toBe(tip);
    expect(derive({ name: 'fixture', firstTurnTip: `  ${tip}  ` }, { ...makeGameDefinition(2, 4), firstTurnTip: tip }).firstTurnTip).toBe(tip);
    expect(derive({ name: 'fixture' })).not.toHaveProperty('firstTurnTip');
    expect(() => derive({ name: 'fixture', firstTurnTip: '' })).toThrow(/"firstTurnTip"/);
    expect(() => derive({ name: 'fixture', firstTurnTip: 'Line 1\nLine 2' })).toThrow(/"firstTurnTip"/);
    expect(() => derive(
      { name: 'fixture', firstTurnTip: 'Tip from config.' },
      { ...makeGameDefinition(2, 4), firstTurnTip: 'Tip from definition.' },
    )).toThrow(/firstTurnTip/);
  });

  it('refuses a timed game that declares no idleAction, naming the step', () => {
    const timed = fixedDeployDefinition as GameDefinition;
    expect(() => derive({ name: 'fixture' }, timed)).toThrow(/'deploy'.*"idleAction"/s);
  });

  it('refuses a manifest that declares no backend, naming both answers', () => {
    expect(() =>
      manifestOf(
        { name: 'fixture' },
        PKG,
        makeGameDefinition(2, 4),
        7,
        { tableUi: true, worldUi: false },
      ),
    ).toThrow(/"backend".*"table".*"world"/s);
  });

  it('refuses a backend name it does not run', () => {
    expect(() => derive({ name: 'fixture', backend: 'tables' })).toThrow(/"backend"/);
  });

  it('refuses a declaration the compiled rules contradict', () => {
    expect(() => derive({ name: 'fixture' }, makeWorldDefinition())).toThrow(/"backend": "table"/);
    expect(() =>
      manifestOf(
        { name: 'fixture', backend: 'world' },
        PKG,
        makeGameDefinition(2, 4),
        7,
        { tableUi: true, worldUi: false },
      ),
    ).toThrow(/"backend": "world"/);
  });

  it('refuses a stale config playerCount, which only the gameDefinition declares (PROC-02)', () => {
    expect(() => derive({ name: 'fixture', playerCount: { min: 9, max: 9 } }))
      .toThrow(/Unknown key 'playerCount'.*gameDefinition/);
  });

  it('refuses a key boardsmith.json does not carry, in the words validate uses, so it never reaches the manifest (#1829)', () => {
    expect(() => derive({ name: 'fixture', asyncPlay: true })).toThrow(/Unknown key 'asyncPlay'/);
    expect(() => derive({ name: 'fixture', gameOption: [] })).toThrow(/did you mean 'gameOptions'/);
    expect(() =>
      manifestOf(
        { name: 'fixture', backend: 'world', joinInProgress: false },
        PKG,
        makeWorldDefinition(),
        7,
        { tableUi: false, worldUi: true },
      ),
    ).toThrow(/Unknown key 'joinInProgress'/);
  });

  it('preserves buildTime/engineRevision and other passthrough config keys', () => {
    const config = {
      name: 'fixture',
      backend: 'table',
      displayName: 'Fixture Game',
      description: 'A test game',
    };
    const gameDefinition = makeGameDefinition(1, 8);

    const manifest = manifestOf(config, { version: '2.0.0' }, gameDefinition, 7, { tableUi: true, worldUi: false });

    expect(manifest.name).toBe('fixture');
    expect(manifest.displayName).toBe('Fixture Game');
    expect(manifest.description).toBe('A test game');
    expect(manifest.version).toBe('2.0.0');
    expect(manifest.engineRevision).toBe(7);
    expect(typeof manifest.buildTime).toBe('string');
    expect(() => new Date(manifest.buildTime as string).toISOString()).not.toThrow();
  });

  it('stamps the platform protocol version and no real-time protocol on a table and a world manifest (#1946, #1999)', () => {
    const table = derive({ name: 'fixture' });
    expect(table.platformProtocol).toBe(PLATFORM_PROTOCOL_VERSION);
    expect(table).not.toHaveProperty('realtimeProtocol');
    const world = manifestOf({ name: 'fixture', backend: 'world' }, PKG, makeWorldDefinition(), 7, { tableUi: false, worldUi: true });
    expect(world.platformProtocol).toBe(PLATFORM_PROTOCOL_VERSION);
    expect(world).not.toHaveProperty('realtimeProtocol');
  });

  it('marks a table and a world manifest as keeping no module-level state, which every rules bundle is built to (#2016)', () => {
    expect(derive({ name: 'fixture' }).moduleState).toBe('none');
    const world = manifestOf({ name: 'fixture', backend: 'world' }, PKG, makeWorldDefinition(), 7, { tableUi: false, worldUi: true });
    expect(world.moduleState).toBe('none');
  });

  it.each(['engineRevision', 'platformProtocol', 'realtimeProtocol', 'moduleState'])('refuses a %s in boardsmith.json, which only the building BoardSmith stamps', (key) => {
    expect(() => derive({ name: 'fixture', [key]: 99 }, makeGameDefinition(2, 2)))
      .toThrow(new RegExp(`Unknown key '${key}'`));
  });

  it('passes the taxonomy fields (audience/tags/playtime/cooperative) through to the manifest', () => {
    const config = {
      name: 'fixture',
      audience: 'casual',
      tags: ['abstract', 'classic'],
      playtime: { min: 15, max: 30 },
      cooperative: false,
    };

    const manifest = derive(config);

    expect(manifest.audience).toBe('casual');
    expect(manifest.tags).toEqual(['abstract', 'classic']);
    expect(manifest.playtime).toEqual({ min: 15, max: 30 });
    expect(manifest.cooperative).toBe(false);
  });

  it('throws an actionable error when a TABLE game lacks minPlayers/maxPlayers', () => {
    const gameDefinition = { gameType: 'fixture' } as unknown as GameDefinition;

    expect(() => derive({ name: 'fixture' }, gameDefinition))
      .toThrow(/minPlayers\/maxPlayers.*src\/rules\/index\.ts/s);
  });
});

describe('deriveManifest — a world-only bundle', () => {
  const worldConfig = { name: 'fixture', displayName: 'Fixture', backend: 'world' };

  const deriveWorld = (
    config: Record<string, unknown> = worldConfig,
    definition: GameDefinition = makeWorldDefinition(),
    artifacts = { tableUi: false, worldUi: true },
  ) => manifestOf(config, PKG, definition, 7, artifacts);

  it('omits playerCount entirely rather than inventing a seat range', () => {
    expect(deriveWorld()).not.toHaveProperty('playerCount');
  });

  it('resolves the world backend\'s implied capability set', () => {
    expect(deriveWorld().capabilities).toEqual({
      table: false,
      world: true,
      undo: false,
      spectators: false,
      bots: false,
      crossSessionState: true,
      timedSteps: false,
    });
  });

  it('derives world.maxPlayers from the compiled rules, the number the runtime enforces', () => {
    expect(deriveWorld(worldConfig, makeWorldDefinition(200)).world).toEqual({
      maxPlayers: 200,
      stateVersion: 0,
      formatHash: ENGINE_CONTRACT.formatHash,
    });
  });

  it('derives world.stateVersion from the compiled rules', () => {
    const definition = { ...makeWorldDefinition(12), world: { ...makeWorldDefinition(12).world!, stateVersion: 3 } };
    expect(deriveWorld(worldConfig, definition as GameDefinition).world).toEqual({
      maxPlayers: 12,
      stateVersion: 3,
      formatHash: ENGINE_CONTRACT.formatHash,
    });
  });

  it('a world that declares none is version 0, written down rather than implied', () => {
    const explicit = { ...makeWorldDefinition(12), world: { ...makeWorldDefinition(12).world!, stateVersion: 0 } };
    expect(deriveWorld(worldConfig, makeWorldDefinition(12)).world).toEqual(
      deriveWorld(worldConfig, explicit as GameDefinition).world,
    );
    expect(deriveWorld(worldConfig, makeWorldDefinition(12)).world).toEqual({
      maxPlayers: 12,
      stateVersion: 0,
      formatHash: ENGINE_CONTRACT.formatHash,
    });
  });

  it('declares the stored partition format of the engine it bundles, so a host can refuse a format change before it loads the bundle (#1964)', () => {
    expect(deriveWorld().world).toHaveProperty('formatHash', ENGINE_CONTRACT.formatHash);
  });

  it('names the version a declared migration reads, so a platform can decide from the manifest', () => {
    const world = { ...makeWorldDefinition(12).world!, stateVersion: 2, migration: { from: 1, partition: () => {} } };
    expect(deriveWorld(worldConfig, { ...makeWorldDefinition(12), world } as GameDefinition).world).toEqual({
      maxPlayers: 12,
      stateVersion: 2,
      migratesFrom: 1,
      formatHash: ENGINE_CONTRACT.formatHash,
    });
  });

  it('names the fixtures a host may start a new world from, so it can check a name before it builds anything (#1825)', () => {
    const fixture = () => ({});
    const world = { ...makeWorldDefinition(12).world!, fixtures: { allied: fixture, besieged: fixture } };
    expect(deriveWorld(worldConfig, { ...makeWorldDefinition(12), world } as GameDefinition).world).toEqual({
      maxPlayers: 12,
      stateVersion: 0,
      fixtures: ['allied', 'besieged'],
      formatHash: ENGINE_CONTRACT.formatHash,
    });
    expect(deriveWorld(worldConfig, makeWorldDefinition(12)).world).not.toHaveProperty('fixtures');
  });

  it('leaves the field off entirely for a bundle that declares no migration', () => {
    expect(deriveWorld(worldConfig, makeWorldDefinition(12)).world).not.toHaveProperty(
      'migratesFrom',
    );
  });

  it.each([-1, 1.5, Number.NaN, '1', null])(
    'refuses %p as a stateVersion, naming what a usable one is',
    (bad) => {
      const definition = {
        ...makeWorldDefinition(12),
        world: { ...makeWorldDefinition(12).world!, stateVersion: bad as number },
      };
      expect(() => deriveWorld(worldConfig, definition as GameDefinition)).toThrow(/stateVersion/);
    },
  );

  it('refuses a world whose rules still declare a table roster', () => {
    const withRoster = { ...makeWorldDefinition(), minPlayers: 2, maxPlayers: 40 };
    expect(() => deriveWorld(worldConfig, withRoster)).toThrow(/minPlayers/);
  });
});

describe('deriveManifest - the game version', () => {
  it('takes the version from package.json', () => {
    const manifest = manifestOf(
      { name: 'fixture', backend: 'table' },
      { name: 'fixture', version: '1.1.12' },
      makeGameDefinition(2, 2),
      7,
      { tableUi: true, worldUi: false },
    );

    expect(manifest.version).toBe('1.1.12');
  });

  it('fails the build, naming the file and key, when package.json states no version', () => {
    expect(() =>
      manifestOf(
        { name: 'fixture', backend: 'table' },
        { name: 'fixture' },
        makeGameDefinition(2, 2),
        7,
        { tableUi: true, worldUi: false },
      ),
    ).toThrow(/package\.json.*"version"/s);
  });

  it('never emits the old 1.0.0 default for a game that states no version', () => {
    let manifest: Record<string, unknown> | undefined;
    try {
      manifest = manifestOf(
        { name: 'fixture', backend: 'table' },
        { name: 'fixture' },
        makeGameDefinition(2, 2),
        7,
        { tableUi: true, worldUi: false },
      );
    } catch {
      manifest = undefined;
    }
    expect(manifest).toBeUndefined();
  });

  it('rejects an empty version string rather than labelling the bundle with nothing', () => {
    expect(() =>
      manifestOf(
        { name: 'fixture', backend: 'table' },
        { name: 'fixture', version: '  ' },
        makeGameDefinition(2, 2),
        7,
        { tableUi: true, worldUi: false },
      ),
    ).toThrow(/package\.json.*"version"/s);
  });

  it('refuses a boardsmith.json that declares a version of its own, even a matching one', () => {
    expect(() =>
      manifestOf(
        { name: 'fixture', backend: 'table', version: '1.1.12' },
        { name: 'fixture', version: '1.1.12' },
        makeGameDefinition(2, 2),
        7,
        { tableUi: true, worldUi: false },
      ),
    ).toThrow(/boardsmith\.json.*"version".*package\.json/s);
  });
});

describe('command build directories (WR-02, #391)', () => {
  const madeBy = {
    build: 'withCommandBuildDir',
    dev: 'makeCommandBuildDir',
    simulate: 'withCommandBuildDir',
    validate: 'withCommandBuildDir',
    'evolve-bot-weights': 'withCommandBuildDir',
  } as const;
  for (const [command, maker] of Object.entries(madeBy)) {
    const src = readFileSync(join(__dirname, `${command}.ts`), 'utf-8');

    it(`${command} builds into its own subdirectory of .boardsmith`, () => {
      expect(src).toContain(`${maker}(cwd, '${command}'`);
      expect(src).not.toMatch(/join\(cwd, '\.boardsmith'\)/);
    });

    it(`${command} only removes its own build directory`, () => {
      const rmTargets = [...src.matchAll(/rmSync\(([^,)]+)/g)].map((m) => m[1].trim());
      const extra: Record<string, string> = { build: 'outDir', validate: 'scratch' };
      const own = ['tempDir', 'viteCacheDir', ...(extra[command] ? [extra[command]] : [])];
      expect(rmTargets.filter((target) => !own.includes(target))).toEqual([]);
    });
  }
});

describe('deriveManifest — the world surface', () => {
  const worldConfig = { name: 'fixture', displayName: 'Fixture', backend: 'world' };
  const worldDef = makeWorldDefinition();

  const derive = (worldUi: boolean) =>
    manifestOf(worldConfig, PKG, worldDef, 7, {
      tableUi: false,
      worldUi,
    });

  it('emits the world block with its seat count and NO ui flag', () => {
    expect(derive(true).world).toEqual({ maxPlayers: 40, stateVersion: 0, formatHash: ENGINE_CONTRACT.formatHash });
  });

  it('refuses a world backend that built no world surface, rather than recording its absence', () => {
    expect(() => derive(false)).toThrow(/world\.html/);
  });

  it('leaves a game that is not a world with no world block at all', () => {
    const manifest = manifestOf(
      { name: 'fixture', backend: 'table' },
      PKG,
      makeGameDefinition(2, 4),
      7,
      { tableUi: true, worldUi: false },
    );
    expect(manifest.world).toBeUndefined();
    expect(JSON.stringify(manifest)).not.toContain('formatHash');
  });

  it('refuses a world UI in a bundle whose backend is a table, rather than shipping dead bytes', () => {
    expect(() =>
      manifestOf(
        { name: 'fixture', backend: 'table' },
        PKG,
        makeGameDefinition(2, 4),
        7,
        { tableUi: true, worldUi: true },
      ),
    ).toThrow(/world\.html/);
  });

  it('refuses a table backend that built no table surface', () => {
    expect(() =>
      manifestOf(
        { name: 'fixture', backend: 'table' },
        PKG,
        makeGameDefinition(2, 4),
        7,
        { tableUi: false, worldUi: false },
      ),
    ).toThrow(/index\.html/);
  });
});


describe('resolveUiBuild — which surfaces a project has (#168)', () => {
  it('leaves a table game on Vite\'s own default input, unchanged', () => {
    expect(resolveUiBuild('/game', true, false)).toEqual({ surfaces: '' });
  });

  it('names both entries for a game that has a table and a world', () => {
    expect(resolveUiBuild('/game', true, true)).toEqual({
      surfaces: 'table and world',
      input: { index: join('/game', 'index.html'), world: join('/game', 'world.html') },
    });
  });

  it('names only world.html for a world with no table half', () => {
    expect(resolveUiBuild('/game', false, true)).toEqual({
      surfaces: 'world',
      input: { world: join('/game', 'world.html') },
    });
  });
});

describe('buildOutputDir', () => {
  // On Windows an absolute POSIX path resolves onto the current drive, as C:\tmp\out.
  it('honours an absolute --out-dir', () => {
    expect(buildOutputDir('/game', '/tmp/out')).toBe(resolve('/tmp/out'));
  });

  it('resolves a relative --out-dir against the project root', () => {
    expect(buildOutputDir('/game', 'build/web')).toBe(resolve('/game/build/web'));
  });

  it('defaults to dist under the project root', () => {
    expect(buildOutputDir('/game', undefined)).toBe(resolve('/game/dist'));
  });
});
