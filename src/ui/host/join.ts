import { posted, readFromHost, type FromHost, type FromPage } from './format.js';

/** A page's side of the messages with the page that frames it. */
export interface Host {
  /** Send the host a message, once it has answered; one sent sooner waits. */
  post(message: FromPage): void;
  /** Settles once the host has answered. */
  readonly answered: Promise<void>;
  stop(): void;
}

/** Names this page's requests: each page's own, so an answer the host still owes a page loaded before this one settles none of them. */
export function requestIds(): () => string {
  // randomUUID is missing over plain HTTP.
  const page = Array.from(crypto.getRandomValues(new Uint32Array(2)), (part) => part.toString(36)).join('');
  let sent = 0;
  return () => `${page}-r${++sent}`;
}

/**
 * Tell the page that frames this one that it is ready, and hear what it sends. Any window may frame a page, so `ready`
 * says nothing else, and everything after it goes only to, and is heard only from, the origin that answered. Null on a page nothing frames.
 */
export function joinHost(hear: (message: FromHost) => void): Host | null {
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
      console.error((error as Error).message);
      return;
    }
    if (message === null) return;
    if (origin === null) {
      origin = event.origin;
      waiting.splice(0).forEach(post);
      answer();
    }
    hear(message);
  };
  window.addEventListener('message', listener);
  host.postMessage(posted({ type: 'ready' }), '*');
  return { post, answered, stop: () => window.removeEventListener('message', listener) };
}
