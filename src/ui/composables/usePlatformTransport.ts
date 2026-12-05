import { toCloneablePayload } from '../components/platformRequestClone.js';
import type { BoundaryKeyState } from '../../engine/flow/boundary-key.js';
import { ErrorCode } from '../../types/protocol.js';

const REQUEST_TIMEOUT_MS = 20_000;

export interface PlatformTransportOptions {
  boundaryState: () => BoundaryKeyState | null | undefined;
  post?: (message: unknown) => void;
  timeoutMs?: number;
}

/** What the page posts to its host to run an op. */
export interface PlatformRequestMessage {
  source: 'shufflewick-game';
  type: 'server_request';
  requestId: string;
  op: string;
  payload: Record<string, unknown>;
}

/** The host's answer to a {@link PlatformRequestMessage}, as the page reads it. */
export interface PlatformResponseMessage {
  requestId?: unknown;
  result?: unknown;
  [key: string]: unknown;
}

export interface PlatformTransport {
  request(op: string, payload: Record<string, unknown>): Promise<Record<string, unknown>>;
  handleResponse(data: PlatformResponseMessage): void;
  rejectAll(error: string): void;
  pendingCount(): number;
}

// A host failure resolves as { success: false, error }: callers branch on success, and a rejection would go unhandled at every call site.
export function usePlatformTransport(options: PlatformTransportOptions): PlatformTransport {
  const post = options.post ?? ((message: unknown) => window.parent.postMessage(message, '*'));
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;

  let sequence = 0;
  const pending = new Map<string, { resolve: (r: Record<string, unknown>) => void; timer: ReturnType<typeof setTimeout> }>();

  function request(op: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    // Strips Vue reactivity so a ref's value survives postMessage, and stamps the boundary key here so no op can be sent without it.
    const cloneable = toCloneablePayload(op, payload, options.boundaryState());

    return new Promise((resolve) => {
      const requestId = `req-${sequence++}`;
      const timer = setTimeout(() => {
        if (pending.delete(requestId)) {
          resolve({ success: false, error: 'The table did not answer in time. Try again.' });
        }
      }, timeoutMs);
      pending.set(requestId, { resolve, timer });
      const message: PlatformRequestMessage = { source: 'shufflewick-game', type: 'server_request', requestId, op, payload: cloneable };
      post(message);
    });
  }

  function handleResponse(data: PlatformResponseMessage): void {
    const requestId = typeof data.requestId === 'string' ? data.requestId : undefined;
    if (requestId === undefined) return;
    const entry = pending.get(requestId);
    if (!entry) return;
    pending.delete(requestId);
    clearTimeout(entry.timer);
    entry.resolve((data.result ?? data) as Record<string, unknown>);
  }

  function rejectAll(error: string): void {
    for (const [, entry] of pending) {
      clearTimeout(entry.timer);
      entry.resolve({ success: false, error });
    }
    pending.clear();
  }

  return { request, handleResponse, rejectAll, pendingCount: () => pending.size };
}

export type HostReply =
  | { accepted: true }
  | { accepted: false; error: string | undefined; errorCode: string | undefined };

export function readHostReply(reply: Record<string, unknown>): HostReply {
  if (reply.success === true) return { accepted: true };
  return {
    accepted: false,
    error: typeof reply.error === 'string' && reply.error !== '' ? reply.error : undefined,
    errorCode: typeof reply.errorCode === 'string' ? reply.errorCode : undefined,
  };
}

export function hostRefusal(result: Record<string, unknown>, failed: string, unsupported = failed): string | null {
  const reply = readHostReply(result);
  if (reply.accepted) return null;
  if (reply.errorCode === ErrorCode.UNKNOWN_OP) return unsupported;
  return reply.error ?? failed;
}
