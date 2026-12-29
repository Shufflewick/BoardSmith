import { vi } from 'vitest';

export class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static opened: FakeSocket[] = [];
  readonly sent: unknown[] = [];
  readonly url: string;
  readyState = 0;
  closed = false;
  private readonly listeners = new Map<string, Array<(event: { data?: string }) => void>>();

  constructor(url: string | URL) {
    this.url = String(url);
    FakeSocket.opened.push(this);
  }

  addEventListener(type: string, listener: (event: { data?: string }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }

  open(): void {
    this.readyState = FakeSocket.OPEN;
    this.emit('open', {});
  }

  close(): void {
    this.closed = true;
    this.readyState = FakeSocket.CLOSED;
    this.emit('close', {});
  }

  receive(message: unknown): void {
    this.emit('message', { data: JSON.stringify(message) });
  }

  private emit(type: string, event: { data?: string }): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

type Listener = (event: object) => void;

interface FakeTarget {
  addEventListener(type: string, listener: Listener): void;
  removeEventListener(type: string, listener: Listener): void;
}

interface FakeWindow extends FakeTarget {
  parent: FakeWindow | { postMessage(message: unknown, targetOrigin: string): void };
}

function fakeTarget(): FakeTarget & { emit(type: string, event: object): void } {
  const listeners = new Map<string, Set<Listener>>();
  return {
    addEventListener: (type, listener) => listeners.set(type, (listeners.get(type) ?? new Set()).add(listener)),
    removeEventListener: (type, listener) => listeners.get(type)?.delete(listener),
    emit: (type, event) => {
      for (const listener of [...(listeners.get(type) ?? [])]) listener({ ...event, type });
    },
  };
}

export interface FakeBrowser {
  socket(): FakeSocket;
  frame(now: number): void;
  // What the page posted the window that frames it, each with the origin it was addressed to.
  readonly posted: { readonly message: unknown; readonly to: string }[];
  message(data: unknown, source?: unknown): void;
  windowEvent(type: string, event?: object): void;
  visibility(state: 'visible' | 'hidden'): void;
}

// Frames run only when a test calls frame(), at the time it names, so nothing here waits on a clock.
export function fakeBrowser(href = 'http://localhost:5173/', framed = false): FakeBrowser {
  FakeSocket.opened = [];
  let pending: Array<(now: number) => void> = [];
  const posted: { message: unknown; to: string }[] = [];
  const target = fakeTarget();
  const page: FakeWindow = { parent: { postMessage: (message, to) => posted.push({ message, to }) }, ...target };
  if (!framed) page.parent = page;
  const documentTarget = fakeTarget();
  const document = { visibilityState: 'visible', ...documentTarget };
  vi.stubGlobal('window', page);
  vi.stubGlobal('document', document);
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('location', { href });
  vi.stubGlobal('requestAnimationFrame', (callback: (now: number) => void) => {
    pending.push(callback);
    return pending.length;
  });
  return {
    posted,
    message: (data, source = page.parent) => target.emit('message', { source, data, origin: 'https://site.example' }),
    windowEvent: (type, event = {}) => target.emit(type, event),
    visibility: (state) => {
      document.visibilityState = state;
      documentTarget.emit('visibilitychange', {});
    },
    socket: () => FakeSocket.opened.at(-1)!,
    frame: (now) => {
      const due = pending;
      pending = [];
      for (const callback of due) callback(now);
    },
  };
}
