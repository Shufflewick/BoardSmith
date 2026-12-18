import type { GameDefinitionLike, GameStatus } from '../../session/index.js';
import type { RunOutcome } from '../../engine/index.js';
import type { GameStateSnapshot } from '../../engine/utils/snapshot.js';
import type { TableHostMessage, TablePageMessage } from '../../ui/tableProtocol.js';
import { mintSeed } from '../../utils/random.js';
import { pageMessage, snapshotProblem, snapshotSaver, startBrowserSession, type BrowserStartOptions } from '../browser-host/worker-session.js';

export type SoloStartOptions = BrowserStartOptions;

export type SoloWorkerMessage =
  | TableHostMessage
  | { type: 'solo-started'; seed: string; restored: boolean }
  | { type: 'solo-snapshot'; seed: string; actionCount: number; snapshot: GameStateSnapshot }
  | { type: 'solo-ended'; seed: string; winners: number[]; isDraw: boolean; places: number[][]; outcome?: RunOutcome }
  | { type: 'solo-failed'; message: string };

export type SoloWorkerCommand = { type: 'solo-start'; seed?: unknown; snapshot?: unknown };

export interface SoloWorkerScope {
  postMessage(message: SoloWorkerMessage): void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

function seedProblem(seed: unknown): string | undefined {
  if (seed === undefined) return undefined;
  return typeof seed === 'string' && seed.length > 0 ? undefined : 'The solo run seed must be a non-empty string.';
}

function seedMismatch(snapshot: unknown, seed: string | undefined): string | undefined {
  const saved = (snapshot as { seed?: unknown }).seed;
  if (seed === undefined || saved === seed) return undefined;
  return `That snapshot was dealt from seed ${JSON.stringify(saved ?? null)}, not ${JSON.stringify(seed)}.`;
}

function nonEmptySeed(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function soloEndedMessage(seed: string, status: GameStatus): Extract<SoloWorkerMessage, { type: 'solo-ended' }> {
  return {
    type: 'solo-ended',
    seed,
    winners: status.winners,
    isDraw: status.isDraw,
    places: status.places,
    ...(status.outcome !== undefined ? { outcome: status.outcome } : {}),
  };
}

function validateStartCommand(
  command: Partial<SoloWorkerCommand>,
  gameType: string,
  playerCount: number,
): string | { seed?: string; snapshot?: GameStateSnapshot } {
  const badSeed = seedProblem(command.seed);
  if (badSeed !== undefined) return badSeed;
  const seed = command.seed as string | undefined;
  if (command.snapshot !== undefined) {
    const badSnapshot = snapshotProblem(command.snapshot, gameType, playerCount, 'solo run') ?? seedMismatch(command.snapshot, seed);
    if (badSnapshot !== undefined) return badSnapshot;
  }
  return { seed, snapshot: command.snapshot as GameStateSnapshot | undefined };
}

// Plays one browser-side solo run (human at seat 1, bots in any remaining seats); a restart starts a fresh worker.
export function serveSolo(definition: GameDefinitionLike, startOptions: SoloStartOptions, scope: SoloWorkerScope): void {
  let run: ((message: TablePageMessage) => void) | undefined;
  scope.onmessage = ({ data }) => {
    const command = data as Partial<SoloWorkerCommand> | null;
    if (run === undefined && command?.type === 'solo-start') {
      run = playSolo(definition, startOptions, command, scope);
      return;
    }
    const message = pageMessage(data);
    if (message !== undefined) run?.(message);
  };
}

function playSolo(
  definition: GameDefinitionLike,
  startOptions: SoloStartOptions,
  command: Partial<SoloWorkerCommand>,
  scope: SoloWorkerScope,
): (message: TablePageMessage) => void {
  const checked = validateStartCommand(command, definition.gameType, startOptions.playerCount);
  if (typeof checked === 'string') {
    scope.postMessage({ type: 'solo-failed', message: checked });
    return () => {};
  }

  let runSeed = nonEmptySeed(checked.snapshot?.seed) ?? checked.seed ?? mintSeed();
  let announced = false;
  let ended = false;

  const emitPersisted = snapshotSaver((state, actionCount) => {
    runSeed = nonEmptySeed(state.snapshot.seed) ?? runSeed;
    scope.postMessage({ type: 'solo-snapshot', seed: runSeed, actionCount, snapshot: state.snapshot });
    if (ended || !state.status.isComplete) return;
    ended = true;
    scope.postMessage(soloEndedMessage(runSeed, state.status));
  });

  return startBrowserSession({
    definition,
    startOptions,
    humanSeat: 1,
    seed: runSeed,
    seedSnapshot: checked.snapshot,
    teachingDisabled: true,
    label: 'solo game',
    startRefusal: (status) => (status.tutorial === undefined ? undefined : 'That snapshot is from a tutorial, not a solo game. Start a new solo run instead.'),
    refuseOpMessage: (op) => `A solo game in the browser only accepts play actions, so it does not offer '${op}'.`,
    postTableMessage: (message) => scope.postMessage(message),
    onFailed: (message) => scope.postMessage({ type: 'solo-failed', message }),
    onChange: (session) => {
      if (announced) return;
      announced = true;
      // A restored snapshot that was already finished must not re-fire solo-ended as a second completion.
      if (checked.snapshot !== undefined && session.host.isComplete) ended = true;
      runSeed = nonEmptySeed(session.host.snapshot?.seed) ?? runSeed;
      scope.postMessage({ type: 'solo-started', seed: runSeed, restored: checked.snapshot !== undefined });
    },
    onPersist: emitPersisted,
  });
}
