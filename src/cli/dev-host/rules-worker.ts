// Node never unloads an ES module, so each rules bundle runs in a worker the host terminates on reload (#885).
import { pathToFileURL } from 'node:url';
import { styleText } from 'node:util';
import { parentPort, Worker, workerData } from 'node:worker_threads';

import { toWireJson } from './wire-json.js';

interface Call {
  readonly id: number;
  readonly type: string;
  readonly payload: unknown;
}

// Answers cross as wire JSON, so the host holds exactly what a page would receive, never a live game element (#885).
type FromWorker =
  | { readonly ready: string }
  | { readonly failed: string }
  | { readonly id: number; readonly value?: string }
  | { readonly id: number; readonly error: string }
  | { readonly event: unknown };

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class RulesError extends Error {
  constructor(message: string, stack: string) {
    super(message);
    this.stack = stack;
  }
}

/** The rules worker is no longer running, so it could not answer: not the rules refusing what they were asked. */
export class WorkerStoppedError extends Error {}

export type RulesHandlers = Record<string, (payload: any) => unknown>;

export function serveRules<D>(
  rules: D,
  start: (definition: D, data: unknown, emit: (event: unknown) => void) => { ready: unknown; handlers: RulesHandlers },
): void {
  const port = parentPort;
  if (port === null) throw new Error('This rules bundle runs only in a boardsmith dev rules worker.');
  const post = (message: FromWorker): void => {
    port.postMessage(message);
  };
  let handlers: RulesHandlers;
  try {
    const served = start(rules, workerData, (event) => post({ event }));
    handlers = served.handlers;
    post({ ready: toWireJson(served.ready) });
  } catch (error) {
    post({ failed: messageOf(error) });
    return;
  }
  port.on('message', async (message: Call) => {
    const { id, type, payload } = message;
    try {
      const answer: unknown = await handlers[type]!(payload);
      post(answer === undefined ? { id } : { id, value: toWireJson(answer) });
    } catch (error) {
      post({ id, error: messageOf(error) });
    }
  });
}

const live = new Set<Worker>();

export function liveRulesWorkers(): number {
  return live.size;
}

export interface RulesWorker {
  call<T>(type: string, payload?: unknown): Promise<T>;
  listen(listener: (event: unknown) => void): void;
  // Ends the worker once its pending calls are answered.
  close(): Promise<void>;
  // Ends the worker now, refusing its pending calls, for work whose answer no one needs any more.
  terminate(): Promise<void>;
}

export async function startRulesWorker(bundlePath: string, data: unknown): Promise<{ worker: RulesWorker; ready: unknown }> {
  // Source maps set here, not via execArgv, which makes Node check every inherited flag and refuse ones like --max-old-space-size.
  const boot =
    `process.setSourceMapsEnabled(true);\n` +
    `import(${JSON.stringify(pathToFileURL(bundlePath).href)}).catch((error) => process.nextTick(() => { throw error; }));`;
  const worker = new Worker(boot, { eval: true, workerData: data, env: { ...process.env, NODE_ENV: 'development' } });
  live.add(worker);
  worker.once('exit', () => live.delete(worker));

  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  let nextId = 0;
  let listener: ((event: unknown) => void) | null = null;
  let closing: Promise<void> | null = null;
  let stopped: string | null = null;
  const stoppedError = (): WorkerStoppedError =>
    new WorkerStoppedError(`Your rules stopped running (${stopped}). Save a rules file, or restart boardsmith dev, to start them again.`);
  let drained: (() => void) | null = null;

  const settled = (): void => {
    if (pending.size > 0) return;
    worker.unref();
    drained?.();
  };

  let loaded = false;
  const ready = new Promise<unknown>((resolve, reject) => {
    const stop = (why: string, stack?: string): void => {
      if (loaded && stopped === null) {
        const said = styleText('red', `[boardsmith dev] Your rules stopped running: ${why}`);
        if (stack === undefined) console.error(said);
        else console.error(said, `\n${stack}`);
      }
      stopped ??= why;
      reject(stack === undefined ? new Error(why) : new RulesError(why, stack));
      for (const call of pending.values()) call.reject(stoppedError());
      pending.clear();
      settled();
    };
    worker.on('message', (message: FromWorker) => {
      if ('ready' in message) resolve(JSON.parse(message.ready));
      else if ('failed' in message) reject(new Error(message.failed));
      else if ('event' in message) {
        if (listener === null) throw new Error('A rules worker sent an event before anything listened for it.');
        listener(message.event);
      } else {
        const call = pending.get(message.id)!;
        pending.delete(message.id);
        if ('error' in message) call.reject(new Error(message.error));
        else call.resolve(message.value === undefined ? undefined : JSON.parse(message.value));
        settled();
      }
    });
    worker.on('error', (error: unknown) => stop(messageOf(error), error instanceof Error ? error.stack : undefined));
    worker.on('exit', (code) => {
      if (closing === null) stop(`the rules worker exited with code ${code}`);
    });
  });

  try {
    const answer = await ready;
    loaded = true;
    settled();
    return {
      ready: answer,
      worker: {
        call<T>(type: string, payload?: unknown): Promise<T> {
          if (stopped !== null) return Promise.reject(stoppedError());
          if (closing !== null) return Promise.reject(new Error('These rules were replaced, so they take no more calls.'));
          const id = ++nextId;
          return new Promise<T>((resolve, reject) => {
            // Posted first: a payload that cannot be sent rejects here and leaves nothing pending.
            worker.postMessage({ id, type, payload } satisfies Call);
            pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
            worker.ref();
          });
        },
        listen(next) {
          listener = next;
        },
        close() {
          closing ??= (async () => {
            if (pending.size > 0) await new Promise<void>((resolve) => (drained = resolve));
            await worker.terminate();
          })();
          return closing;
        },
        terminate() {
          const ended = worker.terminate().then(() => {});
          closing ??= ended;
          for (const call of pending.values()) call.reject(new Error('These rules were replaced, so they stopped what they were doing.'));
          pending.clear();
          settled();
          return ended;
        },
      },
    };
  } catch (error) {
    closing = worker.terminate().then(() => {});
    await closing;
    throw error;
  }
}
