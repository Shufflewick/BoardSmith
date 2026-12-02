// An attribute write has no chokepoint, so one made outside changing() is not seen until the next change that is.
import { isDevMode } from '../../utils/dev.js';
import type { ElementContext } from './types.js';

// The flow asks for a step's choices before it publishes that step, so an answer that read flow state is not kept.
export function flowStateRead(ctx: ElementContext): void {
  ctx._flowStateReads++;
}

// World mode must find every element through the tree, since handing one out is what marks its partition.
export function answersReusable(ctx: ElementContext): boolean {
  return !isDevMode() && ctx._worldMode !== true && ctx._changingDepth === 0;
}

const remembered = new WeakMap<ElementContext, { version: number; values: Map<string, unknown> }>();

export function oncePerState<T>(ctx: ElementContext, key: string, workOut: () => T): T {
  const kept = answersReusable(ctx) ? keptNow(ctx) : undefined;
  if (kept?.values.has(key)) return kept.values.get(key) as T;
  const version = ctx._stateVersion;
  const flowReads = ctx._flowStateReads;
  const value = workOut();
  refuseChangeSince(ctx, version, `oncePerState("${key}")`, 'make the change in an action or a flow step.');
  if (Array.isArray(value) || isPlainObject(value)) Object.freeze(value);
  if (kept && ctx._flowStateReads === flowReads) kept.values.set(key, value);
  return value;
}

export function refuseChangeSince(ctx: ElementContext, version: number, who: string, advice: string): void {
  if (ctx._stateVersion === version) return;
  throw new Error(
    `${who}: its work changed the game (created, moved or removed an element, drew from game.random, ` +
      `or wrote through actionTempState). It must only read the game; ${advice}`,
  );
}

function keptNow(ctx: ElementContext): { version: number; values: Map<string, unknown> } {
  let kept = remembered.get(ctx);
  if (kept?.version !== ctx._stateVersion) remembered.set(ctx, (kept = { version: ctx._stateVersion, values: new Map() }));
  return kept;
}

function isPlainObject(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function stateChanged(ctx: ElementContext): void {
  ctx._stateVersion++;
}

export function changing<T>(ctx: ElementContext, run: () => T): T {
  ctx._changingDepth++;
  try {
    return run();
  } finally {
    ctx._changingDepth--;
    stateChanged(ctx);
  }
}

export function actingFor<T>(ctx: ElementContext, seat: number, run: () => T): T {
  const outer = ctx._actingSeat;
  ctx._actingSeat = seat;
  try {
    return changing(ctx, run);
  } finally {
    ctx._actingSeat = outer;
  }
}
