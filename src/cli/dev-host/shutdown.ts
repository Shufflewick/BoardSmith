export interface HeldResource {
  readonly name: string;
  readonly close: () => Promise<void> | void;
}

export const STOP_LIMIT_MS = 10_000;

interface Teardown {
  run(): Promise<void>;
  stillOpen(): readonly string[];
}

export interface HostHoldings extends Teardown {
  hold(resources: readonly HeldResource[]): void;
  // Once a stop has begun this never settles, so startup goes no further: the stop owns the process.
  acquire<T>(open: () => Promise<T>, held: (opened: T) => readonly HeldResource[]): Promise<T>;
}

export function hostHoldings(limitMs: number = STOP_LIMIT_MS): HostHoldings {
  const groups: HeldResource[][] = [];
  const opening = new Set<Promise<unknown>>();
  const failures = new Map<string, string>();
  let stopping = false;
  const stillOpen = (): string[] => [...groups].reverse().flatMap((group) => group.map((resource) => resource.name));
  const named = (): string =>
    stillOpen()
      .map((name) => (failures.has(name) ? `${name} (${failures.get(name)})` : name))
      .join(', ');
  const stopped = new Promise<never>(() => {});

  const closeAll = async (): Promise<void> => {
    while (opening.size > 0) await Promise.allSettled([...opening]);
    for (const group of [...groups].reverse()) {
      for (const resource of [...group]) {
        try {
          await resource.close();
          group.splice(group.indexOf(resource), 1);
        } catch (error) {
          failures.set(resource.name, error instanceof Error ? error.message : String(error));
        }
      }
    }
    if (stillOpen().length > 0) throw new Error(`Stopping did not finish. Still open: ${named()}.`);
  };

  let running: Promise<void> | null = null;
  const run = (): Promise<void> =>
    (running ??= new Promise<void>((resolve, reject) => {
      stopping = true;
      // Referenced on purpose: with nothing else on the event loop the process would end silently with the teardown unfinished.
      const limit = setTimeout(
        () =>
          reject(
            new Error(`Stopping did not finish within ${limitMs / 1000} seconds. Still open: ${named()}.`),
          ),
        limitMs,
      );
      closeAll().then(
        () => {
          clearTimeout(limit);
          resolve();
        },
        (error: unknown) => {
          clearTimeout(limit);
          reject(error);
        },
      );
    }));

  return {
    run,
    stillOpen,
    hold(resources) {
      groups.push([...resources]);
    },
    async acquire(open, held) {
      if (stopping) return stopped;
      const opened = open();
      opening.add(opened);
      try {
        const value = await opened;
        groups.push([...held(value)]);
        // eslint-disable-next-line @typescript-eslint/return-await -- awaiting the never-settling `stopped` would keep the finally from ever running
        if (stopping) return stopped;
        return value;
      } catch (error) {
        // eslint-disable-next-line @typescript-eslint/return-await -- awaiting the never-settling `stopped` would keep the finally from ever running
        if (stopping) return stopped;
        throw error;
      } finally {
        opening.delete(opened);
      }
    },
  };
}

export function teardownInOrder(resources: readonly HeldResource[], limitMs: number = STOP_LIMIT_MS): Teardown {
  const holdings = hostHoldings(limitMs);
  holdings.hold(resources);
  return holdings;
}

// Through a package script npm forwards the terminal's signal, so one Ctrl-C arrives twice within this window (#197).
export const DUPLICATE_SIGNAL_MS = 1_000;

interface ShutdownHandle {
  cancel(): void;
}

export function onShutdown(
  teardown: Teardown,
  io: { say: (line: string) => void; exit?: (code: number) => void },
): ShutdownHandle {
  const exit = io.exit ?? ((code: number) => process.exit(code));
  let firstAt: number | null = null;
  const onSignal = (): void => {
    if (firstAt === null) {
      firstAt = Date.now();
      io.say('\n  Shutting down... (Ctrl+C again stops without waiting)');
      teardown.run().then(
        () => exit(0),
        (error: Error) => {
          io.say(error.message);
          exit(1);
        },
      );
      return;
    }
    if (Date.now() - firstAt < DUPLICATE_SIGNAL_MS) return;
    io.say(`Stopped without waiting. Still open: ${teardown.stillOpen().join(', ')}.`);
    exit(1);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  return {
    cancel() {
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
    },
  };
}

export function announceHost(args: {
  hostUrl: string;
  what: string;
  join: string;
  networkUrls: readonly string[];
  say: (line: string) => void;
  green: (line: string) => string;
  cyan: (line: string) => string;
}): void {
  args.say(args.green(`  ${args.what} running on ${args.hostUrl}`));
  for (const networkUrl of args.networkUrls) {
    args.say(args.cyan(`  Network (${args.join}): ${networkUrl}`));
  }
}
