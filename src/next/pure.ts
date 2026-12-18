import { isDevMode } from '../utils/dev.js';

const TRAP = Symbol('boardsmith ambient trap');

const RANDOM = 'Draw from the random the engine lends the rules (random.nextInt, random.shuffle) instead.';
const OUTSIDE = 'Rules may not read the clock, start timers or reach the network: keep anything they need in the game state.';

interface Ambient {
  readonly owner: () => object | undefined;
  readonly key: string;
  readonly what: string;
  readonly advice: string;
}

const AMBIENT: readonly Ambient[] = [
  { owner: () => Math, key: 'random', what: 'Math.random', advice: RANDOM },
  { owner: () => globalThis.crypto, key: 'getRandomValues', what: 'crypto.getRandomValues', advice: RANDOM },
  { owner: () => globalThis.crypto, key: 'randomUUID', what: 'crypto.randomUUID', advice: RANDOM },
  { owner: () => globalThis.performance, key: 'now', what: 'performance.now', advice: OUTSIDE },
  ...['setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask', 'fetch', 'WebSocket', 'XMLHttpRequest'].map((key) => ({ owner: () => globalThis, key, what: key, advice: OUTSIDE })),
];

function trap(label: string, what: string, advice: string): () => never {
  const refuse = () => {
    throw new Error(`${label} called ${what}. Rules must give the same result every time they run from the same state. ${advice}`);
  };
  return Object.assign(refuse, { [TRAP]: true });
}

// A Date made from a given time is pure; only the current time is refused.
function trappedDate(label: string): DateConstructor {
  const RealDate = Date;
  return new Proxy(RealDate, {
    apply: trap(label, 'the clock (Date())', OUTSIDE),
    construct: (target, args, newTarget) => (args.length === 0 ? trap(label, 'the clock (new Date())', OUTSIDE)() : Reflect.construct(target, args, newTarget)),
    get: (target, key, receiver) => (key === 'now' ? trap(label, 'Date.now', OUTSIDE) : Reflect.get(target, key, receiver)),
  });
}

function guarded<R>(label: string, run: () => R): R {
  const patched: { owner: object; key: string; before: PropertyDescriptor | undefined }[] = [];
  const patch = (owner: object, key: string, value: unknown) => {
    patched.push({ owner, key, before: Object.getOwnPropertyDescriptor(owner, key) });
    Object.defineProperty(owner, key, { value, configurable: true, writable: true });
  };
  try {
    for (const { owner, key, what, advice } of AMBIENT) {
      const found = owner();
      if (found !== undefined && key in found) patch(found, key, trap(label, what, advice));
    }
    patch(globalThis, 'Date', trappedDate(label));
    return run();
  } finally {
    for (const { owner, key, before } of patched.reverse()) {
      if (before) Object.defineProperty(owner, key, before);
      else delete (owner as Record<string, unknown>)[key];
    }
  }
}

/**
 * Runs game code as dev and test do: refused if it reaches the clock, randomness, timers or the
 * network, and run twice to catch a result that depends on anything outside the state. A
 * published bundle runs in production mode, where it runs once and unwatched.
 */
export function pure<R>(label: string, run: () => R): R {
  // Inside another check the outer one already watches, and names what the author called.
  if (!isDevMode() || (Math.random as { [TRAP]?: true })[TRAP]) return run();
  const first = guarded(label, run);
  const again = guarded(label, run);
  if (JSON.stringify(first) !== JSON.stringify(again)) {
    throw new Error(`${label} gave a different result when run twice from the same state, so it depends on something outside the game state, such as a module variable. Keep everything the rules remember in the game state.`);
  }
  return first;
}
