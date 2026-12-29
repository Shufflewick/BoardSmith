type Listener<M> = (event: MessageEvent<M>) => void;

interface PageWorker<To, From> {
  postMessage(message: To): void;
  addEventListener(type: 'message', listener: Listener<From>): void;
  addEventListener(type: 'error', listener: (event: ErrorEvent) => void): void;
  terminate(): void;
}

interface WorkerPort<To, From> {
  postMessage(message: From): void;
  addEventListener(type: 'message', listener: Listener<To>): void;
}

// A page's workers, run beside the page as a browser runs them: what crosses is copied, and arrives only after the call that sent it returns.
export function pageWorkers<To, From>(serve: (port: WorkerPort<To, From>) => void) {
  let queue = Promise.resolve();
  const later = (deliver: () => void) => {
    queue = queue.then(deliver);
  };
  const cross = <M>(listeners: readonly Listener<M>[], message: M, open: () => boolean) => () => {
    if (!open()) return;
    for (const listener of listeners) {
      try {
        listener(new MessageEvent('message', { data: structuredClone(message) }));
      } catch (error) {
        // Reported to the window, as a browser reports what a listener throws.
        window.dispatchEvent(new ErrorEvent('error', { error, message: String(error) }));
      }
    }
  };
  const holds: ((held: (() => void)[] | null) => (() => void)[])[] = [];
  const ended: PageWorker<To, From>[] = [];
  let failLatest = (_message: string) => {};
  const start = (): PageWorker<To, From> => {
    let running = true;
    const errors: ((event: ErrorEvent) => void)[] = [];
    failLatest = (message) => errors.forEach((listener) => listener(new ErrorEvent('error', { message })));
    let held: (() => void)[] | null = null;
    holds.push((next) => {
      const was = held ?? [];
      held = next;
      return was;
    });
    const toPage: Listener<From>[] = [];
    const toWorker: Listener<To>[] = [];
    serve({
      postMessage: (message) => {
        const deliver = cross(toPage, message, () => running);
        if (held === null) later(deliver);
        else held.push(deliver);
      },
      addEventListener: (_type, listener) => void toWorker.push(listener),
    });
    const worker: PageWorker<To, From> = {
      postMessage: (message) => later(cross(toWorker, message, () => running)),
      addEventListener: (type: string, listener: Listener<From> & ((event: ErrorEvent) => void)) => void (type === 'message' ? toPage.push(listener) : errors.push(listener)),
      terminate: () => {
        running = false;
        ended.push(worker);
      },
    };
    return worker;
  };
  return {
    start,
    ended,
    // How many have been started.
    started: () => holds.length,
    // Settles once nothing sent either way is still to arrive.
    idle: async () => {
      for (let at = queue; ; at = queue) {
        await at;
        if (at === queue) return;
      }
    },
    // The latest worker fails outside any request, as one the browser ends for running out of memory does.
    fail: (message: string) => failLatest(message),
    // What the workers started so far send waits until the release this returns, as a bot still searching would.
    hold: () => {
      const holding = [...holds];
      for (const hold of holding) hold([]);
      return () => holding.forEach((hold) => hold(null).forEach(later));
    },
  };
}
