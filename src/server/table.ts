import { executeOp, type ExecuteOpHostOptions, type ExecutorOp, type GameDefinitionLike, type OpFailure, type OpSuccess } from '../session/index.js';
import type { GameStateSnapshot } from '../engine/utils/index.js';

export { executeOp, parseExecutorOp, searchBotPosition } from '../session/index.js';

/** One op for a table bundle's `execute`. The host has already checked `op` with `parseExecutorOp`. */
export interface TableRequest {
  gameOptions: { playerCount: number; [key: string]: unknown };
  snapshot: GameStateSnapshot | null;
  pendingState?: Record<string, unknown> | null;
  op: ExecutorOp;
  now: number;
  /** The host's session policy for this op, such as `measureSnapshot`. */
  hostOptions?: Omit<ExecuteOpHostOptions, 'now'>;
}

export type TableResult = OpSuccess<ExecutorOp['type']> | OpFailure;

// A message can name the bundle's own source files, which the platform must not show a player.
function sanitizeErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message
    .replace(/\/?[\w./\\-]+\.[jt]sx?:\d+(?::\d+)?/g, '<internal>')
    .replace(/file:\/\/[^\s]+/g, '<internal>');
}

/**
 * The op entry point of a table bundle: every answer is a result, never a throw.
 * A refusal keeps the engine's category and code; anything thrown is an `executor` failure.
 */
export function tableExecute(definition: GameDefinitionLike | undefined): (request: TableRequest) => Promise<TableResult> {
  return async (request) => {
    try {
      if (definition?.gameClass === undefined || !definition.gameType) {
        throw new Error('The rules export no gameDefinition with a gameClass and a gameType, so there is no game to run.');
      }
      const result = await executeOp(definition, request.gameOptions, request.snapshot, request.pendingState ?? null, request.op, {
        ...request.hostOptions,
        now: request.now,
      });
      return result.success ? result : { ...result, error: sanitizeErrorMessage(result.error) };
    } catch (error) {
      return { success: false, error: sanitizeErrorMessage(error), category: 'executor' };
    }
  };
}
