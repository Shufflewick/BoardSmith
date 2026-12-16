import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { evaluateServerBundle } from './game-runtime.js';

type Result = Record<string, unknown> & { success: boolean; error?: string; snapshot?: unknown };
type Status = { isComplete: boolean; external?: { id: string }; turnBoundary: { key: string; dueSeats: number[] } };
type Op = { type: string; player?: number; actionName?: string; [key: string]: unknown };

const GAMES = 3;
const MOST_MOVES = 60;
const NOW = 1_700_000_000_000;

export type SharedCopyVerdict =
  | { passed: true; summary: string }
  | { passed: false; problem: string; details: string[] };

interface PlayedGame {
  gameOptions: { playerCount: number; seed: string };
  ops: Op[];
  results: Result[];
}

// A start op mints random ids, so each op draws from bytes named by its game and move, the same in every copy.
function loadCopy(code: string): (label: string, request: Record<string, unknown>) => Promise<Result> {
  let label = '';
  let drawn = 0;
  const getRandomValues = <T extends ArrayBufferView | null>(array: T): T => {
    const bytes = new Uint8Array(array!.buffer, array!.byteOffset, array!.byteLength);
    for (let at = 0; at < bytes.length; at += 32) {
      bytes.set(createHash('sha256').update(`${label}:${drawn++}`).digest().subarray(0, bytes.length - at), at);
    }
    return array;
  };
  // Version 4 layout, from the same bytes.
  const randomUUID = (): `${string}-${string}-${string}-${string}-${string}` => {
    const bytes = getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6]! & 0x0f) | 0x40;
    bytes[8] = (bytes[8]! & 0x3f) | 0x80;
    const hex = Buffer.from(bytes).toString('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  };
  const crypto: Crypto = { getRandomValues, randomUUID, subtle: globalThis.crypto.subtle };
  const execute = evaluateServerBundle(code, crypto).execute as (request: unknown) => Promise<Result>;
  // As a host receives it, over the wire: each copy defines its own classes, so only an answer's JSON can be compared.
  return async (next, request) => {
    label = next;
    drawn = 0;
    return JSON.parse(JSON.stringify(await execute(request))) as Result;
  };
}

async function nextOp(choose: ReturnType<typeof loadCopy>, game: PlayedGame, result: Result, move: number): Promise<Op | undefined> {
  const status = result.status as Status;
  if (status.isComplete) return undefined;
  if (status.external) return { type: 'externalAdvance', id: status.external.id };
  // One search iteration: the move only needs to be legal, and the fresh copies' answers to it are what is compared.
  const seats = status.turnBoundary.dueSeats.map((seat) => ({ seat, level: '1' }));
  const found = await choose('choose', { gameOptions: game.gameOptions, snapshot: result.snapshot, op: { type: 'botSuggest', seats }, now: NOW + move }) as
    Result & { botPlayer?: number; suggestedAction?: string; suggestedArgs?: Record<string, unknown> };
  if (!found.success || found.botPlayer === undefined) return undefined;
  return { type: 'action', actionName: found.suggestedAction, player: found.botPlayer, args: found.suggestedArgs, boundaryKey: status.turnBoundary.key };
}

// The moves come from a copy of the game's own, so another game's state cannot steer which moves are played.
async function playFresh(code: string, index: number, playerCount: number): Promise<PlayedGame> {
  const run = loadCopy(code);
  const choose = loadCopy(code);
  const game: PlayedGame = { gameOptions: { playerCount, seed: `shared-copy-${index + 1}` }, ops: [{ type: 'start' }], results: [] };
  let result = await run(`${index}:0`, { gameOptions: game.gameOptions, snapshot: null, op: game.ops[0], now: NOW });
  game.results.push(result);
  for (let move = 1; result.success && move <= MOST_MOVES; move++) {
    const op = await nextOp(choose, game, result, move);
    if (op === undefined) break;
    result = await run(`${index}:${move}`, { gameOptions: game.gameOptions, snapshot: result.snapshot, op, now: NOW + move });
    game.ops.push(op);
    game.results.push(result);
  }
  return game;
}

interface Difference {
  path: string;
  fresh: unknown;
  shared: unknown;
}

function sameShape(fresh: unknown, shared: unknown): boolean {
  return typeof fresh === 'object' && fresh !== null && typeof shared === 'object' && shared !== null && Array.isArray(fresh) === Array.isArray(shared);
}

function firstDifference(fresh: unknown, shared: unknown, path: string): Difference | undefined {
  if (isDeepStrictEqual(fresh, shared)) return undefined;
  if (sameShape(fresh, shared)) {
    const [a, b] = [fresh as Record<string, unknown>, shared as Record<string, unknown>];
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const found = firstDifference(a[key], b[key], Array.isArray(fresh) ? `${path}[${key}]` : `${path}.${key}`);
      if (found) return found;
    }
  }
  return { path, fresh, shared };
}

const shown = (value: unknown): string => {
  const text = value === undefined ? 'absent' : JSON.stringify(value);
  return text.length > 200 ? `${text.slice(0, 200)}...` : text;
};

function moveName(op: Op, move: number): string {
  if (op.type === 'start') return 'its start';
  if (op.type === 'action') return `move ${move} (seat ${op.player} played "${op.actionName}")`;
  return `move ${move} (the host advanced external work)`;
}

function differed(games: readonly PlayedGame[], index: number, move: number, difference: Difference): SharedCopyVerdict {
  const { gameOptions, ops } = games[index]!;
  return {
    passed: false,
    problem: `Game ${index + 1} of ${games.length} played differently at ${moveName(ops[move]!, move)} when one loaded copy of rules.js also ran the other games`,
    details: [
      `${difference.path.slice(1)} was ${shown(difference.fresh)} in a fresh copy and ${shown(difference.shared)} in the shared copy.`,
      `The game was seeded "${gameOptions.seed}" with ${gameOptions.playerCount} players, and the games took turns move by move.`,
      'The platform loads a game\'s rules once and plays many tables with them, so something kept at module level, in the rules or a package they use, '
        + 'carried from one table to the next: one table\'s hidden information could reach another. Find what that move reads that is not on the game, '
        + 'and keep it on the game (a property of your Game class) or compute it where it is used.',
    ],
  };
}

/**
 * Plays seeded games each in a freshly loaded copy of rules.js, then the same
 * moves interleaved in one copy, and compares every op's answer (state, status
 * and every seat's view). A leak the source check cannot see (an alias, a
 * helper in another file, a package) changes an answer here.
 */
export async function checkSharedCopy(code: string): Promise<SharedCopyVerdict> {
  const { gameDefinition } = evaluateServerBundle(code) as { gameDefinition: { minPlayers?: number; maxPlayers?: number } };
  const { minPlayers, maxPlayers } = gameDefinition;
  if (minPlayers === undefined || maxPlayers === undefined) {
    return { passed: false, problem: 'The gameDefinition declares no minPlayers and maxPlayers, so there is no table to seat', details: ['Add both to your gameDefinition.'] };
  }
  const games: PlayedGame[] = [];
  for (let index = 0; index < GAMES; index++) {
    games.push(await playFresh(code, index, minPlayers + (index % (maxPlayers - minPlayers + 1))));
    const start = games[index]!.results[0]!;
    if (!start.success) return { passed: false, problem: `Game ${index + 1} could not start, so tables could not be compared`, details: [String(start.error)] };
  }
  const shared = loadCopy(code);
  const snapshots: unknown[] = games.map(() => null);
  const longest = Math.max(...games.map((game) => game.ops.length));
  for (let move = 0; move < longest; move++) {
    for (const [index, game] of games.entries()) {
      const op = game.ops[move];
      if (op === undefined) continue;
      const result = await shared(`${index}:${move}`, { gameOptions: game.gameOptions, snapshot: snapshots[index], op, now: NOW + move });
      const difference = firstDifference(game.results[move], result, '');
      if (difference) return differed(games, index, move, difference);
      snapshots[index] = result.snapshot;
    }
  }
  const moves = games.reduce((sum, game) => sum + game.ops.length - 1, 0);
  return { passed: true, summary: `${GAMES} seeded games played the same ${moves} moves in fresh copies of rules.js and taking turns in one copy, with every state and view equal` };
}
