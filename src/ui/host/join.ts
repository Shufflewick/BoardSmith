import { posted, readFromHost, type FromHost, type FromPage } from './format.js';

/** A page's side of the messages with the page that frames it. */
export interface Host {
  /** Send the host a message, once it has answered; one sent sooner waits. */
  post(message: FromPage): void;
  /** Settles once the host has answered. */
  readonly answered: Promise<void>;
  stop(): void;
}

const READY_AGAIN_MS = 1000;

export function randomText(): string {
  // randomUUID is missing over plain HTTP.
  return Array.from(crypto.getRandomValues(new Uint32Array(2)), (part) => part.toString(36)).join('');
}

// Names this page's requests: each page's own, so an answer the host still owes a page loaded before this one settles none of them.
export function requestIds(): () => string {
  const page = randomText();
  let sent = 0;
  return () => `${page}-r${++sent}`;
}

/**
 * Tell the page that frames this one that it is ready, again each second until it answers, and hear what it sends. Any
 * window may frame a page, so `ready` says nothing else, and everything after it goes only to, and is heard only from,
 * the origin that answered. An answer to a request that cannot be read is heard as a refusal saying why, and `misread` hears the type of any other message that cannot be read, and why. Null on a page nothing frames.
 */
export function joinHost(hear: (message: FromHost) => void, misread: (type: unknown, reason: string) => void = () => {}): Host | null {
  const host = window.parent;
  if (host === window) return null;
  let origin: string | null = null;
  const waiting: FromPage[] = [];
  let answer = () => {};
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const post = (message: FromPage) => {
    if (origin === null) waiting.push(message);
    else host.postMessage(posted(message), origin);
  };
  const listener = (event: MessageEvent) => {
    if (event.source !== host || (origin !== null && event.origin !== origin)) return;
    let message: FromHost | null;
    try {
      message = readFromHost(event.data);
    } catch (error) {
      const reason = (error as Error).message;
      console.error(reason);
      const { type, requestId } = event.data as { readonly type?: unknown; readonly requestId?: unknown };
      if (typeof requestId !== 'string') misread(type, reason);
      else if (origin !== null) hear({ type: 'answer', requestId, result: { ok: false, reason } });
      return;
    }
    if (message === null) return;
    if (event.origin === 'null') {
      console.error('[boardsmith] The page that frames this game has no origin of its own, so the game cannot answer it alone and passes over it. Serve that page over http:// or https://, and if it is in a sandboxed frame, give the frame allow-same-origin.');
      return;
    }
    if (origin === null) {
      clearInterval(again);
      origin = event.origin;
      waiting.splice(0).forEach(post);
      answer();
    }
    hear(message);
  };
  window.addEventListener('message', listener);
  const ready = () => {
    host.postMessage(posted({ type: 'ready' }), '*');
  };
  // A host that starts listening late, such as from a script loaded after the frame, missed the first.
  const again = setInterval(ready, READY_AGAIN_MS);
  ready();
  return {
    post,
    answered,
    stop() {
      clearInterval(again);
      window.removeEventListener('message', listener);
    },
  };
}
