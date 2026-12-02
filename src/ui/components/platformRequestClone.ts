import { isRef, unref, toRaw } from 'vue';
import { flowBoundaryKey, type BoundaryKeyState } from '../../engine/flow/boundary-key.js';

export function assertCloneable(op: string, payload: unknown): void {
  try {
    structuredClone(payload);
  } catch {
    throw new Error(
      `platformRequest('${op}'): payload is not structured-cloneable — a game-element ` +
      `object likely leaked into the op args. Pass plain ids/values, not live elements.`
    );
  }
}

function deepUnwrap(value: unknown, seen: WeakMap<object, unknown>): unknown {
  if (isRef(value)) value = unref(value);
  const raw = value && typeof value === 'object' ? toRaw(value as object) : value;
  if (raw === null || typeof raw !== 'object') return raw;
  if (seen.has(raw as object)) return seen.get(raw as object);

  if (Array.isArray(raw)) {
    const out: unknown[] = [];
    seen.set(raw as object, out);
    for (const item of raw) out.push(deepUnwrap(item, seen));
    return out;
  }

  const proto = Object.getPrototypeOf(raw);
  if (proto === Object.prototype || proto === null) {
    const out: Record<string, unknown> = {};
    seen.set(raw as object, out);
    for (const key of Object.keys(raw as Record<string, unknown>)) {
      out[key] = deepUnwrap((raw as Record<string, unknown>)[key], seen);
    }
    return out;
  }

  return raw;
}

// renderedFlowState is required so no submission leaves without its round; null is refused by the engine, never defaulted.
export function toCloneablePayload<T extends object>(
  op: string,
  payload: T,
  renderedFlowState: BoundaryKeyState | null | undefined,
): T & { boundaryKey: string } {
  const stamped = { ...payload, boundaryKey: flowBoundaryKey(renderedFlowState) };
  const plain = deepUnwrap(stamped, new WeakMap()) as T & { boundaryKey: string };
  assertCloneable(op, plain);
  return plain;
}
