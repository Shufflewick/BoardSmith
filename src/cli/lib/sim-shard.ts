// Policies and the game loop must come from the rules bundle, or mcts would search on a second copy of the engine.
import { playGame, type SingleGameResult } from '../../sim/play-game.js';
import { random, mcts, type Policy, type SimulatedGame } from '../../sim/policies.js';
import { parseBotLevel } from '../../bot/index.js';

const BUILT_IN_POLICIES = 'random, mcts:<level>';

function policyNamed(name: string, project: Record<string, Policy>): Policy {
  if (name === 'random') return random();
  if (name.startsWith('mcts:')) return mcts(parseBotLevel(name.slice('mcts:'.length)));
  if (Object.hasOwn(project, name)) {
    const policy = project[name];
    return { name, choose: (turn) => policy.choose(turn) };
  }
  const names = [BUILT_IN_POLICIES, ...Object.keys(project)].join(', ');
  throw new Error(
    `Unknown policy "${name}". Use one of: ${names}; or add it to the policies src/sim/index.ts exports.`,
  );
}

function checkProjectPolicies(project: Record<string, unknown>): Record<string, Policy> {
  for (const [name, policy] of Object.entries(project)) {
    if (name === 'random' || name.startsWith('mcts:')) {
      throw new Error(`src/sim/index.ts names a policy "${name}", which is a built-in policy's name. Rename it.`);
    }
    const candidate = policy as Partial<Policy> | null;
    if (typeof candidate?.name !== 'string' || typeof candidate.choose !== 'function') {
      throw new Error(
        `src/sim/index.ts's policy "${name}" is not a policy. Build it with greedy, random or mcts from boardsmith/sim.`,
      );
    }
  }
  return project as Record<string, Policy>;
}

export function seatPolicies(
  flags: readonly string[] | undefined,
  project: Record<string, Policy> | undefined,
  playerCount: number,
): Policy[] {
  const known = checkProjectPolicies(project ?? {});
  let everySeat: string | undefined;
  const bySeat = new Map<number, string>();
  for (const flag of flags ?? []) {
    const seatFlag = /^(\d+)=(.+)$/.exec(flag);
    if (!seatFlag) {
      if (everySeat !== undefined) {
        throw new Error(`--policy ${everySeat} and --policy ${flag} give more than one policy for every seat. Give one, and set single seats with seat=name.`);
      }
      everySeat = flag;
      continue;
    }
    const seat = Number(seatFlag[1]);
    if (seat < 1 || seat > playerCount) {
      throw new Error(`--policy ${flag} names seat ${seat}, which a ${playerCount}-player game does not have. Seats are 1 to ${playerCount}.`);
    }
    if (bySeat.has(seat)) throw new Error(`--policy names seat ${seat} more than once.`);
    bySeat.set(seat, seatFlag[2]);
  }
  return Array.from({ length: playerCount }, (_, i) => policyNamed(bySeat.get(i + 1) ?? everySeat ?? 'random', known));
}

export interface SimulationBundle {
  gameDefinition: SimulatedGame;
  policies?: Record<string, Policy>;
  playShard: typeof playShard;
}

export interface ShardRequest {
  games: Array<{ seed: string; players: number }>;
  policyFlags: readonly string[];
  gameOptions: Record<string, unknown>;
  maxActions: number;
}

export async function playShard(bundle: SimulationBundle, request: ShardRequest): Promise<SingleGameResult[]> {
  const recorded = { ...bundle.gameDefinition, metrics: bundle.gameDefinition.metrics ?? {} };
  const played: SingleGameResult[] = [];
  // No pause between games, unlike simulateRandomGames: nothing messages this worker, and terminate() stops it mid-game (#1430).
  for (const game of request.games) {
    played.push(await playGame(recorded, {
      playerCount: game.players,
      seed: game.seed,
      policies: seatPolicies(request.policyFlags, bundle.policies, game.players),
      maxActions: request.maxActions,
      gameOptions: request.gameOptions,
    }));
  }
  return played;
}
