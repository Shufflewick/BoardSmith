// Page messages and host-started work wait here while edited rules rebuild, so nothing runs on the rules from before the save (#379).
import { styleText } from 'node:util';

import type { HostWorkGate } from '../../session/host-work-gate.js';
import type { WorldHostClock } from './node-world-clock.js';
import { RulesError } from './rules-worker.js';

/** What a page is told about the host's rules while a save is reloading them. */
export type RulesReloadNotice =
  | { readonly state: 'reloading' }
  | { readonly state: 'reloaded' }
  | { readonly state: 'failed'; readonly message: string };

interface ReloadAdmission {
  run(): Promise<void>;
  // Set only for a message that runs the rules; one without it still runs after a failed reload, on the rules the host kept.
  refuse?: (message: string) => void;
}

export interface RulesReloadQueue extends HostWorkGate {
  saved(file: string): Promise<void>;
  admit(message: ReloadAdmission): Promise<void>;
  readonly reloadPending: boolean;
  hold(work: () => void | Promise<void>): void;
}

export function gateOf(queue: () => RulesReloadQueue): HostWorkGate {
  return {
    get reloadPending() {
      return queue().reloadPending;
    },
    hold: (work) => queue().hold(work),
  };
}

// A fire still waiting in the gate when the timer is re-armed or disarmed never runs, so a closed world or a moved-on step is left alone.
export function heldClock(clock: WorldHostClock, gate: Pick<HostWorkGate, 'hold'>): WorldHostClock {
  let armed = 0;
  return {
    now: () => clock.now(),
    yieldTurn: () => clock.yieldTurn(),
    arm(delayMs, fire) {
      const timer = ++armed;
      clock.arm(delayMs, () =>
        gate.hold(() => {
          if (armed === timer) fire();
        }),
      );
    },
  };
}

type Settled = { readonly ok: true } | { readonly ok: false; readonly message: string };

interface Held {
  readonly message: ReloadAdmission;
  readonly done: () => void;
  readonly failed: (error: unknown) => void;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function say(message: string, error: unknown): void {
  console.error(styleText('red', `  ${message}`), ...(error instanceof RulesError ? [`\n${error.stack}`] : []));
}

export function createRulesReloadQueue<R>(args: {
  what: 'table' | 'world';
  load: () => Promise<R>;
  adopt: (rules: R) => Promise<void>;
  tell: (notice: RulesReloadNotice) => void;
}): RulesReloadQueue {
  let pending = 0;
  let announced = false;
  let draining = false;
  const held: Held[] = [];
  let reloading: Promise<void> = Promise.resolve();

  const reload = async (file: string): Promise<Settled> => {
    console.log(styleText('dim', `\n  ${file} changed -- reloading the ${args.what}'s rules...`));
    let rules: R;
    try {
      rules = await args.load();
    } catch (error) {
      const message = `Your edited rules did not load, so this ${args.what} is still running the ones it had: ${messageOf(error)}`;
      say(message, error);
      return { ok: false, message };
    }
    try {
      await args.adopt(rules);
    } catch (error) {
      const message = messageOf(error);
      say(message, error);
      return { ok: false, message };
    }
    return { ok: true };
  };

  const drain = async (settled: Settled): Promise<void> => {
    draining = true;
    try {
      while (pending === 0 && held.length > 0) {
        const next = held.shift()!;
        if (!settled.ok && next.message.refuse !== undefined) {
          next.message.refuse(settled.message);
          next.done();
          continue;
        }
        try {
          await next.message.run();
          next.done();
        } catch (error) {
          next.failed(error);
        }
      }
    } finally {
      draining = false;
    }
    if (pending > 0) return;
    announced = false;
    args.tell(settled.ok ? { state: 'reloaded' } : { state: 'failed', message: settled.message });
  };

  const admit = (message: ReloadAdmission): Promise<void> => {
    if (pending === 0 && !draining && held.length === 0) return message.run();
    return new Promise<void>((done, failed) => held.push({ message, done, failed }));
  };

  return {
    get reloadPending() {
      return pending > 0;
    },

    saved(file) {
      pending += 1;
      if (!announced) {
        announced = true;
        args.tell({ state: 'reloading' });
      }
      reloading = reloading.then(async () => {
        const settled = await reload(file);
        pending -= 1;
        if (pending === 0) await drain(settled);
      });
      return reloading;
    },

    admit,

    hold(work) {
      admit({ run: async () => work() }).catch((error: unknown) =>
        console.error(styleText('red', `  [boardsmith dev] the ${args.what}'s own work failed: ${messageOf(error)}`)),
      );
    },
  };
}
