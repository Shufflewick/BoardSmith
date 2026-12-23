import { readFileSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { styleText } from 'node:util';

import { hostHoldings, onShutdown, type HostHoldings } from '../dev-host/shutdown.js';
import { requireFreePort } from '../dev-host/port.js';
import { realtimeGameIn } from './game-runtime.js';
import { RulesError } from '../dev-host/rules-worker.js';
import { paletteBackendProblem, unknownKeyMessages } from '../lib/config-schema.js';
import { realtimeCapabilities, realtimeCapabilityProblems } from '../lib/realtime-capabilities.js';
import { realtimePagePath, requireGameProject, resolveRulesDir, requireProjectUi } from '../lib/game-project.js';
import { resolveRealtimeMode } from '../lib/realtime-mode.js';
import { parsePositiveWholeNumber } from '../../utils/positive-whole-number.js';
import { steppedDevBots, steppedDevReset, steppedDevTutorial, startSteppedDevServer } from './dev-stepped.js';
import { steppedGameIn } from '../lib/stepped-game.js';
import { makeCommandBuildDir } from '../lib/command-build-dir.js';
import { strayPageProblem } from '../lib/stepped-page.js';
import { firstTurnTipProblem, parseColorPalette, type SeatColour } from '../../stepped/manifest.js';
import { startRealtimeDevServer } from './dev-realtime.js';

interface DevOptions {
  port: string;
  host?: string;
  lan?: boolean;
  players?: string;
  lobby?: boolean;
  bot?: string[];
  tutorial?: boolean;
  open?: boolean;
  watch?: boolean;
  reset?: boolean;
}

const REALTIME_REFUSED_FLAGS: ReadonlyArray<readonly [keyof DevOptions, string]> = [
  ['tutorial', '--tutorial'],
  ['reset', '--reset'],
];

function refuseRealtimeFlags(options: DevOptions): void {
  const refused = REALTIME_REFUSED_FLAGS.filter(([key]) => options[key] !== undefined).map(([, flag]) => flag);
  if (refused.length === 0) return;
  const one = refused.length === 1;
  throw new Error(`${refused.join(', ')} ${one ? 'does' : 'do'} not apply to a real-time game, which has no tutorial or campaign. Leave ${one ? 'it' : 'them'} out.`);
}

// --bot, --tutorial and --reset are steppedDevBots', steppedDevTutorial's and steppedDevReset's to check.
function refuseSteppedFlags(options: DevOptions): void {
  if (options.lobby !== undefined) throw new Error('--lobby is for a real-time game; a table or world game has none in dev yet. Leave it out.');
}

export function parseBotSeats(raw: string[] | undefined): number[] {
  if (!raw) return [];
  return raw.flatMap((group) => group.split(',').map((part) => parsePositiveWholeNumber('--bot', part.trim())));
}

export function resolvePlayerCount(rawPlayers: string | undefined, minPlayers: number, maxPlayers: number): number {
  if (rawPlayers === undefined) return minPlayers;
  const playerCount = parsePositiveWholeNumber('--players', rawPlayers);
  if (playerCount < minPlayers || playerCount > maxPlayers) {
    throw new Error(`--players takes a whole number from ${minPlayers} to ${maxPlayers} for this game, got "${playerCount}".`);
  }
  return playerCount;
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

export function formatUnknownKeyWarnings(config: Record<string, unknown>): string[] {
  return unknownKeyMessages(config).map((message) => `Warning: ${message}`);
}

interface BoardSmithConfig {
  name: string;
  displayName?: string;
  paths?: {
    rules?: string;
    ui?: string;
  };
  backend?: string;
  firstTurnTip?: unknown;
  colorPalette?: unknown;
}

const UNSAFE_PORTS = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79,
  87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137,
  139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532,
  540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723,
  2049, 3659, 4045, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6697,
  10080,
]);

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
  if (realtimeMode) refuseRealtimeFlags(options);
  else refuseSteppedFlags(options);
  const botPlayers = parseBotSeats(options.bot);

  // A taken port is refused before anything opens: before --reset forgets a campaign (#345).
  await requireFreePort(port, host);

  console.log(styleText('cyan', `\nStarting development server for ${config.displayName || config.name}...`));

  for (const warning of formatUnknownKeyWarnings(config as unknown as Record<string, unknown>)) {
    console.warn(styleText('yellow', `  ${warning}`));
  }

  if (isNonLocal) {
    console.log(styleText('yellow', `  ⚠ Serving to your whole network (binding ${host}) — anyone on your LAN can join and browse project source.`));
    console.log(styleText('yellow', `    Pass --host 127.0.0.1 for local-only.`));
  }

  // Held, not scoped: a stop while the rules load must remove it before dev exits (#386).
  const tempDir = makeCommandBuildDir(cwd, 'dev');
  holdings.hold([{ name: `the build directory (${tempDir})`, close: () => rmSync(tempDir, { recursive: true, force: true }) }]);

  const serving: Serving = { port, host, holdings, openBrowser, watch: options.watch !== false };
  if (realtimeMode) await startRealtimeDev(options, botPlayers, cwd, config, tempDir, serving);
  else await startSteppedDev(options, botPlayers, cwd, config, tempDir, serving);
}

interface Serving {
  readonly port: number;
  readonly host: string;
  readonly holdings: HostHoldings;
  readonly openBrowser: boolean;
  readonly watch: boolean;
}

// boardsmith.json's colorPalette, held to build's rules: only a table game takes one, with a colour for every seat it can have.
function devPalette(colorPalette: unknown, backend: 'table' | 'world' | 'realtime', seats: number): readonly SeatColour[] {
  const problem = paletteBackendProblem({ backend, colorPalette });
  if (problem !== undefined) throw new Error(problem);
  return colorPalette === undefined ? [] : parseColorPalette(colorPalette, seats, 'boardsmith.json');
}

async function startRealtimeDev(options: DevOptions, botPlayers: number[], cwd: string, config: BoardSmithConfig, tempDir: string, serving: Serving): Promise<void> {
  devPalette(config.colorPalette, 'realtime', 0);
  requireProjectUi(cwd, config);
  const game = await realtimeGameIn(cwd, config, tempDir);
  const problems = realtimeCapabilityProblems(game);
  if (problems.length > 0) throw new Error(problems.join('\n\n'));
  const seats = resolvePlayerCount(options.players, game.seats.min, game.seats.max);
  const lobbyMaxSeats = options.lobby ? (options.players === undefined ? game.seats.max : seats) : undefined;
  const supportsBots = realtimeCapabilities(game).bots;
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
    ...serving,
  });
}

async function startSteppedDev(options: DevOptions, botPlayers: number[], cwd: string, config: BoardSmithConfig, tempDir: string, serving: Serving): Promise<void> {
  let game;
  try {
    game = await steppedGameIn(cwd, config, tempDir);
  } catch (error) {
    // Thrown, not printed, so cli.ts renders one line with no stack or absolute paths (#240); only a stack the rules threw is kept (#885).
    throw new Error(
      `Failed to load this game's rules: ${error instanceof Error ? error.message : String(error)}` +
        (error instanceof RulesError ? `\n${error.stack}` : ''),
    );
  }
  const strayPage = strayPageProblem(cwd, game);
  if (strayPage !== undefined) throw new Error(strayPage);
  const tipProblem = firstTurnTipProblem(config.firstTurnTip, 'boardsmith.json');
  if (tipProblem !== undefined) throw new Error(tipProblem);
  const firstTurnTip = typeof config.firstTurnTip === 'string' ? config.firstTurnTip.trim() : undefined;
  const palette = devPalette(config.colorPalette, game.world === true ? 'world' : 'table', game.players.max);
  const seats = resolvePlayerCount(options.players, game.players.min, game.players.max);
  const tutorial = steppedDevTutorial(options, game);
  validateBotSeats(botPlayers, seats);
  const bots = steppedDevBots(botPlayers, options, game, seats);
  const reset = steppedDevReset(options, game, cwd);
  if (reset !== undefined) console.log(styleText('dim', `  ${reset}`));
  await startSteppedDevServer({ cwd, rulesPath: resolveRulesDir(cwd, config), game, seats, bots, palette, ...serving, tutorial, firstTurnTip });
}
