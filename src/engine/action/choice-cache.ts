// Filed under the earlier picks the callbacks actually read, so a list that ignores a pick is worked out once.
import { isElement } from '../element/game-element.js';
import { answersReusable } from '../element/state-version.js';
import type { Game } from '../element/game.js';
import type { ActionContext, Selection } from './types.js';

interface Answer {
  reads: ReadonlyMap<string, string> | string;
  candidates: readonly unknown[];
}

interface Answers {
  version: number;
  bySelection: Map<Selection, Map<number | undefined, Answer[]>>;
}

const answersByGame = new WeakMap<Game, Answers>();

export function reusedCandidates<T>(
  selection: Selection,
  context: ActionContext,
  workOut: (context: ActionContext) => T[],
): T[] {
  const { game } = context;
  if (!answersReusable(game._ctx)) return workOut(context);

  const known = answersFor(game, selection, context.player?.seat);
  const found = known.find((answer) => answerFits(answer, context.args));
  if (found) return found.candidates as T[];

  const reading = readingArgs(context.args);
  const flowReads = game._ctx._flowStateReads;
  const candidates = workOut({ ...context, args: reading.args });
  // An answer that read the flow's position is not filed: the version does not follow the flow.
  if (game._ctx._flowStateReads !== flowReads) return candidates;
  const reads = reading.readsKey();
  if (reads !== undefined) known.push({ reads, candidates });
  return candidates;
}

function answersFor(game: Game, selection: Selection, seat: number | undefined): Answer[] {
  const version = game._ctx._stateVersion;
  let answers = answersByGame.get(game);
  if (answers?.version !== version) {
    answers = { version, bySelection: new Map() };
    answersByGame.set(game, answers);
  }
  let bySeat = answers.bySelection.get(selection);
  if (!bySeat) answers.bySelection.set(selection, (bySeat = new Map()));
  let known = bySeat.get(seat);
  if (!known) bySeat.set(seat, (known = []));
  return known;
}

function answerFits(answer: Answer, args: Record<string, unknown>): boolean {
  if (typeof answer.reads === 'string') return keyOf(args) === answer.reads;
  for (const [name, key] of answer.reads) {
    if (keyOf(args[name]) !== key) return false;
  }
  return true;
}

function readingArgs(args: Record<string, unknown>): {
  args: Record<string, unknown>;
  readsKey: () => ReadonlyMap<string, string> | string | undefined;
} {
  const read = new Set<string>();
  let readAll = false;
  let wrote = false;
  const proxy = new Proxy(args, {
    get(target, name, receiver) {
      if (typeof name === 'string') read.add(name);
      return Reflect.get(target, name, receiver);
    },
    has(target, name) {
      if (typeof name === 'string') read.add(name);
      return Reflect.has(target, name);
    },
    getOwnPropertyDescriptor(target, name) {
      if (typeof name === 'string') read.add(name);
      return Reflect.getOwnPropertyDescriptor(target, name);
    },
    ownKeys(target) {
      readAll = true;
      return Reflect.ownKeys(target);
    },
    set(target, name, value, receiver) {
      wrote = true;
      return Reflect.set(target, name, value, receiver);
    },
    defineProperty(target, name, attributes) {
      wrote = true;
      return Reflect.defineProperty(target, name, attributes);
    },
    deleteProperty(target, name) {
      wrote = true;
      return Reflect.deleteProperty(target, name);
    },
  });
  return {
    args: proxy,
    readsKey: () => {
      if (wrote) return undefined;
      if (readAll) return keyOf(args);
      const keys = new Map<string, string>();
      for (const name of read) {
        const key = keyOf(args[name]);
        if (key === undefined) return undefined;
        keys.set(name, key);
      }
      return keys;
    },
  };
}

function keyOf(value: unknown): string | undefined {
  if (typeof value === 'object' && value !== null) return objectKey(value);
  if (value === undefined) return 'u';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'bigint') return `${value}n`;
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return String(value);
  return undefined;
}

function objectKey(value: object): string | undefined {
  if (isElement(value)) return `#${value.id}`;
  if (Array.isArray(value)) return joinKeys('[', value.map(keyOf), ']');
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return undefined;
  const entries = Object.keys(value)
    .sort()
    .map((name) => {
      const key = keyOf((value as Record<string, unknown>)[name]);
      return key === undefined ? undefined : `${JSON.stringify(name)}:${key}`;
    });
  return joinKeys('{', entries, '}');
}

function joinKeys(open: string, keys: (string | undefined)[], close: string): string | undefined {
  return keys.includes(undefined) ? undefined : `${open}${keys.join(',')}${close}`;
}
