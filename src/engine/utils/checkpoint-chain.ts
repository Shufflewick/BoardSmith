// Records keyed by element id, so a move or shuffle changes only the elements it touched and their containers (#1939).
import { sha256 } from '../../utils/sha256.js';
import type { ElementJSON } from '../element/types.js';
import type {
  ActionCheckpoint,
  ActionCheckpointWindow,
  ElementRecord,
  HeadCheckpoint,
  OlderCheckpoint,
  SnapshotTree,
  TreeChanges,
} from './snapshot.js';

/** A window without its open picks, which `GameRunner` keeps beside it. */
export type CheckpointChain = Omit<ActionCheckpointWindow, 'openPicks'>;

type Records = Map<number, ElementRecord>;

class BrokenChain extends Error {}

function recordsOf(tree: SnapshotTree): Records {
  const records: Records = new Map();
  const add = (node: ElementJSON, pile?: readonly ElementJSON[]): number => {
    if (records.has(node.id)) {
      throw new Error(`The game holds two elements with id ${node.id}, so its undo checkpoint cannot be stored. This is a BoardSmith bug; please report it.`);
    }
    // Assigned over the spread keys, so each keeps its place in the text.
    const record = { ...node } as unknown as ElementRecord;
    records.set(node.id, record);
    if (node.children) record.children = node.children.map((child) => add(child));
    if (pile) record.pile = pile.map((child) => add(child));
    return node.id;
  };
  add(tree, tree.pile);
  return records;
}

function treeOf(records: Records, rootId: number): SnapshotTree {
  const building = new Set<number>();
  const build = (id: number, root: boolean): unknown => {
    const record = records.get(id);
    if (!record || building.has(id)) throw new BrokenChain();
    building.add(id);
    const node: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(record)) {
      const ids = key === 'children' || (root && key === 'pile');
      node[key] = ids ? (value as number[]).map((child) => build(child, false)) : value;
    }
    return node;
  };
  return build(rootId, true) as SnapshotTree;
}

function applyChanges(records: Records, changes: TreeChanges): void {
  for (const [id, record] of Object.entries(changes)) {
    if (record === null) records.delete(Number(id));
    else records.set(Number(id), record);
  }
}

function changesBetween(from: Records, to: Records): TreeChanges {
  const changes: TreeChanges = {};
  for (const [id, record] of to) {
    const was = from.get(id);
    if (was === undefined || JSON.stringify(was) !== JSON.stringify(record)) changes[id] = record;
  }
  for (const id of from.keys()) if (!to.has(id)) changes[id] = null;
  return changes;
}

function fingerprintOf(tree: SnapshotTree): string {
  return Array.from(sha256(new TextEncoder().encode(JSON.stringify(tree))), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function fieldsOf(checkpoint: ActionCheckpoint): ActionCheckpoint {
  const { flowState, winners, draw, places, sequence, randomState, messageCount } = checkpoint;
  return { flowState, winners, draw, places, sequence, randomState, messageCount };
}

/** A window of one checkpoint, `head`, at action count `baseIndex`. */
export function startChain(baseIndex: number, head: HeadCheckpoint): CheckpointChain {
  return { baseIndex, older: [], head };
}

/** `chain` with `head` captured one action after its newest checkpoint. */
export function pushHead(chain: CheckpointChain, head: HeadCheckpoint): CheckpointChain {
  const previous: OlderCheckpoint = {
    ...fieldsOf(chain.head),
    changes: changesBetween(recordsOf(head.state), recordsOf(chain.head.state)),
    fingerprint: fingerprintOf(chain.head.state),
  };
  return { baseIndex: chain.baseIndex, older: [...chain.older, previous], head };
}

/** `chain` with its newest checkpoint replaced by `head`, captured at the same action count. */
export function replaceHead(chain: CheckpointChain, head: HeadCheckpoint): CheckpointChain {
  const previous = chain.older.at(-1);
  if (!previous) return { ...chain, head };
  const records = recordsOf(chain.head.state);
  applyChanges(records, previous.changes);
  const relinked: OlderCheckpoint = { ...previous, changes: changesBetween(recordsOf(head.state), records) };
  return { baseIndex: chain.baseIndex, older: [...chain.older.slice(0, -1), relinked], head };
}

/** `chain` without its `count` oldest checkpoints. Never drops the newest. */
export function dropOldest(chain: CheckpointChain, count: number): CheckpointChain {
  return { baseIndex: chain.baseIndex + count, older: chain.older.slice(count), head: chain.head };
}

// Undefined when the changes name an element no record holds, or loop back on themselves.
function rebuiltTree(window: ActionCheckpointWindow, offset: number): SnapshotTree | undefined {
  const records = recordsOf(window.head.state);
  for (let i = window.older.length - 1; i >= offset; i--) applyChanges(records, window.older[i].changes);
  try {
    return treeOf(records, window.head.state.id);
  } catch (error) {
    if (error instanceof BrokenChain) return undefined;
    throw error;
  }
}

/**
 * The checkpoint at action count `index` with its whole tree, rebuilt from the
 * newest tree and checked against the fingerprint it was stored with, or
 * `null` when the window holds none there (`checkpointAt` says why).
 *
 * Throws, rather than return a different board, when the rebuilt tree does
 * not match.
 */
export function checkpointWithTree(window: ActionCheckpointWindow | undefined, index: number): HeadCheckpoint | null {
  if (!window || index < window.baseIndex) return null;
  const offset = index - window.baseIndex;
  if (offset === window.older.length) return window.head;
  const checkpoint = window.older[offset];
  if (!checkpoint) return null;
  const state = rebuiltTree(window, offset);
  if (state === undefined || fingerprintOf(state) !== checkpoint.fingerprint) {
    throw new Error(
      `The game at action ${index} cannot be restored: the board rebuilt from this saved game does not match the board it recorded there, ` +
      'so the saved game is damaged. Restore a later point, or start a new game.',
    );
  }
  return { ...fieldsOf(checkpoint), state };
}
