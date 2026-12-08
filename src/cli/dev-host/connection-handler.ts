import { randomUUID } from 'node:crypto';
import { styleText } from 'node:util';
import type { WebSocket } from 'ws';
import { claimWebSocketPath } from '../commands/dev-server.js';
import type { ClientInbound, HostOutbound, MultiplayerHost } from './multiplayer-host.js';
import type { RulesReloadQueue } from './rules-reload-queue.js';
import { pageText, parseSocketMessage } from './socket-message.js';
import { DEV_HOST_WS_PATH } from './socket-path.js';
import { toWireJson } from './wire-json.js';
import { LOBBY_DUPLICATE_TAB } from './dev-client-id.js';

const RUNS_THE_RULES: ReadonlySet<ClientInbound['type']> = new Set([
  'server_request',
  'restart',
  'start',
  'configure',
  'setPlayerOptions',
  'fireDeadline',
  'skipWait',
  'join',
  'leave',
]);

interface DevHostConnectionOptions {
  mpHost: Pick<MultiplayerHost, 'handleMessage' | 'disconnect' | 'bindPageLoad' | 'forgetPageLoad'>;
  clients: Map<string, WebSocket>;
  resolveDuplicateTabs?: boolean;
  queue: Pick<RulesReloadQueue, 'admit'>;
  onError: (err: unknown, msgType: string) => void;
}

// Reports the message, not the error, since a stack trace in the log is a leak (#240); escaped because a page can influence it (#1132).
export function logMessageFailure(err: unknown, msgType: string): void {
  console.error(styleText('red', `[boardsmith dev] message '${msgType}' failed: ${pageText(err instanceof Error ? err.message : String(err))}`));
}

export function claimDevHostSocket(opts: DevHostConnectionOptions): ReturnType<typeof claimWebSocketPath> {
  return claimWebSocketPath(DEV_HOST_WS_PATH, createDevHostConnectionHandler(opts));
}

// clientId comes from hello, not the socket, so a reload's new socket is a reconnect; anything sent before hello is dropped (#422).
export function createDevHostConnectionHandler(opts: DevHostConnectionOptions): (socket: WebSocket) => void {
  const { mpHost, clients, queue, onError } = opts;
  const runId = randomUUID();

  return (socket: WebSocket) => {
    const send = (message: HostOutbound) => {
      if (socket.readyState === socket.OPEN) socket.send(toWireJson(message));
    };
    const dispatch = (clientId: string, msg: ClientInbound) => {
      const refusal = (message: string): HostOutbound => ({
        type: 'error',
        message,
        requestId: 'requestId' in msg ? (msg.requestId ?? null) : null,
      });
      queue
        .admit({
          run: () => mpHost.handleMessage(clientId, msg),
          ...(RUNS_THE_RULES.has(msg.type) ? { refuse: (message: string) => send(refusal(message)) } : {}),
        })
        .catch((err: unknown) => onError(err, pageText(msg.type)));
    };

    let clientId: string | null = null;
    let loadId = '';

    type Inbound = { type?: string; clientId?: unknown; [key: string]: unknown };
    // Only if this socket still owns the id: a reloaded page's stale close must not disconnect its new socket.
    const release = () => {
      if (clientId && clients.get(clientId) === socket) {
        const gone = clientId;
        clients.delete(gone);
        mpHost.forgetPageLoad(gone);
        queue.admit({ run: async () => mpHost.disconnect(gone) }).catch((err: unknown) => onError(err, 'disconnect'));
      }
    };

    const refuseDuplicateTab = (next: string): boolean => {
      const prior = clients.get(next);
      if (!opts.resolveDuplicateTabs || !prior || prior === socket || prior.readyState !== socket.OPEN) return false;
      socket.close(LOBBY_DUPLICATE_TAB, 'Check in as a new tab.');
      return true;
    };

    const identify = (msg: Inbound) => {
      if (msg.runId !== undefined && msg.runId !== runId) {
        send({ type: 'stale_run' });
        return;
      }
      const next = typeof msg.clientId === 'string' ? msg.clientId : `anon-${Math.random().toString(36).slice(2)}`;
      if (refuseDuplicateTab(next)) return;
      send({ type: 'welcome', runId });
      // A socket that changes identity leaves as its old client, so that seat is covered (#887).
      if (next !== clientId) release();
      clientId = next;
      clients.set(clientId, socket);
      // A caller that names no page load (a scripted client) is one per socket.
      loadId = typeof msg.loadId === 'string' ? msg.loadId : randomUUID();
      mpHost.bindPageLoad(clientId, loadId);
      dispatch(clientId, { type: 'hello' });
    };

    socket.on('message', (raw) => {
      const msg = parseSocketMessage(raw);
      if (msg === null) return;
      if (msg.type === 'hello') return identify(msg);
      // A client must identify itself with hello first; a tab from an earlier run never does (#416).
      if (!clientId) return;
      if (msg.type === 'start' && clients.get(clientId) !== socket) return;
      dispatch(clientId, (msg.type === 'server_request' ? { ...msg, loadId } : msg) as ClientInbound);
    });

    socket.on('close', release);
  };
}
