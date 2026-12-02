// The one validator: ShufflewickPub's game Durable Object re-exports this file and boardsmith dev runs it too, so never fork a second copy (#41).
import { isRecord } from "../utils/is-record.js";

/** Reserved gameOptions key carrying the store INTO a session, and reserved
 *  Game-root attribute carrying a commit OUT of one. Deliberately the same
 *  word in both directions: it is one channel. */
// @platform-limit PERSIST_KEY
export const PERSIST_KEY = "persist";

/**
 * The PRIVATE half of the same channel (#3): the reserved Game-root attribute
 * a game sets to commit something no one but the host may see. The engine
 * keeps it out of every view and hands it to the host as
 * `persistCommit.private` (#527).
 */
// @platform-limit PERSIST_PRIVATE_KEY
export const PERSIST_PRIVATE_KEY = "persistPrivate";

/**
 * The key prefix that makes a campaign-store entry SEALED to one player
 * (epic #24): `player:<playerKey>/<key>`, where `<playerKey>` is the opaque
 * per-game player key the host chose (see {@link PersistPlayer}). Convex owns
 * the rule's substance -- which sessions such a row reaches, and which commits may write one
 * (`convex/persistenceQuotas.ts:PLAYER_KEY_PREFIX` is the authoritative
 * declaration). This copy exists for the single clause only this worker can
 * enforce: a sealed key arriving on the PUBLIC `persist` attribute is a
 * contradiction -- the public channel is for records anyone may see -- and the
 * channel an entry rode is unknowable once the two are merged for the wire.
 *
 * Declared in both units because `games/` and `convex/` cannot import from
 * each other; `scripts/platform-limits.test.mjs` holds the two spellings
 * equal mechanically.
 */
// @platform-limit PLAYER_KEY_PREFIX
export const PLAYER_KEY_PREFIX = "player:";

/**
 * Wire ceiling on one serialized commit, measured in the Durable Object
 * BEFORE the request leaves the worker -- the same discipline
 * `END_STATE_BYTE_CAP` applies to `plays.endState`, and for the same reason:
 * an oversized payload should never be put on the wire at all.
 *
 * The real quotas -- per entry, per game, per commit, and the key rules --
 * live in `convex/persistenceQuotas.ts` and are enforced authoritatively by
 * `convex/gamePersistence.ts:stageCommit`. This one earns its keep by bounding
 * the request itself, which Convex cannot do from the far end. It is not a
 * copy of a Convex number: it is the wire's own ceiling.
 *
 * 2MiB is `convex/persistenceQuotas.ts:PERSIST_MAX_TOTAL_BYTES_PER_CAMPAIGN`,
 * the most a whole store may hold: anything past it is malformed or runaway
 * rather than merely large. ShufflewickPub's
 * `scripts/persistence-conformance.test.mjs` holds it at or under that total.
 * A legal commit is far smaller -- Convex stages at most
 * `PERSIST_MAX_ENTRIES_PER_COMMIT` entries of at most 8KB each -- so this
 * ceiling is never what refuses a well-formed game.
 *
 * It measures `JSON.stringify(entries)`, and each entry's `value` is ALREADY a
 * JSON string, so every quote inside a persisted record is escaped a second
 * time on the way out.
 *
 * Still far under Convex's 16MiB per-mutation argument ceiling, which is the
 * wall behind this one.
 */
export const PERSIST_MAX_COMMIT_BYTES = 2 * 1024 * 1024;

// Copies of convex/persistenceQuotas.ts so boardsmith dev refuses what production refuses (#949); ShufflewickPub's platform-limits test holds the marked ones equal.
// @platform-limit PERSIST_MAX_ENTRIES_PER_COMMIT
const PERSIST_MAX_ENTRIES_PER_COMMIT = 25;
// @platform-limit PERSIST_MAX_KEY_LENGTH
const PERSIST_MAX_KEY_LENGTH = 128;
const PERSIST_KEY_PATTERN = /^[A-Za-z0-9._:@/-]+$/;

/**
 * One entry as it goes to Convex: `value` already serialized, or `null` to
 * delete the key.
 *
 * `schemaTag` is the GAME's own metadata. The platform stores it, hands it
 * back verbatim on the way in, and COMPARES IT TO NOTHING -- see
 * `PersistedEntry` below and this file's `## Schema drift` section.
 *
 * A `null` value is a deletion of a persisted key -- in every scope and for
 * every session kind. There is no commit shape that refuses one: the round
 * era's order packages, the one case that did, went with the round
 * architecture (ShufflewickPub #47).
 */
export interface PersistCommitEntry {
  key: string;
  value: string | null;
  schemaTag?: string;
}

/**
 * One entry as the bundle receives it: `value` parsed back into plain JSON.
 *
 * ## Schema drift is the GAME's read-time concern -- `schemaTag` is a
 * ## DOCUMENTED NON-GATE
 *
 * The platform round-trips `schemaTag` byte-for-byte and never compares it to
 * anything: there is no migration hook, no compatibility check and no version
 * gate on it, anywhere. That is deliberate. The platform has no authoritative
 * notion of a game's "current" schema tag without parsing game semantics out
 * of a manifest -- exactly what value opacity forbids -- and it could not
 * migrate an opaque string if it wanted to. A platform-side equality gate
 * would refuse every pre-bump entry on the first tag change and present to
 * this bundle as an EMPTY STORE, which is precisely the wipe-vs-miss
 * confusion `toStartPayload`'s null contract exists to prevent.
 *
 * A game therefore migrates at read time, with two facts: the `schemaTag` it
 * wrote itself, and `gameVersion` -- the version of the game that wrote the
 * entry, stamped by the platform from the session and never by the game. Both
 * are per-entry, so old and new records legitimately coexist during a
 * game-authored migration.
 *
 * What bounds drift over a months-long campaign is the campaign's VERSION PIN
 * (`campaigns.gameVersion`), which every session of the campaign runs against
 * and which only a deliberate publisher re-pin moves -- not a tag the platform
 * checks.
 */
export interface PersistedEntry {
  key: string;
  value: unknown;
  schemaTag?: string;
  gameVersion?: string;
  writtenAt: number;
}

/**
 * What `gameOptions.persist` carries into a session.
 *
 * `sessionKey` is the session's own id, and it is here for one specific
 * reason: without it a game has no collision-free way to name an APPEND. Every
 * write is a keyed upsert, so two sessions that both want to add a row have to
 * agree on distinct keys without being able to talk to each other. The session
 * id is the one value that is unique per play and known to the platform, so
 * handing it over turns "append a row" into a correct operation
 * (`key: \`death:${sessionKey}\``) instead of a race. It is not a secret: the
 * player already has it in their URL.
 *
 * There is deliberately nothing here beyond the store, the session's own id
 * and its seats. A resident world's SHARED state is the world object's own
 * partitions and never rides this payload; what a session is handed is the
 * store it may see, which is the shared rows plus its own players' sealed
 * ones.
 */
export interface PersistStartPayload {
  entries: PersistedEntry[];
  sessionKey: string;
  players: PersistPlayer[];
}

/**
 * ONE SEAT, AND THE TOKEN ITS SEALED ROWS ARE NAMED AFTER.
 *
 * WHY THIS IS HERE AT ALL. A sealed row is `player:<playerKey>/<key>`, readable
 * only by a session that player is seated at. Without this array a mission
 * could not spell one: the store is the only other thing it is handed, so the
 * only way to name a sealed key would be to already hold a sealed key. A
 * campaign's FIRST mission holds none, so the capability
 * ShufflewickPub's campaigns guide leads with was unreachable in the mode it was written
 * for. Issue #40's campaign example is what surfaced that -- prose could not.
 *
 * `playerId` is the same opaque token every other per-player handle carries:
 * one vocabulary across every mode, so a bundle that learns a token in one
 * place may use it in another. It is an opaque, stable, per-game player key
 * chosen by the host. A game must not assume it is an account id, and must not
 * parse it.
 *
 * IT IS NULL FOR A SEAT WITH NO ACCOUNT BEHIND IT -- a bot, or a guest. Null
 * rather than an absent entry, so a game indexing seats gets an honest "this
 * seat cannot own a sealed row" instead of the next player's token. A guest is
 * null deliberately and not as an oversight: their rows would be sealed to an
 * identity that ceases to exist, so nobody could ever read or delete them.
 */
export interface PersistPlayer {
  seat: number;
  playerId: string | null;
}

/**
 * What a game asked the host to store, as the op result carries it
 * (`StateEnvelope.persistCommit`): the values of the reserved `persist` and
 * `persistPrivate` game-root attributes, serialized, each absent when the game
 * has not set it. Validated only when it is committed, by
 * {@link readPersistCommit}.
 */
export interface PersistCommit {
  public?: unknown;
  private?: unknown;
}

/**
 * The outcome of reading a game's commit.
 *
 * `absent` and `invalid` are separate on purpose. A game that opts into
 * persistence but ends a particular play with nothing to record is normal and
 * must be silent. A game that emits a MALFORMED `persist` attribute has a bug
 * its publisher needs told about, and quietly treating it as "nothing to
 * write" is how a hall of fame stays empty for a month while everyone assumes
 * it works.
 */
export type PersistCommitResult =
  | { kind: "absent" }
  | { kind: "ok"; entries: PersistCommitEntry[] }
  | { kind: "invalid"; reason: string };

/**
 * Read and serialize the commit a finished game is asking the platform to
 * store, across BOTH channels.
 *
 * Deliberately ONE function taking BOTH sources rather than two callable
 * halves: a caller that read the public channel and forgot the private one
 * would drop a campaign's sealed state silently, and a caller that sent them
 * as two commits would give up the transactional all-or-nothing that
 * the stage/settle pair provides. There is one store and one commit; two
 * ways in.
 *
 * `commit` is the op result's `persistCommit`: both attribute values, read
 * off the game root by the engine, so this file never looks inside a view.
 *
 * Serialization happens HERE, not in the game and not in Convex. `value` is
 * stored as a JSON STRING for the identical reason `plays.endState` is one:
 * Convex reserves `$`-prefixed field names inside documents and every
 * BoardSmith element carries a `$type` discriminator, so a structurally-sent
 * value fails argument validation for exactly the games most likely to put a
 * game element in a record. Doing it here means the bundle deals in plain
 * JSON in both directions and never learns that the constraint exists.
 */
export function readPersistCommit(commit: PersistCommit): PersistCommitResult {
  const publicRaw = channelEntries(commit.public, PERSIST_KEY);
  if (typeof publicRaw === "string") return { kind: "invalid", reason: publicRaw };
  const privateRaw = channelEntries(commit.private, PERSIST_PRIVATE_KEY);
  if (typeof privateRaw === "string") return { kind: "invalid", reason: privateRaw };

  const count = publicRaw.length + privateRaw.length;
  if (count === 0) return { kind: "absent" };
  // Convex counts the merged commit before any per-entry check (convex/gamePersistence.ts validateCommitShape).
  if (count > PERSIST_MAX_ENTRIES_PER_COMMIT) {
    return {
      kind: "invalid",
      reason:
        `A game-over commit may carry at most ${PERSIST_MAX_ENTRIES_PER_COMMIT} entries, ` +
        `got ${count}. Write fewer, larger records, or spread them across sessions.`,
    };
  }

  const publicSide = parseEntries(publicRaw, PERSIST_KEY);
  if (publicSide.kind !== "ok") return publicSide;
  const privateSide = parseEntries(privateRaw, PERSIST_PRIVATE_KEY);
  if (privateSide.kind !== "ok") return privateSide;
  const publicEntries = publicSide.entries;
  const privateEntries = privateSide.entries;

  const collision = crossChannelCollision(publicEntries, privateEntries);
  if (collision) {
    return {
      kind: "invalid",
      reason:
        `the key "${collision}" is written by BOTH the public "${PERSIST_KEY}" attribute and ` +
        `the private "${PERSIST_PRIVATE_KEY}" one, so which value survives would depend on ` +
        `commit order. Nothing was written. Give the two records distinct keys, or write the ` +
        `key on one channel only`,
    };
  }

  const entries = [...publicEntries, ...privateEntries];
  const bytes = new TextEncoder().encode(JSON.stringify(entries)).length;
  if (bytes > PERSIST_MAX_COMMIT_BYTES) {
    return {
      kind: "invalid",
      reason:
        `the serialized commit is ${bytes} bytes across both the "${PERSIST_KEY}" and ` +
        `"${PERSIST_PRIVATE_KEY}" channels, over this worker's ` +
        `${PERSIST_MAX_COMMIT_BYTES}-byte wire ceiling, so it was not sent. Write fewer or ` +
        `smaller records at game over`,
    };
  }
  return { kind: "ok", entries };
}

// The entry cap and byte ceiling are not applied per channel: they bound the whole commit, which carries both channels.
function channelEntries(raw: unknown, attributeName: string): unknown[] | string {
  if (raw === undefined || raw === null) return [];
  if (!isRecord(raw)) {
    return `the game's "${attributeName}" attribute must be an object of the form { entries: [...] }`;
  }
  if (!Array.isArray(raw.entries)) {
    return `the game's "${attributeName}.entries" must be an array of { key, value } records`;
  }
  return raw.entries;
}

function parseEntries(rawEntries: unknown[], attributeName: string): PersistCommitResult {
  const entries: PersistCommitEntry[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < rawEntries.length; i++) {
    const converted = toCommitEntry(rawEntries[i], i, attributeName);
    if (typeof converted === "string") return { kind: "invalid", reason: converted };
    const keyError = keyFormatError(converted.key);
    if (keyError) return { kind: "invalid", reason: keyError };
    const sealed = sealedKeyOnPublicChannel(converted.key, i, attributeName);
    if (sealed) return { kind: "invalid", reason: sealed };
    // Production's wording (convex/gamePersistence.ts validateCommitShape), so the dev store refuses what Convex refuses.
    if (seen.has(converted.key)) {
      return {
        kind: "invalid",
        reason:
          `A single commit names the key "${converted.key}" twice. One commit may write each key ` +
          `at most once -- merge the two records, or use distinct keys.`,
      };
    }
    seen.add(converted.key);
    entries.push(converted);
  }
  return { kind: "ok", entries };
}

// Messages copy Convex's wording in convex/gamePersistence.ts validateKey, so the dev store refuses what Convex refuses.
function keyFormatError(key: string): string | null {
  if (key.length === 0) return "An entry key must not be empty.";
  if (key.length > PERSIST_MAX_KEY_LENGTH) {
    return (
      `Entry key "${key.slice(0, 32)}..." is ${key.length} characters, over the ` +
      `${PERSIST_MAX_KEY_LENGTH}-character limit.`
    );
  }
  if (!PERSIST_KEY_PATTERN.test(key)) {
    return (
      `Entry key "${key}" contains characters that are not allowed. Keys may use ` +
      `letters, digits, and the characters . _ : @ / - only.`
    );
  }
  return null;
}

// Only this side can refuse a sealed key on the public channel: Convex receives both channels merged.
function sealedKeyOnPublicChannel(
  key: string,
  index: number,
  attributeName: string,
): string | null {
  if (attributeName !== PERSIST_KEY) return null;
  if (!key.startsWith(PLAYER_KEY_PREFIX)) return null;
  return (
    `${attributeName}.entries[${index}] writes the per-player key "${key}" on the ` +
    `public "${PERSIST_KEY}" attribute, which is for records anyone may see. Sealed ` +
    `"${PLAYER_KEY_PREFIX}" rows must be written on the private "${PERSIST_PRIVATE_KEY}" ` +
    `attribute instead`
  );
}

// Checked here, not left to Convex, because Convex's duplicate-key message would send a publisher looking in one attribute.
function crossChannelCollision(
  publicEntries: PersistCommitEntry[],
  privateEntries: PersistCommitEntry[],
): string | null {
  if (privateEntries.length === 0) return null;
  const publicKeys = new Set(publicEntries.map((entry) => entry.key));
  for (const entry of privateEntries) {
    if (publicKeys.has(entry.key)) return entry.key;
  }
  return null;
}

function commitEntryShapeError(raw: unknown, at: string): string | null {
  if (!isRecord(raw)) return `${at} must be an object with a "key" and a "value"`;
  if (typeof raw.key !== "string") return `${at}.key must be a string`;
  if (raw.schemaTag !== undefined && typeof raw.schemaTag !== "string") {
    return `${at}.schemaTag must be a string when present`;
  }
  if (raw.value === undefined) {
    return `${at}.value is missing. Use null to delete the key, or supply a JSON value to store`;
  }
  return null;
}

function buildCommitEntry(
  key: string,
  value: string | null,
  schemaTag: unknown,
): PersistCommitEntry {
  return { key, value, ...(schemaTag !== undefined ? { schemaTag: schemaTag as string } : {}) };
}

function toCommitEntry(
  raw: unknown,
  index: number,
  attributeName: string,
): PersistCommitEntry | string {
  const at = `${attributeName}.entries[${index}]`;
  const shapeError = commitEntryShapeError(raw, at);
  if (shapeError) return shapeError;

  const entry = raw as { key: string; value: unknown; schemaTag?: unknown };
  // A literal null is the delete instruction, distinct from the string "null", so a game can still store a null record.
  if (entry.value === null) return buildCommitEntry(entry.key, null, entry.schemaTag);

  const serialized = serialize(entry.value);
  if (serialized === null) {
    return `${at}.value is not JSON-serializable (a cycle, a function, or a BigInt)`;
  }
  return buildCommitEntry(entry.key, serialized, entry.schemaTag);
}

function serialize(value: unknown): string | null {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? null : text;
  } catch {
    return null;
  }
}

/**
 * Turn `gamePersistence:readForSession`'s answer into the payload injected
 * into gameOptions, parsing each stored value back into plain JSON.
 *
 * `null` in, `null` out: Convex answering `null` means "no such session",
 * which is NOT the same as a game with an empty store, and collapsing the two
 * would make a transient miss look to the bundle exactly like its hall of fame
 * having been wiped. The caller decides what to do with an absent answer; this
 * function refuses to decide for it. An entry whose stored value will not
 * parse is dropped individually, with the caller told which one -- one corrupt
 * row must not cost a game its entire history.
 *
 * `players` is the CALLER'S, not Convex's, and that is deliberate: the seat
 * roster is the Durable Object's own authoritative state, and re-deriving it
 * from a stored answer would make the tokens a game seals rows to depend on a
 * read that is allowed to fail.
 */
export function toStartPayload(
  value: unknown,
  sessionKey: string,
  players: PersistPlayer[],
): { payload: PersistStartPayload; dropped: string[] } | null {
  if (!isRecord(value) || !Array.isArray(value.entries)) return null;
  return rowsToStartPayload(value.entries, sessionKey, players);
}

/** {@link toStartPayload} once the answer is known to be a list of rows: each row parsed, or named in `dropped`. */
export function rowsToStartPayload(
  rows: readonly unknown[],
  sessionKey: string,
  players: PersistPlayer[],
): { payload: PersistStartPayload; dropped: string[] } {
  const entries: PersistedEntry[] = [];
  const dropped: string[] = [];
  for (const row of rows) {
    const entry = toPersistedEntry(row);
    if (entry) {
      entries.push(entry);
      continue;
    }
    if (isRecord(row) && typeof row.key === "string") dropped.push(row.key);
  }

  return { payload: { entries, sessionKey, players }, dropped };
}

function shapeTags(row: Record<string, unknown>): {
  schemaTag?: string;
  gameVersion?: string;
} {
  return {
    ...(typeof row.schemaTag === "string" ? { schemaTag: row.schemaTag } : {}),
    ...(typeof row.gameVersion === "string" ? { gameVersion: row.gameVersion } : {}),
  };
}

function parseStored(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

function toPersistedEntry(row: unknown): PersistedEntry | null {
  if (!isRecord(row)) return null;
  if (typeof row.key !== "string" || typeof row.value !== "string") return null;
  if (typeof row.writtenAt !== "number") return null;
  const parsed = parseStored(row.value);
  if (parsed.ok === false) return null;
  return {
    key: row.key,
    value: parsed.value,
    ...shapeTags(row),
    writtenAt: row.writtenAt,
  };
}
