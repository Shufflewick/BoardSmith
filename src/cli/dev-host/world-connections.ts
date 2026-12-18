// Requests get host-side ids because a reloaded page renumbers from 0; an answer goes back only to the load that asked (#1099).
import { randomUUID } from 'node:crypto';

import { styleText } from 'node:util';
import { WebSocket } from 'ws';

import type { RulesReloadQueue } from './rules-reload-queue.js';
import { pageText, parseSocketMessage } from './socket-message.js';
import { toWireJson } from './wire-json.js';
import type { LocalWorldHost, WorldDevRequest } from './world-host.js';

function refusalOf(message: WorldDevRequest): ((text: string) => Record<string, unknown>) | null {
  switch (message.type) {
    case 'action':
      return (text) => ({ type: 'world_response', requestId: message.requestId, ok: false, message: text });
    case 'pick':
      return (text) => ({ type: 'world_pick_result', requestId: message.requestId, ok: false, message: text });
    case 'quote':
      return (text) => ({ type: 'world_quote_result', requestId: message.requestId, ok: false, message: text });
    case 'fire_due':
    case 'wake':
      return (text) => ({ type: 'world_notice', message: text });
    default:
      return null;
  }
}

interface WorldConnections {
  sendFrame(clientId: string, frame: string, hostRequestId?: string): void;
  broadcast(message: unknown): void;
  accept(socket: WebSocket): void;
  forgetAll(farewell?: unknown): void;
}

// host is asked for per message because a rules edit replaces the world host while the pages stay connected (#201).
export function createWorldConnections(
  host: () => Pick<LocalWorldHost, 'handleMessage' | 'disconnect'>,
  queue: Pick<RulesReloadQueue, 'admit'>,
  // Called before the change reaches the host: the world, in its rules' worker, answers isOpen from it (#284, #885).
  pagesChanged: (open: readonly string[]) => void,
): WorldConnections {
  const clients = new Map<string, WebSocket>();
  const changed = (): void => pagesChanged([...clients.keys()]);
  const pageLoad = new Map<string, string>();
  const requestOrigin = new Map<string, { clientId: string; loadId: string; requestId: string }>();
  let nextRequest = 0;

  const openSocket = (clientId: string): WebSocket | undefined => {
    const socket = clients.get(clientId);
    return socket !== undefined && socket.readyState === WebSocket.OPEN ? socket : undefined;
  };

  return {
    sendFrame(clientId, frame, hostRequestId) {
      if (hostRequestId === undefined) {
        openSocket(clientId)?.send(frame);
        return;
      }
      const origin = requestOrigin.get(hostRequestId);
      requestOrigin.delete(hostRequestId);
      if (origin === undefined || pageLoad.get(origin.clientId) !== origin.loadId) return;
      openSocket(origin.clientId)?.send(toWireJson({ ...(JSON.parse(frame) as object), requestId: origin.requestId }));
    },

    broadcast(message) {
      for (const clientId of clients.keys()) openSocket(clientId)?.send(toWireJson(message));
    },

    accept(socket) {
      let clientId: string | null = null;
      let loadId: string | null = null;
      // Only if this socket still owns the id: a reload's new socket may be helloed before the old one's close fires.
      const release = (): void => {
        if (clientId !== null && clients.get(clientId) === socket) {
          const gone = clientId;
          clients.delete(gone);
          pageLoad.delete(gone);
          for (const [id, origin] of requestOrigin) if (origin.clientId === gone) requestOrigin.delete(id);
          changed();
          queue
            .admit({ run: () => host().disconnect(gone) })
            .catch((error: unknown) => console.error(styleText('red', `[boardsmith dev] a page leaving the world failed: ${pageText(error instanceof Error ? error.message : String(error))}`)));
        }
      };
      const identify = (hello: Record<string, unknown>): void => {
        const next = typeof hello.clientId === 'string' ? hello.clientId : `anon-${Math.random().toString(36).slice(2)}`;
        if (next !== clientId) release();
        clientId = next;
        loadId = typeof hello.loadId === 'string' ? hello.loadId : randomUUID();
        clients.set(clientId, socket);
        pageLoad.set(clientId, loadId);
        changed();
      };
      socket.on('message', (raw) => {
        const message = parseSocketMessage(raw);
        if (message === null) return;
        if (message.type === 'hello') identify(message);
        if (clientId === null || loadId === null) return;
        const from = clientId;
        const asked = message as unknown as WorldDevRequest;
        const refusal = refusalOf(asked);
        let request = asked;
        let hostRequestId: string | null = null;
        if ('requestId' in asked) {
          hostRequestId = String(nextRequest++);
          requestOrigin.set(hostRequestId, { clientId: from, loadId, requestId: asked.requestId });
          request = { ...asked, requestId: hostRequestId };
        }
        const refuse =
          refusal === null
            ? undefined
            : (text: string) => {
                if (hostRequestId !== null) requestOrigin.delete(hostRequestId);
                if (socket.readyState !== WebSocket.OPEN) return;
                try {
                  socket.send(toWireJson(refusal(text)));
                } catch (error) {
                  const reason = error instanceof Error ? error.message : String(error);
                  console.error(styleText('red', `[boardsmith dev] the refusal of world message '${pageText(message.type)}' could not be sent: ${pageText(reason)}`));
                }
              };
        void queue
          .admit({ run: () => host().handleMessage(from, request), ...(refuse === undefined ? {} : { refuse }) })
          .catch((error: unknown) => {
            const reason = error instanceof Error ? error.message : String(error);
            if (hostRequestId === null || requestOrigin.has(hostRequestId)) refuse?.(reason);
            if (hostRequestId !== null) requestOrigin.delete(hostRequestId);
            console.error(styleText('red', `[boardsmith dev] world message '${pageText(message.type)}' failed: ${pageText(reason)}`));
          });
      });
      socket.on('close', release);
    },

    forgetAll(farewell) {
      for (const [clientId, socket] of clients) {
        if (farewell !== undefined && socket.readyState === WebSocket.OPEN) {
          socket.send(toWireJson(farewell));
        }
        clients.delete(clientId);
        pageLoad.delete(clientId);
      }
      requestOrigin.clear();
      changed();
    },
  };
}
