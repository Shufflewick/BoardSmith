import { inject } from 'vue';
import { GAME_CONTEXT_KEYS } from './useGameContext.js';
import { readHostReply } from './usePlatformTransport.js';
import type { ElementDiff } from '../../session/stateless-ops.js';
import type { DebugEdit } from '../../engine/action/types.js';
import type { PlayerGameState } from '../../session/types.js';
import { isRecord } from '../../utils/is-record.js';

export type PlatformRequest = (op: string, payload: Record<string, unknown>) => Promise<Record<string, unknown>>;

export interface SerializedAction {
  name: string;
  player: number;
  args: Record<string, unknown>;
  timestamp?: number;
}

export interface SerializedSeatExpiry {
  kind: 'seatExpiry';
  player: number;
  timestamp?: number;
}

export interface SerializedSeatUndo {
  kind: 'seatUndo';
  player: number;
  timestamp?: number;
}

export interface SerializedExternalResult {
  kind: 'externalResult';
  player?: undefined;
  step: string;
  timestamp?: number;
}

interface SerializedDebugEdit {
  kind: 'debugEdit';
  player?: undefined;
  edit: DebugEdit;
  timestamp?: number;
}

export type HistoryEntry = SerializedAction | SerializedSeatExpiry | SerializedSeatUndo | SerializedExternalResult | SerializedDebugEdit;

export interface DebugHistory {
  actionHistory: HistoryEntry[];
  actionHistoryBase: number;
}

export interface ActionTrace {
  actionName: string;
  available: boolean;
  conditionResult?: boolean;
  conditionError?: string;
  conditionDetails?: Array<{
    label: string;
    value: unknown;
    passed: boolean;
    children?: unknown[];
  }>;
  selections: Array<{
    name: string;
    type: string;
    choiceCount: number;
    skipped?: boolean;
    optional?: boolean | string;
    filterApplied?: boolean;
    dependentOn?: string;
  }>;
}

export interface FlowContext {
  flowAllowedActions: string[];
  currentPlayer?: number;
  isMyTurn: boolean;
  currentPhase?: string;
}

export interface FlowStateInfo {
  phase?: string;
  step?: string;
  path: number[];
  awaiting: { currentPlayer?: number; awaitingPlayers?: number[] };
  description: string;
}

export interface LogEntry {
  severity: 'error' | 'warning' | 'info';
  message: string;
  source: string;
  timestamp: number;
}

export type { ElementDiff } from '../../session/stateless-ops.js';

export type TransferPosition = 'first' | 'last';

function isFlowContext(value: unknown): value is FlowContext {
  return isRecord(value)
    && Array.isArray(value.flowAllowedActions)
    && typeof value.isMyTurn === 'boolean';
}

// The host answers for the seat that asked and never takes a seat from the request (#481).
export interface DebugBridge {
  actionTraces(): Promise<{ traces: ActionTrace[]; flowContext: FlowContext | null }>;
  flowState(): Promise<FlowStateInfo | null>;
  customDebug(): Promise<Record<string, unknown> | null>;
  history(): Promise<DebugHistory>;
  logs(): Promise<LogEntry[]>;
  stateAt(actionIndex: number): Promise<PlayerGameState>;
  stateDiff(fromIndex: number, toIndex: number): Promise<ElementDiff | null>;
  rewind(actionIndex: number): Promise<void>;
  moveCardToTop(cardId: number): Promise<void>;
  reorderCard(cardId: number, targetIndex: number): Promise<void>;
  transferCard(cardId: number, targetDeckId: number, position: TransferPosition): Promise<void>;
  shuffleDeck(deckId: number): Promise<void>;
  deckView(actionIndex: number | null): Promise<Record<string, unknown>>;
  editOptions(): Promise<DebugEditOptions>;
  setAttribute(elementId: number, attribute: string, value: string | number | boolean): Promise<void>;
  saveState(): Promise<Record<string, unknown>>;
  loadState(state: unknown): Promise<void>;
}

export interface DebugEditOptions {
  /** The attributes each element class lets the panel set, by class name. */
  editable: Record<string, readonly string[]>;
  /** The classes that are spaces, which an element can be moved into. */
  spaceClasses: readonly string[];
}

export function createDebugBridge(platformRequest: PlatformRequest | null): DebugBridge {
  async function sendRaw(op: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!platformRequest) {
      throw new Error('DebugPanel requires a host bridge (mount it inside GameShell).');
    }
    return platformRequest(op, payload);
  }

  async function send(
    op: string,
    payload: Record<string, unknown>,
    failMessage: string,
  ): Promise<Record<string, unknown>> {
    const data = await sendRaw(op, payload);
    const reply = readHostReply(data);
    if (!reply.accepted) throw new Error(reply.error ?? failMessage);
    return data;
  }

  async function sendOptional(
    op: string,
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null> {
    const data = await sendRaw(op, payload);
    return readHostReply(data).accepted ? data : null;
  }

  return {
    async actionTraces() {
      const data = await send('debug:action-traces', {}, 'Failed to fetch action traces');
      return {
        traces: Array.isArray(data.traces) ? (data.traces as ActionTrace[]) : [],
        flowContext: isFlowContext(data.flowContext) ? data.flowContext : null,
      };
    },

    async flowState() {
      const data = await sendOptional('debug:flow-state', {});
      return (data?.flowDebugInfo as FlowStateInfo) ?? null;
    },

    async customDebug() {
      const data = await sendOptional('debug:custom-data', {});
      const custom = data?.customDebug;
      return isRecord(custom) && Object.keys(custom).length > 0 ? custom : null;
    },

    async history() {
      const data = await send('debug:history', {}, 'Failed to fetch history');
      return {
        actionHistory: (data.actionHistory as HistoryEntry[]) || [],
        actionHistoryBase: (data.actionHistoryBase as number | undefined) ?? 0,
      };
    },

    async logs() {
      const data = await send('debug:logs', {}, 'Failed to fetch logs');
      return (data.entries as LogEntry[]) || [];
    },

    async stateAt(actionIndex) {
      const data = await send('debug:state-at', { actionIndex }, 'Failed to fetch state');
      return data.state as PlayerGameState;
    },

    async stateDiff(fromIndex, toIndex) {
      const data = await sendOptional('debug:state-diff', { fromIndex, toIndex });
      return (data?.diff as ElementDiff) ?? null;
    },

    async rewind(actionIndex) {
      await send('debug:rewind', { actionIndex }, 'Rewind failed');
    },

    async moveCardToTop(cardId) {
      await send('debug:move-to-top', { cardId }, 'Failed to move card');
    },

    async reorderCard(cardId, targetIndex) {
      await send('debug:reorder-card', { cardId, targetIndex }, 'Failed to reorder card');
    },

    async transferCard(cardId, targetDeckId, position) {
      await send('debug:transfer-card', { cardId, targetDeckId, position }, 'Failed to transfer card');
    },

    async shuffleDeck(deckId) {
      await send('debug:shuffle-deck', { deckId }, 'Failed to shuffle deck');
    },

    async deckView(actionIndex) {
      const [op, payload] = actionIndex === null ? ['debug:deck-view', {}] : ['debug:deck-view-at', { actionIndex }];
      const data = await send(op, payload, 'Failed to fetch the decks');
      if (!isRecord(data.view)) throw new Error(`The host answered ${op} without the table.`);
      return data.view;
    },

    async editOptions() {
      const data = await send('debug:edit-options', {}, 'Failed to fetch what the panel may edit');
      if (!isRecord(data.editable) || !Array.isArray(data.spaceClasses)) {
        throw new Error('The host answered debug:edit-options without the editable attributes and space classes.');
      }
      return { editable: data.editable as DebugEditOptions['editable'], spaceClasses: data.spaceClasses as string[] };
    },

    async setAttribute(elementId, attribute, value) {
      await send('debug:set-attribute', { elementId, attribute, value }, `Failed to set ${attribute}`);
    },

    async saveState() {
      const data = await send('debug:save-state', {}, 'Failed to save the state');
      if (!isRecord(data.state)) throw new Error('The host answered debug:save-state without the state.');
      return data.state;
    },

    async loadState(state) {
      await send('debug:load-state', { state }, 'Failed to load the state');
    },
  };
}

// Answers to overlapping fetches can land in any order (#901), so only the newest ticket applies its answer.
export function newestWins(): () => () => boolean {
  let latest = 0;
  return () => {
    const ticket = ++latest;
    return () => ticket === latest;
  };
}

export function useDebugBridge(): DebugBridge {
  const platformRequest = inject(GAME_CONTEXT_KEYS.platformRequest, null) as PlatformRequest | null;
  return createDebugBridge(platformRequest);
}
