// Each partition is its own key, so a read is a point read and a checkpoint writes only the dirty set.
import type { WorldGenesis, WorldSerialized } from "./runner.js";
import { worldRefusal } from "./refusals.js";
import { NOTICE_SCOPE } from "./notices.js";
import type { WorldBudgets } from "./budgets.js";

// Narrow because the name becomes a storage key on every host; a name needing escaping would store differently.
const PARTITION_NAME_PATTERN = /^[A-Za-z0-9._:@/-]+$/;

// Names come from an untrusted bundle, and these reach inherited accessors when assigned into a plain record.
const PROTOTYPE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const PARTITION_NAME_MAX_LENGTH = 128;

/** Refuse a name no store may hold, with the reason and the alternative. */
export function assertStorablePartitionName(name: string): void {
  if (name.length === 0) {
    throw worldRefusal("invalid-partition-name", "A partition name cannot be empty.");
  }
  if (name.length > PARTITION_NAME_MAX_LENGTH) {
    throw worldRefusal(
      "invalid-partition-name",
      `The partition name ${JSON.stringify(name.slice(0, 32))}... is ${name.length} characters, ` +
        `over the ${PARTITION_NAME_MAX_LENGTH}-character limit.`,
    );
  }
  if (!PARTITION_NAME_PATTERN.test(name)) {
    throw worldRefusal(
      "invalid-partition-name",
      `The partition name ${JSON.stringify(name)} contains characters a partition name may not: ` +
        `use letters, digits, and any of . _ : @ / -`,
    );
  }
  // Reserved: a notice reaches a seat as an event on this scope, so a partition of that name would collide on the wire.
  if (name === NOTICE_SCOPE) {
    throw worldRefusal(
      "invalid-partition-name",
      `A partition may not be named ${JSON.stringify(name)}. That name is the scope a seat's ` +
        `notices are delivered on, so a room by that name would be indistinguishable from a ` +
        `notice. Rename it -- "${name}s" or "world/${name}" both work.`,
    );
  }
  if (PROTOTYPE_KEYS.has(name)) {
    throw worldRefusal(
      "invalid-partition-name",
      `A partition may not be named ${JSON.stringify(name)}. That name is reserved by JavaScript ` +
        `objects, and a partition carrying it does not store: writing it into a plain record ` +
        `either silently does nothing or replaces the record's prototype, so the partition would ` +
        `disappear from checkpoints with no error at all. Rename it -- "${name}s" or ` +
        `"world/${name}" both work.`,
    );
  }
}

const encoder = new TextEncoder();

/** What a string weighs where it is actually stored. */
export function partitionBytes(json: string): number {
  return encoder.encode(json).length;
}

/**
 * Refuse a partition that has outgrown what one storage value may hold, and
 * answer its size in UTF-8 bytes.
 *
 * Game-owned: the budget is the host's, but what a partition contains is the
 * bundle's, so the refusal is written for the game author and never parks the
 * world. Measured in UTF-8 bytes rather than characters, because that is what
 * storage holds.
 */
export function assertPartitionWithinBudget(
  name: string,
  json: string,
  budgets: WorldBudgets,
): number {
  const bytes = partitionBytes(json);
  if (bytes <= budgets.partitionMaxBytes) return bytes;
  throw worldRefusal(
    "partition-too-large",
    `Partition ${JSON.stringify(name)} serializes to ${bytes} bytes, over the ` +
      `${budgets.partitionMaxBytes}-byte limit one partition may hold. A partition is written as ` +
      `a single storage value and the storage layer refuses one much past this, so the world ` +
      `cannot be made durable while this partition is this big. Split it: move what has ` +
      `accumulated -- a market's listings, a room's log -- into partitions of its own, which is ` +
      `also what makes a command that touches it cost one room again instead of the whole ` +
      `collection.`,
  );
}

/**
 * A store that can be written as well as read.
 *
 * Creation and checkpoint are separate operations because only creation
 * decides a partition's parent: an upsert would let a checkpoint silently
 * re-parent a partition.
 */
export interface WorldPartitionWriter {
  /**
   * Create every partition a genesis produced, in one write.
   *
   * `genesis` is the whole of what `WorldRunnerHandle.genesis()` answered: the
   * partitions and the world's id allocation stamp. Both must land together, or
   * the next host mints ids these bytes already own.
   *
   * All-or-nothing: check every name and every size before writing anything, and
   * write whatever flag records that the world has launched in the same commit. A
   * retry then finds either an empty world or a launched one, never a
   * half-launched world that every later genesis is wedged on.
   *
   * A host may add its own data to the same write; the contract requires only that
   * the partitions and the stamp land together.
   */
  createAll(genesis: WorldGenesis): Promise<void>;
  /**
   * Write exactly what a checkpoint serialized, and the stamp it minted under.
   *
   * `checkpoint` is `runner.serialize(dirty)` whole: `partitions` is
   * `name -> json` over the accumulated dirty set, and `nextElementId` is the
   * world's id allocation as of those bytes. An implementation refuses a name it
   * has neither read nor created (`checkpoint-unknown-partition`), because it does
   * not know where that subtree hangs.
   *
   * One commit, however many keys it takes, with the stamp in it. A prefix of the
   * dirty set, or the bytes without the stamp, is a corruption nothing downstream
   * can detect.
   */
  writeCheckpoint(checkpoint: WorldSerialized): Promise<void>;
}
