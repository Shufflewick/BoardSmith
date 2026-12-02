// The seal has no bypass on purpose: a bypass would let a commit pass locally that the platform refuses (ShufflewickPub #47).

import {
  PLAYER_KEY_PREFIX,
  readPersistCommit,
  rowsToStartPayload,
  type PersistCommit,
  type PersistCommitEntry,
  type PersistPlayer,
  type PersistStartPayload,
} from './persistence.js';

/** One row as the store holds it: `value` still a JSON string, exactly as the
 *  platform stores it and exactly as `rowsToStartPayload` expects to receive it. */
export interface StoredRow {
  key: string;
  value: string;
  schemaTag?: string;
  gameVersion?: string;
  writtenAt: number;
}

/** The store's whole contents, in the shape it is written to disk in. */
export interface PersistenceStoreState {
  rows: StoredRow[];
}

/** Why a commit was refused, in the game author's terms. `refused` carries the
 *  message the platform would have shown; there is deliberately no "partly
 *  applied" outcome, because the platform's commit is all-or-nothing. */
export type CommitOutcome = { ok: true; written: number } | { ok: false; reason: string };

export interface CommitRequest {
  /** The seats this session acts for, in `PersistPlayer` shape. This is the
   *  WHOLE of the session's sealed-write entitlement -- see the seal note in
   *  this file's header. A session acting for nobody may write nobody's
   *  sealed rows. */
  players: PersistPlayer[];
  /** What the finishing op returned as its `persistCommit`: both channels. */
  commit: PersistCommit;
  /** The version stamped onto every row this commit writes. The platform takes
   *  it from the session; `boardsmith dev` has no published version, so the dev
   *  host passes its own marker rather than inventing a plausible one. */
  gameVersion: string;
  now: () => number;
}

function actingTokens(players: PersistPlayer[]): Set<string> {
  return new Set(
    players.map((p) => p.playerId).filter((id): id is string => id !== null && id !== ''),
  );
}

/** The token a sealed key belongs to, or `null` when the key is not sealed.
 *  A key of exactly `player:` with no token and no `/` is NOT sealed to
 *  anybody, and is refused as malformed rather than read as public. */
export function sealedKeyOwner(key: string): string | null {
  if (!key.startsWith(PLAYER_KEY_PREFIX)) return null;
  const rest = key.slice(PLAYER_KEY_PREFIX.length);
  const slash = rest.indexOf('/');
  if (slash <= 0) return '';
  return rest.slice(0, slash);
}

export class PersistenceStore {
  private rows: StoredRow[];

  constructor(state?: Partial<PersistenceStoreState>) {
    this.rows = [...(state?.rows ?? [])];
  }

  /** The whole store, for writing to disk. A copy: a caller that mutates what
   *  it saved must not be able to mutate what the store is still serving. */
  toState(): PersistenceStoreState {
    return { rows: this.rows.map((r) => ({ ...r })) };
  }

  /**
   * The payload injected into a session's `start` gameOptions.
   *
   * The seal is applied HERE, on the READ, because that is where the platform
   * applies it: a session is handed sealed rows only for the players it acts
   * for, and no session is handed anybody else's. `dropped` names the rows
   * that could not be read, so the caller can tell the developer.
   */
  readForSession(
    sessionKey: string,
    players: PersistPlayer[],
  ): { payload: PersistStartPayload; dropped: string[] } {
    const tokens = actingTokens(players);
    const visible = this.rows.filter((row) => {
      const owner = sealedKeyOwner(row.key);
      return owner === null || tokens.has(owner);
    });
    return rowsToStartPayload(visible, sessionKey, players);
  }

  /**
   * Apply a session's commit, or refuse it with the message the platform would
   * have given.
   *
   * The validation is NOT this method's: `readPersistCommit` is the platform's
   * own, imported unchanged. What is added here is the one rule a store
   * enforces rather than a wire does -- the seal.
   */
  commit(request: CommitRequest): CommitOutcome {
    const parsed = readPersistCommit(request.commit);
    if (parsed.kind === 'absent') return { ok: true, written: 0 };
    if (parsed.kind === 'invalid') return { ok: false, reason: parsed.reason };

    const tokens = actingTokens(request.players);
    for (const entry of parsed.entries) {
      const refusal = this.refusalFor(entry, tokens);
      if (refusal) return { ok: false, reason: refusal };
    }

    const at = request.now();
    for (const entry of parsed.entries) this.applyRow(entry, request.gameVersion, at);
    return { ok: true, written: parsed.entries.length };
  }

  private refusalFor(entry: PersistCommitEntry, tokens: Set<string>): string | null {
    const owner = sealedKeyOwner(entry.key);
    if (owner === null) return null;
    if (owner === '') {
      return (
        `the key "${entry.key}" starts with the reserved "${PLAYER_KEY_PREFIX}" prefix but names ` +
        `no player. A sealed row is "${PLAYER_KEY_PREFIX}<playerId>/<key>"`
      );
    }
    if (tokens.has(owner)) return null;
    return (
      `the key "${entry.key}" is sealed to player "${owner}", and this session does not act ` +
      `for them. A session may write a sealed row only for a player it is seated by; seat ` +
      `tokens arrive in the start payload's "players" array`
    );
  }

  private applyRow(entry: PersistCommitEntry, gameVersion: string, at: number): void {
    const index = this.rows.findIndex((r) => r.key === entry.key);
    if (entry.value === null) {
      if (index !== -1) this.rows.splice(index, 1);
      return;
    }
    const row: StoredRow = {
      key: entry.key,
      value: entry.value,
      ...(entry.schemaTag === undefined ? {} : { schemaTag: entry.schemaTag }),
      gameVersion,
      writtenAt: at,
    };
    if (index === -1) this.rows.push(row);
    else this.rows[index] = row;
  }
}
