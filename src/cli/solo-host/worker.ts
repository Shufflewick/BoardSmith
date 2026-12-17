import type { GameDefinitionLike, GameStatus, SnapshotHostState } from '../../session/index.js';
import type { RunOutcome } from '../../engine/index.js';
import type { GameStateSnapshot } from '../../engine/utils/snapshot.js';
import type { TableHostMessage, TablePageMessage } from '../../ui/tableProtocol.js';
import { isRecord } from '../../utils/is-record.js';
import { mintSeed } from '../../utils/random.js';
import { pageMessage, startBrowserSession, type BrowserStartOptions } from '../browser-host/worker-session.js';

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

function isSnapshotShape(value: unknown): value is Record<string, unknown> & { gameOptions: Record<string, unknown> } {
  if (!isRecord(value) || !isRecord(value.gameOptions)) return false;
  if (!Array.isArray(value.actionHistory) || value.randomState === undefined) return false;
  return value.state !== undefined || value.actionCheckpoints !== undefined;
}

function snapshotProblem(
  value: unknown,
  gameType: string,
  playerCount: number,
  seed: string | undefined,
): string | undefined {
  if (!isSnapshotShape(value)) {
    return 'That saved snapshot is missing required game state. Start a new solo run instead.';
  }
  if (value.gameType !== gameType) {
    return `That snapshot is from ${JSON.stringify(value.gameType)}, not ${JSON.stringify(gameType)}.`;
  }
  if (value.gameOptions.playerCount !== playerCount) {
    return `That snapshot is from a ${String(value.gameOptions.playerCount)}-player game, not a ${playerCount}-player solo run.`;
  }
  if (seed !== undefined && value.seed !== seed) {
    return `That snapshot was dealt from seed ${JSON.stringify(value.seed ?? null)}, not ${JSON.stringify(seed)}.`;
  }
  return undefined;
}

function nonEmptySeed(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function isUnchangedPendingStep(
  state: SnapshotHostState & { status: GameStatus },
  actionCount: number,
  lastActionCount: number,
  lastBoundary: string | undefined,
): boolean {
  if (Object.keys(state.pendingStates).length === 0 || state.status.isComplete) return false;
  return actionCount === lastActionCount && state.status.turnBoundary.key === lastBoundary;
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
    const badSnapshot = snapshotProblem(command.snapshot, gameType, playerCount, seed);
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
  let lastEmittedSnapshot: GameStateSnapshot | undefined;
  let lastEmittedActionCount = -1;
  let lastEmittedBoundary: string | undefined;

  const emitPersisted = (state: SnapshotHostState): void => {
    if (state.snapshot === null || state.status === null) return;
    const actionCount = state.status.history.base + state.status.history.kept;
    // Skip transient human selection steps that did not advance or end the game; still save/finish if a bot or host step did.
    if (isUnchangedPendingStep(state, actionCount, lastEmittedActionCount, lastEmittedBoundary)) return;
    if (state.snapshot === lastEmittedSnapshot) return;
    lastEmittedSnapshot = state.snapshot;
    lastEmittedActionCount = actionCount;
    lastEmittedBoundary = state.status.turnBoundary.key;
    runSeed = nonEmptySeed(state.snapshot.seed) ?? runSeed;
    scope.postMessage({ type: 'solo-snapshot', seed: runSeed, actionCount, snapshot: state.snapshot });
    if (ended || !state.status.isComplete) return;
    ended = true;
    scope.postMessage(soloEndedMessage(runSeed, state.status));
  };

  return startBrowserSession({
    definition,
    startOptions,
    humanSeat: 1,
    seed: runSeed,
    seedSnapshot: checked.snapshot,
    teachingDisabled: true,
    label: 'solo game',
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
