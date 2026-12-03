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

interface FakeWindow {
  parent: FakeWindow | { postMessage(message: unknown, targetOrigin: string): void };
  addEventListener(type: 'message', listener: (event: { source: unknown; data: unknown }) => void): void;
  removeEventListener(type: 'message', listener: (event: { source: unknown; data: unknown }) => void): void;
}

export interface FakeBrowser {
  socket(): FakeSocket;
  frame(now: number): void;
  /** What the page posted to the window that frames it. */
  readonly posted: unknown[];
  /** Delivers a message to the page's window, from the window that frames it unless `source` names another. */
  message(data: unknown, source?: unknown): void;
}

// Frames run only when a test calls frame(), at the time it names, so nothing here waits on a clock.
export function fakeBrowser(href = 'http://localhost:5173/', framed = false): FakeBrowser {
  FakeSocket.opened = [];
  let pending: Array<(now: number) => void> = [];
  const posted: unknown[] = [];
  const listeners = new Set<(event: { source: unknown; data: unknown }) => void>();
  const page: FakeWindow = {
    parent: { postMessage: (message) => posted.push(message) },
    addEventListener: (_type, listener) => listeners.add(listener),
    removeEventListener: (_type, listener) => listeners.delete(listener),
  };
  if (!framed) page.parent = page;
  vi.stubGlobal('window', page);
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('location', { href });
  vi.stubGlobal('requestAnimationFrame', (callback: (now: number) => void) => {
    pending.push(callback);
    return pending.length;
  });
  return {
    posted,
    message: (data, source = page.parent) => {
      for (const listener of [...listeners]) listener({ source, data });
    },
    socket: () => FakeSocket.opened.at(-1)!,
    frame: (now) => {
      const due = pending;
      pending = [];
      for (const callback of due) callback(now);
    },
  };
}
