import type { IncomingMessage } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';

type Frame = Record<string, unknown> & { type: string };

interface SocketPage {
  readonly socket: WebSocket;
  readonly frames: Frame[];
  next(accept: (frame: Frame) => boolean): Promise<Frame>;
  send(message: Record<string, unknown>): void;
}

interface ServedSockets {
  readonly port: number;
  received(accept: (message: Frame) => boolean): Promise<void>;
  closed(): Promise<void>;
  close(): Promise<void>;
}

export async function serveSockets(onConnection: (socket: WebSocket, request: IncomingMessage) => void): Promise<ServedSockets> {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  const waiters: Array<{ accept: (message: Frame) => boolean; resolve: () => void }> = [];
  const closeWaiters: Array<() => void> = [];
  wss.on('connection', (socket, request) => {
    onConnection(socket, request);
    socket.on('close', () => {
      for (const resolve of closeWaiters.splice(0)) resolve();
    });
    // Registered after the road's own handler, so a message seen here has already been taken by it.
    socket.on('message', (raw) => {
      let message: Frame;
      try {
        message = JSON.parse(raw.toString()) as Frame;
      } catch {
        return;
      }
      for (const waiter of [...waiters]) {
        if (!waiter.accept(message)) continue;
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve();
      }
    });
  });
  await new Promise<void>((resolve) => wss.once('listening', resolve));
  return {
    port: (wss.address() as { port: number }).port,
    received: (accept) => new Promise((resolve) => waiters.push({ accept, resolve })),
    closed: () => new Promise((resolve) => closeWaiters.push(resolve)),
    close: async () => {
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    },
  };
}

export async function openSocketPage(
  at: number | string,
  clientId: string,
  greeted: (frame: Frame) => boolean,
  hello: { runId?: unknown; loadId?: unknown } = {},
): Promise<SocketPage> {
  const socket = new WebSocket(typeof at === 'number' ? `ws://127.0.0.1:${at}` : at);
  const frames: Frame[] = [];
  const waiters: Array<{ accept: (frame: Frame) => boolean; resolve: (frame: Frame) => void }> = [];
  socket.on('message', (raw) => {
    const frame = JSON.parse(raw.toString()) as Frame;
    frames.push(frame);
    for (const waiter of [...waiters]) {
      if (!waiter.accept(frame)) continue;
      waiters.splice(waiters.indexOf(waiter), 1);
      waiter.resolve(frame);
    }
  });
  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => resolve());
    socket.once('error', reject);
  });
  const page: SocketPage = {
    socket,
    frames,
    next: (accept) => new Promise((resolve) => waiters.push({ accept, resolve })),
    send: (message) => socket.send(JSON.stringify(message)),
  };
  const greeting = page.next(greeted);
  page.send({ type: 'hello', clientId, ...hello });
  await greeting;
  return page;
}
