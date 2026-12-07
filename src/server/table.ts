import { executeOp, type ExecuteOpHostOptions, type ExecutorOp, type GameDefinitionLike, type OpFailure, type OpSuccess } from '../session/index.js';
import type { GameStateSnapshot } from '../engine/utils/index.js';

export { buildExternalReport, executeOp, parseExecutorOp, searchBotPosition } from '../session/index.js';

export interface TableRequest {
  gameOptions: { playerCount: number; [key: string]: unknown };
  snapshot: GameStateSnapshot | null;
  pendingState?: Record<string, unknown> | null;
  op: ExecutorOp;
  now: number;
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
