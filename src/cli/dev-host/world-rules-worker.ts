import type { GameDefinition } from '../../session/index.js';
import type { WorldBudgets } from '../../world/index.js';
import type { WorldMigrationOutcome } from '../../world/host/index.js';
import { serveRules } from './rules-worker.js';
import { LocalWorldHost, type WorldDevRequest } from './world-host.js';
import { toWireJson } from './wire-json.js';
import { openWorldStore, type WorldCommitted } from './world-store.js';

export interface WorldFacts {
  readonly gameType: string;
  readonly displayName?: string;
}

export interface WorldCalls {
  open: { storePath: string; port: number; worldName: string; budgets: WorldBudgets; pages: readonly string[] };
  close: undefined;
  message: { clientId: string; message: WorldDevRequest };
  disconnect: { clientId: string };
  attachments: undefined;
  pages: readonly string[];
  runHeld: number;
  read: undefined;
}

export interface OpenedWorld {
  readonly seatCount: number;
  readonly storePath: string;
  readonly launchedBefore: boolean;
  readonly migrated?: WorldMigrationOutcome;
}

// Frames cross as JSON: a view can hold arrays the read-only projection answered, which structured clone refuses.
export type WorldEvent =
  | { readonly send: { readonly clientId: string; readonly frame: string; readonly requestId?: string } }
  | { readonly hold: number };

// Called from the bundle entry bundleWorldRules writes, which fallow cannot see.
// fallow-ignore-next-line unused-export
export function serveWorld(rules: GameDefinition | undefined): void {
  serveRules(rules, (definition, _data, emit) => {
    let open = new Set<string>();
    const held = new Map<number, () => void | Promise<void>>();
    let nextHeld = 0;
    let host: LocalWorldHost | null = null;
    const world = (): LocalWorldHost => {
      if (host === null) throw new Error('No world is open in this rules worker.');
      return host;
    };

    const handlers: { [T in keyof WorldCalls]: (payload: WorldCalls[T]) => unknown } = {
      async open({ storePath, port, worldName, budgets, pages }): Promise<OpenedWorld> {
        open = new Set(pages);
        const store = openWorldStore(storePath, budgets, { port });
        const launchedBefore = store.isLaunched();
        let opened: LocalWorldHost;
        try {
          opened = new LocalWorldHost({
            definition: definition as unknown as ConstructorParameters<typeof LocalWorldHost>[0]['definition'],
            worldName,
            // One seed per project, never per run, or a rebuilt world would be a different world.
            seed: `world:${definition.gameType}`,
            budgets,
            store,
            send: (clientId, message) => {
              const { requestId } = message as { requestId?: unknown };
              const frame = toWireJson(message);
              emit({ send: { clientId, frame, ...(typeof requestId === 'string' ? { requestId } : {}) } } satisfies WorldEvent);
            },
            isOpen: (clientId) => open.has(clientId),
            hostWork: {
              hold(work) {
                held.set(++nextHeld, work);
                emit({ hold: nextHeld } satisfies WorldEvent);
              },
            },
          });
        } catch (error) {
          store.close();
          throw error;
        }
        let migrated: WorldMigrationOutcome | undefined;
        try {
          migrated = await opened.start();
        } catch (error) {
          await opened.close();
          throw error;
        }
        host = opened;
        return { seatCount: opened.seatCount, storePath: store.path, launchedBefore, migrated };
      },
      async close() {
        await host?.close();
        host = null;
      },
      message: ({ clientId, message }) => world().handleMessage(clientId, message),
      disconnect: ({ clientId }) => world().disconnect(clientId),
      attachments: () => [...world().attachments()],
      pages(pages) {
        open = new Set(pages);
      },
      read: (): WorldCommitted => world().committed(),
      async runHeld(id) {
        const work = held.get(id);
        held.delete(id);
        await work?.();
      },
    };
    const facts: WorldFacts = { gameType: definition.gameType, displayName: definition.displayName };
    return { ready: facts, handlers };
  });
}
