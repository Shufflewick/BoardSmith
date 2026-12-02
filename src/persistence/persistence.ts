// The one validator: ShufflewickPub's game Durable Object re-exports this file and boardsmith dev runs it too, so never fork a second copy (#41).
import { isRecord } from "../utils/is-record.js";

/** Reserved gameOptions key carrying the store INTO a session, and reserved
 *  Game-root attribute carrying a commit OUT of one. Deliberately the same
 *  word in both directions: it is one channel. */
// @platform-limit PERSIST_KEY
export const PERSIST_KEY = "persist";

/**
 * The private half of the same channel: the reserved Game-root attribute
 * a game sets to commit something no one but the host may see. The engine
 * keeps it out of every view and hands it to the host as
 * `persistCommit.private`.
 */
// @platform-limit PERSIST_PRIVATE_KEY
export const PERSIST_PRIVATE_KEY = "persistPrivate";

/**
 * The key prefix that seals a campaign-store entry to one player:
 * `player:<playerKey>/<key>`, where `<playerKey>` is the opaque per-game
 * player key the host chose (see {@link PersistPlayer}). A sealed key on the
 * public `persist` attribute is refused: the public channel is for records
 * anyone may see, so write sealed rows on `persistPrivate`.
 */
// @platform-limit PLAYER_KEY_PREFIX
export const PLAYER_KEY_PREFIX = "player:";

/**
 * Ceiling on one serialized commit: the UTF-8 size of `JSON.stringify(entries)`
 * across both channels, checked before the commit is sent. Each entry's
 * `value` is already a JSON string, so every quote inside a record is escaped
 * a second time. A legal commit is far smaller, so this never refuses a
 * well-formed game.
 */
export const PERSIST_MAX_COMMIT_BYTES = 2 * 1024 * 1024;

// Copies of convex/persistenceQuotas.ts so boardsmith dev refuses what production refuses (#949); ShufflewickPub's platform-limits test holds the marked ones equal.
// @platform-limit PERSIST_MAX_ENTRIES_PER_COMMIT
const PERSIST_MAX_ENTRIES_PER_COMMIT = 25;
// @platform-limit PERSIST_MAX_KEY_LENGTH
const PERSIST_MAX_KEY_LENGTH = 128;
const PERSIST_KEY_PATTERN = /^[A-Za-z0-9._:@/-]+$/;

/**
 * One entry as it goes to the platform: `value` already serialized, or `null`
 * to delete the key, in every scope and for every session kind.
 *
 * `schemaTag` is the game's own metadata: the platform stores it, hands it
 * back verbatim and compares it to nothing. See `PersistedEntry`.
 */
export interface PersistCommitEntry {
  key: string;
  value: string | null;
  schemaTag?: string;
}

/**
 * One entry as the bundle receives it: `value` parsed back into plain JSON.
 *
 * Schema drift is the game's concern at read time. The platform round-trips
 * `schemaTag` byte-for-byte and never compares it: there is no migration hook,
 * compatibility check or version gate. A game migrates when it reads, using
 * the `schemaTag` it wrote and `gameVersion`, the version of the game that
 * wrote the entry, stamped by the platform and never by the game. Both are per
 * entry, so old and new records can coexist. What bounds drift over a campaign
 * is its version pin, which only a publisher re-pin moves.
 */
export interface PersistedEntry {
  key: string;
  value: unknown;
  schemaTag?: string;
  gameVersion?: string;
  writtenAt: number;
}

/**
 * What `gameOptions.persist` carries into a session: the store it may see
 * (the shared rows plus its own players' sealed ones), the session's own id
 * and its seats.
 *
 * `sessionKey` lets a game name an append without collisions. Every write is
 * a keyed upsert, and the session id is unique per play, so
 * `key: \`death:${sessionKey}\`` cannot race another session. It is not a
 * secret: the player already has it in their URL.
 */
export interface PersistStartPayload {
  entries: PersistedEntry[];
  sessionKey: string;
  players: PersistPlayer[];
}

/**
 * One seat, and the token its sealed rows are named after.
 *
 * A sealed row is `player:<playerKey>/<key>`, readable only by a session that
 * player is seated at. This array is how a game spells one without already
 * holding a sealed key.
 *
 * `playerId` is an opaque, stable, per-game player key chosen by the host, the
 * same token every other per-player handle carries. A game must not assume it
 * is an account id, and must not parse it.
 *
 * It is null for a seat with no account behind it, a bot or a guest, so that
 * seat cannot own a sealed row. Null rather than absent, so indexing seats
 * never yields the next player's token.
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
 * `absent` and `invalid` are separate on purpose. A play that ends with
 * nothing to record is normal and silent. A malformed `persist` attribute is
 * a bug the publisher must be told about.
 */
export type PersistCommitResult =
  | { kind: "absent" }
  | { kind: "ok"; entries: PersistCommitEntry[] }
  | { kind: "invalid"; reason: string };

/**
 * Validate and serialize the commit a finished game asks the platform to
 * store, across both the public and private channels, as one all-or-nothing
 * commit.
 *
 * `commit` is the op result's `persistCommit`. Each `value` is serialized to a
 * JSON string here, so the bundle deals in plain JSON in both directions.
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
 * Turn the platform's `readForSession` answer into the payload injected into
 * gameOptions, parsing each stored value back into plain JSON.
 *
 * Returns `null` when the answer is not `{ entries: [...] }`, such as the
 * `null` that means no such session. That is not an empty store, and the
 * caller decides what to do with it. An entry whose stored value will not
 * parse is dropped and named in `dropped`, so one corrupt row does not cost a
 * game its history.
 *
 * `players` is the caller's own seat roster, never read from the answer.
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
