import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve, relative, dirname } from 'node:path';
import type { Plugin as VitePlugin } from 'vite';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { styleText } from 'node:util';
import open from 'open';

import { capabilityContradictions, resolveCapabilities, resolveFirstTurnTip, maxWatchSecondsProblem, timePerTurnProblem, type GameDefinition, type TimePerTurn } from '../../session/index.js';
import type { GameStateSnapshot } from '../../engine/utils/index.js';
import { MultiplayerHost } from '../dev-host/multiplayer-host.js';
import type { TableDefinition } from '../dev-host/table-rules-worker.js';
import type { TutorialChoice } from '../../engine/tutorial/types.js';
import { chooseTutorial } from '../../engine/tutorial/lesson.js';
import { claimDevHostSocket, logMessageFailure } from '../dev-host/connection-handler.js';
import { devStorePath, loadDevStore } from '../dev-host/persistence-file-store.js';
import { resetWorldStore, worldResetNotice, worldStoreDir } from '../dev-host/world-store.js';
import { announceHost, hostHoldings, onShutdown, type HostHoldings } from '../dev-host/shutdown.js';
import { requireFreePort } from '../dev-host/port.js';
import type { PersistenceStore } from '../../persistence/index.js';
import { loadRealtimeGame } from './game-runtime.js';
import { toPosix } from '../lib/posix-path.js';
import { loadTableRuntime, tableRulesReloadQueue, type TableRuntime } from './dev-table-runtime.js';
import { gateOf } from '../dev-host/rules-reload-queue.js';
import { RulesError } from '../dev-host/rules-worker.js';
import { unknownKeyMessages } from '../lib/config-schema.js';
import { DEV_BOT_LEVEL, presetSeatSetup, resolveDevPlayerOptions, type ConfigOptionDefinition, type SeatSetup } from '../lib/player-options.js';
import { realtimePagePath, requireGameProject, resolveRulesDir, requireRulesIndex, requireProjectUi } from '../lib/game-project.js';
import { resolveRealtimeMode, resolveWorldMode } from '../lib/world-project.js';
import { resolveUserPath } from '../lib/user-path.js';
import { makeCommandBuildDir } from '../lib/command-build-dir.js';
import { parsePositiveWholeNumber } from '../../utils/positive-whole-number.js';
import { loadWorldRuntime, startWorldDevServer, type WorldRuntime } from './dev-world.js';
import { nextDevReset, nextDevTutorial, startNextDevServer } from './dev-next.js';
import { configuredNextGame } from '../lib/next-game.js';
import type { GameRules } from '../../next/index.js';
import { strayPageProblem } from '../lib/next-page.js';
import { startRealtimeDevServer } from './dev-realtime.js';
import {
  answerAlive,
  devNotFoundMiddleware,
  reloadOnRulesEdit,
  resolveDevHostDir,
  serveDevDocuments,
  serveVite,
} from './dev-server.js';
import { DIFFICULTY_PRESETS, MAX_BOT_ITERATIONS, parseBotLevel } from '../../bot/index.js';

import type { DevHostConfig, DevOptionDef } from '../dev-host/config-types.js';
import {
  assertPresetsSelectable,
  selectDesignerGameOptions,
} from '../../session/game-option-selection.js';
import type { GameOptionDefinition, GamePreset } from '../../session/types.js';

interface DevOptions {
  port: string;
  host?: string;
  lan?: boolean;
  players?: string;
  lobby?: boolean;
  bot?: string[];
  botLevel?: string;
  lockTeaching?: boolean;
  tutorial?: boolean | string;
  debug?: boolean;
  open?: boolean;
  watch?: boolean;
  gameOption?: string[];
  preset?: string;
  seed?: string;
  reset?: boolean;
}

const REALTIME_REFUSED_FLAGS: ReadonlyArray<readonly [keyof DevOptions, string]> = [
  ['botLevel', '--bot-level'],
  ['preset', '--preset'],
  ['gameOption', '--game-option'],
  ['seed', '--seed'],
  ['lockTeaching', '--lock-teaching'],
  ['tutorial', '--tutorial'],
  ['debug', '--debug'],
  ['reset', '--reset'],
];

// `--tutorial` plays a single tutorial, and `--tutorial <lesson>` one lesson of a course.
function devTutorial(flag: DevOptions['tutorial'], definition: TableDefinition): { choice: TutorialChoice; learnerSeat: number } | undefined {
  if (flag === undefined || flag === false) return undefined;
  if (definition.tutorial === undefined) {
    throw new Error(`--tutorial plays the game's tutorial, but ${definition.gameType} defines none. Add a tutorial to its game definition, or leave --tutorial out.`);
  }
  const choice: TutorialChoice = flag === true ? true : { lesson: flag };
  const chosen = chooseTutorial(definition.tutorial, choice);
  if (typeof chosen === 'string') throw new Error(`--tutorial: ${chosen} Pass --tutorial <lesson id>, or --tutorial alone for a single tutorial.`);
  return { choice, learnerSeat: chosen.learnerSeat };
}

function refuseTableFlags(options: DevOptions): void {
  const refused = REALTIME_REFUSED_FLAGS.filter(([key]) => options[key] !== undefined).map(([, flag]) => flag);
  if (refused.length === 0) return;
  const one = refused.length === 1;
  throw new Error(
    `${refused.join(', ')} ${one ? 'does' : 'do'} not apply to a real-time game, which has no bot levels, presets, options or ` +
      `recorded states yet. Leave ${one ? 'it' : 'them'} out.`,
  );
}

const NEXT_REFUSED_FLAGS: ReadonlyArray<readonly [keyof DevOptions, string]> = [...REALTIME_REFUSED_FLAGS.filter(([key]) => key !== 'tutorial' && key !== 'reset'), ['bot', '--bot'], ['lobby', '--lobby']];

// A boardsmith/next game has no bots, lobby, presets or recorded states in dev yet; --tutorial and --reset are nextDevTutorial's and nextDevReset's to check.
function refuseNextFlags(options: DevOptions): void {
  const refused = NEXT_REFUSED_FLAGS.filter(([key]) => options[key] !== undefined).map(([, flag]) => flag);
  if (refused.length === 0) return;
  throw new Error(`${refused.join(', ')} ${refused.length === 1 ? 'does' : 'do'} not apply to a game written with boardsmith/next yet. Leave ${refused.length === 1 ? 'it' : 'them'} out.`);
}

export function assertWorldProjectForReset(worldMode: boolean): void {
  if (worldMode) return;
  throw new Error(
    '--reset takes a project that declares "backend": "world" in boardsmith.json, got one that does not, so there is no world to delete. ' +
      'A table game keeps its cross-session state in .boardsmith-dev-store.json; delete that file directly if that is what you meant.',
  );
}

export function parseSeedFile(path: string): GameStateSnapshot {
  const refuse = (problem: string): Error => new Error(`--seed takes a recorded game state JSON file, got "${path}", which ${problem}.`);
  if (!existsSync(path)) throw refuse('does not exist');
  let raw: string;
  try {
    raw = readFileSync(path, 'utf-8');
  } catch (error) {
    throw refuse(`could not be read: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    return JSON.parse(raw) as GameStateSnapshot;
  } catch (error) {
    throw refuse(`is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function validateBotLevel(level: string): void {
  try {
    parseBotLevel(level);
  } catch {
    const presets = Object.keys(DIFFICULTY_PRESETS).join(', ');
    throw new Error(`--bot-level takes ${presets} or an iteration count from 1 to ${MAX_BOT_ITERATIONS}, got "${level}".`);
  }
}

export function parseBotSeats(raw: string[] | undefined): number[] {
  if (!raw) return [];
  return raw.flatMap((group) => group.split(',').map((part) => parsePositiveWholeNumber('--bot', part.trim())));
}

export function resolveEffectivePlayerCount(playerCount: number, minPlayers: number, maxPlayers: number): number {
  if (playerCount < minPlayers || playerCount > maxPlayers) {
    throw new Error(`--players takes a whole number from ${minPlayers} to ${maxPlayers} for this game, got "${playerCount}".`);
  }
  return playerCount;
}

export function resolvePlayerCount(rawPlayers: string | undefined, minPlayers: number, maxPlayers: number): number {
  if (rawPlayers === undefined) return minPlayers;
  return resolveEffectivePlayerCount(parsePositiveWholeNumber('--players', rawPlayers), minPlayers, maxPlayers);
}

export function validateBotSeats(botPlayers: number[], effectivePlayerCount: number): void {
  const invalidBotPlayers = botPlayers.filter(p => p < 1 || p > effectivePlayerCount);
  if (invalidBotPlayers.length > 0) {
    throw new Error(`--bot takes seats from 1 to ${effectivePlayerCount} for this game, got "${invalidBotPlayers.join(',')}".`);
  }
}

// Scripted drivers need --no-open: an auto-opened browser would join first and take seat 1 before the scripted client connects.
export function shouldOpenBrowser(options: { open?: boolean }): boolean {
  return options.open !== false;
}

export function resolveHost(options: { host?: string; lan?: boolean }): { host: string; isNonLocal: boolean } {
  if (options.lan && options.host !== undefined) {
    throw new Error(
      `--lan takes no --host, since it is shorthand for --host 0.0.0.0, got --host ${options.host}. Pass one or the other.`,
    );
  }
  const host = options.host ?? (options.lan ? '0.0.0.0' : '127.0.0.1');
  const isNonLocal = host !== '127.0.0.1' && host !== 'localhost';
  return { host, isNonLocal };
}

export function multiplayerBannerLine(isNonLocal: boolean): string {
  return isNonLocal
    ? 'Multiplayer: each browser is a player; open the page on another computer to join.'
    : 'Multiplayer: each browser tab is a player. To let other computers join, restart with --lan.';
}

export function formatUnknownKeyWarnings(config: Record<string, unknown>): string[] {
  return unknownKeyMessages(config).map((message) => `Warning: ${message}`);
}

interface BoardSmithConfig {
  name: string;
  displayName?: string;
  rulesPackage?: string;
  paths?: {
    rules?: string;
    ui?: string;
  };
  gameOptions?: unknown;
  playerOptions?: ConfigOptionDefinition[];
  colorPalette?: unknown;
  backend?: string;
  idleAction?: { name: string; args?: Record<string, unknown> };
  defaultTimePerTurn?: TimePerTurn;
  maxWatchSeconds?: number;
  firstTurnTip?: unknown;
}

export function parseGameOptionFlags(raw: string[] | undefined): Record<string, string> {
  if (!raw) return {};
  const result: Record<string, string> = {};
  for (const entry of raw) {
    const eq = entry.indexOf('=');
    if (eq === -1) {
      throw new Error(`--game-option takes "key=value", got "${entry}".`);
    }
    result[entry.slice(0, eq)] = entry.slice(eq + 1);
  }
  return result;
}

export function resolvePreset(presets: readonly GamePreset[] | undefined, name: string): GamePreset {
  const preset = (presets ?? []).find((p) => p.name === name);
  if (!preset) {
    const known = (presets ?? []).map((p) => p.name).join(', ') || 'it declares none';
    throw new Error(`--preset takes a preset this game declares (${known}), got "${name}".`);
  }
  return preset;
}

export function seatsUnderFlags(
  preset: string,
  seats: SeatSetup[],
  flags: { players: number; bot?: number[]; botLevel?: string },
): SeatSetup[] {
  if (flags.players !== seats.length) {
    throw new Error(
      `--preset "${preset}" sets up ${seats.length} seats, so it cannot run with --players ${flags.players}. ` +
        `Leave out --players, or pass --players ${seats.length}.`,
    );
  }
  return seats.map((seat, index) => ({
    ...seat,
    ...(flags.bot === undefined ? {} : { isBot: flags.bot.includes(index + 1) }),
    ...(flags.botLevel === undefined ? {} : { botLevel: flags.botLevel }),
  }));
}

function optionRecordToList(record: Record<string, unknown> | undefined): DevOptionDef[] {
  if (!record) return [];
  return Object.entries(record).map(([id, def]) => ({ id, ...(def as object) } as DevOptionDef));
}

const __dirname = dirname(fileURLToPath(import.meta.url));

const UNSAFE_PORTS = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79,
  87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137,
  139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532,
  540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723,
  2049, 3659, 4045, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6697,
  10080,
]);

// One path segment: the game's art resolves relative to this document's directory, so a nested path 404s every asset (issue 134).
export const GAME_IFRAME_PATH = '/__boardsmith-play';

export function boardsmithDevHostPlugin(args: {
  devHostDir: string;
  uiPath: string;
  devConfig: DevHostConfig;
}): VitePlugin {
  const VIRTUAL_CONFIG = 'virtual:boardsmith-dev-config';
  const RESOLVED_CONFIG = '\0' + VIRTUAL_CONFIG;

  const hostHtmlPath = join(args.devHostDir, 'host.html');
  const hostMainPath = join(args.devHostDir, 'host-main.ts');
  const gameHtmlPath = join(args.uiPath, 'index.html');

  return {
    name: 'boardsmith-dev-host',
    enforce: 'pre',
    config() {
      // No SPA fallback, so a missing asset is a 404 rather than a 200 of HTML that silently becomes a placeholder (issue 134).
      return { appType: 'custom' as const };
    },
    resolveId(source) {
      if (source === VIRTUAL_CONFIG) return RESOLVED_CONFIG;
      return null;
    },
    load(id) {
      if (id === RESOLVED_CONFIG) {
        return `export const devConfig = ${JSON.stringify(args.devConfig)};`;
      }
      return null;
    },
    configureServer(server) {
      answerAlive(server);
      serveDevDocuments(server, (url) => {
        const isHostPage = url === '/' || url === '/index.html';
        if (!isHostPage && url !== GAME_IFRAME_PATH) return null;
        return isHostPage
          ? readFileSync(hostHtmlPath, 'utf-8').replace(
              '__HOST_MAIN_SRC__',
              `/@fs/${toPosix(hostMainPath)}`,
            )
          : readFileSync(gameHtmlPath, 'utf-8');
      });

      return devNotFoundMiddleware(
        server,
        () =>
          `Game assets live in the project's public/ directory and are served from the site ` +
          `root: public/cards/x.png is /cards/x.png.\n` +
          `Reference them relatively ("cards/x.png"), which is how the built bundle resolves ` +
          `them too.\n`,
      );
    },
  };
}

function buildDevConfig(args: {
  gameDefinition: TableDefinition;
  gameOptions: Record<string, GameOptionDefinition> | undefined;
  minPlayers: number;
  maxPlayers: number;
  playerCount: number;
  botSeats: number[];
  botLevel: string;
  colorPalette: Array<{ value: string; label: string }>;
  teachingDisabled: boolean;
  gameId: string;
  firstTurnTip?: string;
}): DevHostConfig {
  const gd = args.gameDefinition as TableDefinition & {
    playerOptions?: Record<string, unknown>;
  };
  return {
    displayName: gd.displayName ?? gd.gameType,
    minPlayers: args.minPlayers,
    maxPlayers: args.maxPlayers,
    playerCount: args.playerCount,
    botSeats: args.botSeats,
    botLevel: args.botLevel,
    gameOptions: optionRecordToList(args.gameOptions),
    playerOptions: optionRecordToList(gd.playerOptions),
    presets: gd.presets ?? [],
    colorPalette: args.colorPalette,
    gameUrl: GAME_IFRAME_PATH,
    teachingDisabled: args.teachingDisabled,
    gameId: args.gameId,
    ...(args.firstTurnTip === undefined ? {} : { firstTurnTip: args.firstTurnTip }),
  };
}

async function openDevStore(
  gameDefinition: Pick<GameDefinition, 'persistence'>,
  storeFile: string,
): Promise<{ store: PersistenceStore; save: () => Promise<void> } | null> {
  if (gameDefinition.persistence !== true) return null;
  const devStore = loadDevStore(storeFile);
  await devStore.save();
  return devStore;
}

export async function devCommand(options: DevOptions): Promise<void> {
  const holdings = hostHoldings();
  const shutdown = onShutdown(holdings, { say: (line) => console.log(styleText('dim', line)) });
  try {
    await startDev(options, holdings);
  } catch (error) {
    // A stop handler left listening on an IPC channel would keep the failed process from exiting.
    shutdown.cancel();
    await holdings.run().catch((stopError: Error) => console.error(styleText('red', stopError.message)));
    throw error;
  }
}

// fallow-ignore-next-line complexity
async function startDev(options: DevOptions, holdings: HostHoldings): Promise<void> {
  const port = parsePositiveWholeNumber('--port', options.port);
  if (port > 65535) throw new Error(`--port takes a port number from 1 to 65535, got "${options.port}".`);

  const { host, isNonLocal } = resolveHost({ host: options.host, lan: options.lan });
  const openBrowser = shouldOpenBrowser(options);

  if (UNSAFE_PORTS.has(port)) {
    throw new Error(
      `--port takes a port browsers allow, got "${options.port}", which browsers block for security. ` +
        'Try 5173, 3000, 8080, or another port above 1024 that browsers do not block.',
    );
  }

  const cwd = process.cwd();
  const configPath = requireGameProject(cwd);
  const config: BoardSmithConfig = JSON.parse(readFileSync(configPath, 'utf-8'));
  const realtimeMode = resolveRealtimeMode(config);
  // Before the table flags are read, so one is refused as not applying rather than failing its own parse.
  if (realtimeMode) refuseTableFlags(options);
  const botPlayers = parseBotSeats(options.bot);

  // A taken port is refused before anything opens: before --reset deletes a world or a store is opened (#345).
  await requireFreePort(port, host);

  const botLevel = options.botLevel ?? DEV_BOT_LEVEL;
  validateBotLevel(botLevel);
  const teachingDisabled = options.lockTeaching === true;

  const seedSnapshot = options.seed !== undefined
    ? parseSeedFile(resolveUserPath(process.cwd(), options.seed as string))
    : undefined;

  console.log(styleText('cyan', `\nStarting development server for ${config.displayName || config.name}...`));

  for (const warning of formatUnknownKeyWarnings(config as unknown as Record<string, unknown>)) {
    console.warn(styleText('yellow', `  ${warning}`));
  }

  if (isNonLocal) {
    console.log(styleText('yellow', `  ⚠ Serving to your whole network (binding ${host}) — anyone on your LAN can join and browse project source.`));
    console.log(styleText('yellow', `    Pass --host 127.0.0.1 for local-only.`));
  }

  if (realtimeMode) {
    requireProjectUi(cwd, config);
    const game = await loadRealtimeGame(cwd, config, 'dev');
    const contradictions = capabilityContradictions({ backend: 'realtime', definition: game, declared: config });
    if (contradictions.length > 0) throw new Error(contradictions.join('\n\n'));
    const seats = resolvePlayerCount(options.players, game.seats.min, game.seats.max);
    const lobbyMaxSeats = options.lobby ? (options.players === undefined ? game.seats.max : seats) : undefined;
    const supportsBots = resolveCapabilities({ backend: 'realtime', definition: game, declared: config }).bots;
    if (botPlayers.length > 0 && !supportsBots) {
      throw new Error("--bot gives seats to the game's bots, but its realtimeGame defines no botInput. Add botInput to it, or leave --bot out.");
    }
    validateBotSeats(botPlayers, lobbyMaxSeats ?? seats);
    await startRealtimeDevServer({
      cwd,
      uiPath: dirname(realtimePagePath(cwd, config)),
      displayName: config.displayName || config.name,
      game,
      seats,
      lobbyMaxSeats,
      bots: [...new Set(botPlayers)].sort((a, b) => a - b),
      supportsBots,
      port,
      host,
      holdings,
      openBrowser,
      watch: options.watch !== false,
    });
    return;
  }

  // Thrown, not printed, so cli.ts renders one line with no stack or absolute paths (#240); only a stack the rules threw is kept (#885).
  const rulesFailed = (error: unknown): Error =>
    new Error(
      `Failed to load this game's rules: ${error instanceof Error ? error.message : String(error)}` +
        (error instanceof RulesError ? `\n${error.stack}` : ''),
    );

  let nextGame: GameRules<unknown> | undefined;
  try {
    nextGame = await configuredNextGame(cwd, config, 'dev');
  } catch (error) {
    throw rulesFailed(error);
  }
  if (nextGame !== undefined) {
    refuseNextFlags(options);
    const strayPage = strayPageProblem(cwd, nextGame);
    if (strayPage !== undefined) throw new Error(strayPage);
    const reset = nextDevReset(options, nextGame, cwd);
    if (reset !== undefined) console.log(styleText('dim', `  ${reset}`));
    await startNextDevServer({
      cwd,
      rulesPath: resolveRulesDir(cwd, config),
      game: nextGame,
      seats: resolvePlayerCount(options.players, nextGame.players.min, nextGame.players.max),
      port,
      host,
      holdings,
      openBrowser,
      watch: options.watch !== false,
      tutorial: nextDevTutorial(options, nextGame),
    });
    return;
  }

  requireProjectUi(cwd, config);
  const timePerTurn = timePerTurnProblem(config.defaultTimePerTurn);
  if (timePerTurn !== undefined) throw new Error(timePerTurn);
  const maxWatch = maxWatchSecondsProblem(config.maxWatchSeconds);
  if (maxWatch !== undefined) throw new Error(maxWatch);

  const worldMode = resolveWorldMode(config);
  if (worldMode && options.lobby) throw new Error('--lobby is for table games. Leave it out to open a world.');

  if (options.reset === true) {
    assertWorldProjectForReset(worldMode);
    console.log(styleText('dim', `  ${worldResetNotice(resetWorldStore(cwd), worldStoreDir(cwd))}`));
  }

  const uiPath = config.paths?.ui ? resolveUserPath(cwd, config.paths.ui) : cwd;
  const rulesPath = resolveRulesDir(cwd, config);

  if (!existsSync(uiPath)) {
    throw new Error(
      `The UI directory ${uiPath} does not exist. "paths.ui" in boardsmith.json names it; ` +
        'create that directory, or point "paths.ui" at the directory that holds your index.html.',
    );
  }

  requireRulesIndex(rulesPath);

  // The stop removes only this run's directory; the rest of .boardsmith/ holds scratch and worktrees dev did not make (#391).
  const tempDir = makeCommandBuildDir(cwd, 'dev');
  holdings.hold([{ name: `the build directory (${tempDir})`, close: () => rmSync(tempDir, { recursive: true, force: true }) }]);

  console.log(styleText('dim', `  Loading game rules from ${rulesPath}...`));

  // Worlds part here, before any table setup: a world declares no seat range for --players to resolve against (#171).
  if (worldMode) {
    let runtime: WorldRuntime;
    try {
      runtime = await holdings.acquire(
        () => loadWorldRuntime(rulesPath, tempDir),
        (loaded) => [{ name: 'the rules worker', close: () => loaded.worker.close() }],
      );
    } catch (error) {
      throw rulesFailed(error);
    }
    const { gameDefinition } = runtime;
    await startWorldDevServer({
      cwd,
      uiPath,
      rulesDir: rulesPath,
      runtime,
      displayName: config.displayName || gameDefinition.displayName || gameDefinition.gameType,
      port,
      host,
      holdings,
      openBrowser,
      watch: options.watch !== false,
      reloadRules: () => loadWorldRuntime(rulesPath, tempDir),
    });
    return;
  }

  let runtime: TableRuntime;
  let gameDefinition: TableDefinition;
  let minPlayers: number;
  let gameOptions: Record<string, GameOptionDefinition> | undefined;
  let maxPlayers: number;
  let colorPalette: Array<{ value: string; label: string }> = [];
  try {
    runtime = await holdings.acquire(
      () => loadTableRuntime(rulesPath, tempDir, config.gameOptions),
      (loaded) => [{ name: 'the rules worker', close: () => loaded.close() }],
    );
    gameDefinition = runtime.gameDefinition;
  } catch (error) {
    throw rulesFailed(error);
  }

  try {
    // Optional since worlds have no roster (#171); undefined would pass every bound check below and let --players 99 through.
    if (gameDefinition.minPlayers === undefined || gameDefinition.maxPlayers === undefined) {
      throw new Error(
        `Game "${gameDefinition.gameType}" declares "backend": "table" and no minPlayers/` +
          'maxPlayers, so there is no seat range to open a table with. Declare both as integers ' +
          'in your gameDefinition (src/rules/index.ts), e.g. minPlayers: 2, maxPlayers: 4.',
      );
    }
    minPlayers = gameDefinition.minPlayers;
    maxPlayers = gameDefinition.maxPlayers;

    gameOptions = gameDefinition.declaredGameOptions;
    const presets: readonly GamePreset[] = gameDefinition.presets ?? [];
    assertPresetsSelectable(gameOptions, presets);

    const playerOptions = resolveDevPlayerOptions(gameDefinition, config);
    colorPalette = playerOptions.color.choices;
    for (const preset of presets) presetSeatSetup(preset, playerOptions, colorPalette.map((c) => c.value));
    const resolvedTip = resolveFirstTurnTip(config.firstTurnTip, gameDefinition.firstTurnTip);
    if (resolvedTip.problem !== undefined) throw new Error(resolvedTip.problem);

    gameDefinition = {
      ...gameDefinition,
      firstTurnTip: resolvedTip.tip,
      minPlayers,
      maxPlayers,
      presets,
      playerOptions,
    };

    console.log(styleText('dim', `  Loaded game: ${gameDefinition.displayName || gameDefinition.gameType}`));
  } catch (error) {
    throw new Error(
      `Failed to open a table for this game: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const gameOptionFlags = parseGameOptionFlags(options.gameOption);
  const preset =
    options.preset !== undefined
      ? resolvePreset(gameDefinition.presets, options.preset as string)
      : undefined;
  const presetSeats = preset && presetSeatSetup(preset, gameDefinition.playerOptions ?? {}, colorPalette.map((c) => c.value));
  const selectedGameOptions = selectDesignerGameOptions(gameOptions, {
    ...preset?.options,
    ...gameOptionFlags,
  });
  const rawPlayers = options.players ?? (presetSeats ? String(presetSeats.length) : undefined);

  const effectivePlayerCount = resolvePlayerCount(rawPlayers, minPlayers, maxPlayers);
  const flexibleLobby = options.lobby && rawPlayers === undefined && !options.tutorial && seedSnapshot === undefined;
  validateBotSeats(botPlayers, flexibleLobby ? maxPlayers : effectivePlayerCount);
  const seatSetup =
    preset && presetSeats
      ? seatsUnderFlags(preset.name, presetSeats, {
          players: effectivePlayerCount,
          bot: options.bot === undefined ? undefined : botPlayers,
          botLevel: options.botLevel,
        })
      : undefined;
  const tutorial = devTutorial(options.tutorial, gameDefinition);
  const learnerSeat = tutorial?.learnerSeat;
  const botSeats = learnerSeat !== undefined
    ? Array.from({ length: effectivePlayerCount }, (_, i) => i + 1).filter((seat) => seat !== learnerSeat)
    : seatSetup ? seatSetup.flatMap((seat, index) => (seat.isBot ? [index + 1] : [])) : botPlayers;
  const startLobby = options.lobby ? {
    min: effectivePlayerCount,
    max: flexibleLobby ? maxPlayers : effectivePlayerCount,
    bots: [...new Set(botSeats)],
  } : undefined;

  const devConfig = buildDevConfig({
    gameDefinition,
    gameOptions,
    minPlayers,
    maxPlayers,
    playerCount: effectivePlayerCount,
    botSeats,
    botLevel,
    colorPalette,
    teachingDisabled,
    gameId: typeof config.name === 'string' && config.name ? config.name : gameDefinition.gameType,
    firstTurnTip: gameDefinition.firstTurnTip,
  });

  const devHostDir = resolveDevHostDir(__dirname, 'host-main.ts');
  const boardsmithRoot = resolve(devHostDir, '..', '..', '..');

  const viteCacheDir = join(uiPath, 'node_modules', '.vite');
  if (existsSync(viteCacheDir)) {
    console.log(styleText('dim', '  Clearing Vite cache...'));
    try {
      rmSync(viteCacheDir, { recursive: true, force: true });
    } catch {
      // best-effort; dev works even if stale cache remains
    }
  }

  const vitePlugins: VitePlugin[] = [
    boardsmithDevHostPlugin({ devHostDir, uiPath, devConfig: { ...devConfig, startLobby: startLobby !== undefined } }),
  ];

  // Every subpath is listed because Vite matches optimizeDeps.exclude exactly, not by prefix.
  const optimizeDepsExclude = ['boardsmith', 'boardsmith/ui', 'boardsmith/client', 'boardsmith/session'];

  try {
    const baseGameOptions = selectedGameOptions;
    const clients = new Map<string, WebSocket>();

    const storeFile = devStorePath(cwd);
    const devStore = await openDevStore(gameDefinition, storeFile);

    const mpHost = new MultiplayerHost({
      playerCount: effectivePlayerCount,
      minPlayers,
      maxPlayers,
      botLevel,
      designatedBotSeats: botSeats,
      startLobby,
      seatSetup,
      colorPalette,
      playerOptions: gameDefinition.playerOptions,
      baseGameOptions,
      declaredGameOptions: gameOptions,
      presets: devConfig.presets,
      scenarios: gameDefinition.scenarios,
      teachingDisabled,
      tutorial,
      debug: options.debug === true,
      seedSnapshot,
      idleAction: config.idleAction,
      defaultTimePerTurn: config.defaultTimePerTurn,
      maxWatchSeconds: config.maxWatchSeconds,
      ...(devStore
        ? {
            persistence: {
              store: devStore.store,
              runKey: `dev-${Date.now()}`,
              // Never a plausible version, so a game migrating on gameVersion can tell a local run's rows from a published build's.
              gameVersion: 'dev',
              onChange: devStore.save,
            },
          }
        : {}),
      executeOp: runtime.rules.executeOp,
      hostWork: gateOf(() => rulesReload),
      send: (clientId, message) => {
        const sock = clients.get(clientId);
        if (sock && sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify(message));
      },
    });

    const rulesReload = tableRulesReloadQueue({
      host: mpHost,
      running: runtime,
      load: () => loadTableRuntime(rulesPath, tempDir, config.gameOptions),
    });
    holdings.hold([{ name: "the table's rules worker", close: () => rulesReload.closeRules() }]);

    const hostSocket = claimDevHostSocket({
      mpHost,
      clients,
      resolveDuplicateTabs: startLobby !== undefined,
      queue: rulesReload,
      onError: logMessageFailure,
    });

    const served = await holdings.acquire(() => serveVite({
      config: {
        root: uiPath,
        server: {
          fs: {
            allow: [uiPath, cwd, boardsmithRoot],
          },
        },
        plugins: vitePlugins,
        optimizeDeps: {
          exclude: optimizeDepsExclude,
        },
      },
      port,
      host,
      watch: options.watch !== false,
      sockets: [hostSocket],
      release: () => hostSocket.close(),
    }), (opened) => [
      // The pages are forgotten before their sockets are ended, so their closing is no departure (#1304).
      { name: 'the browser connections', close: () => clients.clear() },
      { name: "the game's socket", close: () => hostSocket.close() },
      ...opened.resources,
    ]);
    const { vite } = served;

    reloadOnRulesEdit({ vite, rulesDir: rulesPath, cwd, queue: rulesReload });

    const hostUrl = served.localUrl;
    announceHost({
      hostUrl,
      what: 'Dev host',
      join: 'others can join',
      networkUrls: served.networkUrls,
    });

    console.log(styleText('dim', `  ${multiplayerBannerLine(isNonLocal)}`));
    const botLevels = botSeats.map((seat) => `${seat} at ${seatSetup?.[seat - 1]?.botLevel ?? botLevel}`).join(', ');
    console.log(styleText('cyan', `  Seats: ${effectivePlayerCount} (open seats play as bot, level ${botLevel}${botLevels ? `; seats left to bots: ${botLevels}` : ''}).`));
    if (teachingDisabled) {
      console.log(styleText('yellow', `  Teaching lockout active (--lock-teaching): demo and tutorial are disabled.`));
    }
    if (tutorial !== undefined) {
      const which = tutorial.choice === true ? "the game's tutorial" : `lesson '${tutorial.choice.lesson}'`;
      console.log(styleText('cyan', `  Tutorial mode (--tutorial): every game plays ${which}, with the bot at every seat but the learner's, and ends with it.`));
    }
    console.log(
      options.debug === true
        ? styleText('yellow', '  Debugging forced on (--debug): everyone seated can read every seat\'s moves, rewind and edit decks.')
        : styleText('dim', '  Debugging is on while one person holds every human seat, and off once a second person sits down (--debug keeps it on).'),
    );
    if (seedSnapshot) {
      console.log(styleText('cyan', `  Seeded start (--seed ${options.seed}): initial state loaded from the recorded snapshot instead of a fresh start.`));
    }

    if (devStore !== null) {
      console.log(styleText('cyan', `  Cross-session store: ${storeFile}.`));
    }

    if (openBrowser) {
      await open(hostUrl);
    } else {
      console.log(styleText('dim', '  Skipping auto-open (--no-open): connect a client to claim seat 1 yourself.'));
    }

    console.log(styleText('green', '\n  Ready! Press Ctrl+C to stop.\n'));
  } catch (error) {
    throw new Error(
      `Failed to start the Vite dev server: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
