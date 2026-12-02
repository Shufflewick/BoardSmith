import { expect } from 'vitest';
import { defineComponent, getCurrentInstance, h } from 'vue';

let reached: Set<PropertyKey> | undefined;

export const KeyProbe = defineComponent({
  name: 'KeyProbe',
  setup() {
    const keys = new Set<PropertyKey>();
    // A component's `provides` inherits from its parent's by prototype, so the chain holds every injectable key.
    let provides: object | null = (getCurrentInstance() as unknown as { provides: object }).provides;
    while (provides) {
      for (const key of Reflect.ownKeys(provides)) keys.add(key);
      provides = Object.getPrototypeOf(provides) as object | null;
    }
    reached = keys;
    return () => h('div', { class: 'probe' });
  },
});

export async function keysProbedIn(where: string, mountProbe: () => Promise<unknown>): Promise<Set<PropertyKey>> {
  reached = undefined;
  await mountProbe();
  if (!reached) throw new Error(`${where} never mounted the probe board, so there is nothing to compare`);
  return reached;
}

function describeKey(key: PropertyKey): string {
  return typeof key === 'symbol' ? (key.description ?? key.toString()) : String(key);
}

// The board zoom is the shell's own magnifier; a board with no shell above it reads a zoom of 1.
const SHELL_ONLY = new Set(['boardsmith:board-zoom']);

function keysMissingFrom(from: Set<PropertyKey>, other: Set<PropertyKey>): string[] {
  return [...from]
    .filter((key) => !other.has(key))
    .map(describeKey)
    .filter((name) => !SHELL_ONLY.has(name))
    .sort();
}

export function expectSameKeysAsTheShell(
  shellKeys: Set<PropertyKey>,
  stubKeys: Set<PropertyKey>,
  shellProvides: readonly string[],
): void {
  expect({
    onlyTheShellProvides: keysMissingFrom(shellKeys, stubKeys),
    onlyTheStubProvides: keysMissingFrom(stubKeys, shellKeys),
  }).toEqual({ onlyTheShellProvides: [], onlyTheStubProvides: [] });
  expect([...shellKeys].map(describeKey)).toEqual(expect.arrayContaining([...shellProvides]));
}

export function namesOf(keys: Iterable<PropertyKey>): string[] {
  return [...keys]
    .map(describeKey)
    .filter((name) => !SHELL_ONLY.has(name))
    .sort();
}

// A stub that resolves holds a mounted tree, which a failed `rejects` assertion would try to print whole.
export async function refusal(attempt: Promise<unknown>): Promise<string> {
  return attempt.then(
    () => 'it did not refuse',
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
}
