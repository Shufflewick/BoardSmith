import contract from './engine-contract.json' with { type: 'json' };
import protocol from './platform-protocol.json' with { type: 'json' };

export interface EngineContractRevision {
  revision: number;
  date: string;
  surfaceHash: string;
  payloadHash: string;
  /**
   * The stored form of a world's partitions. Absent only on history entries
   * r1 to r60, recorded before this fingerprint existed, whose engines cannot
   * be rebuilt. A revision with no `formatHash` declares no format, so the
   * platform cannot move a world onto it or off it.
   */
  formatHash?: string;
  summary: string;
}

export interface EngineContract {
  /**
   * Bumped whenever the platform-reachable surface or the player-view payload
   * changes. Monotonic. `boardsmith build` stamps this into every published
   * manifest as `engineRevision`, which is what lets the platform reject a
   * bundle built against an engine NEWER than the one it vendored.
   */
  revision: number;
  surfaceHash: string;
  payloadHash: string;
  /**
   * The serialization format of a world's durable partitions. Two revisions
   * declaring the same value write and read the same bytes, which is the one
   * condition under which the platform may run a live world on a different
   * engine than it launched on.
   */
  formatHash: string;
  history: EngineContractRevision[];
}

export const ENGINE_CONTRACT: EngineContract = contract as EngineContract;

export const ENGINE_REVISION: number = ENGINE_CONTRACT.revision;

/** One recorded shape of what crosses the wire between a game's bundle and the platform. */
export interface PlatformProtocolVersion {
  version: number;
  date: string;
  /** The fingerprint `src/contract/protocol-fingerprint.ts` computes. */
  protocolHash: string;
  summary: string;
}

/**
 * The version of what crosses the wire between a game's bundle and the platform: the table ops,
 * their results, the views, the view patch, the persistence commit, the world surface and the UI
 * messages. `boardsmith build` stamps it into a table or world manifest as `platformProtocol`.
 * Unlike `ENGINE_REVISION`, an engine change that leaves the wire alone does not move it.
 */
export const PLATFORM_PROTOCOL_VERSION: number = (protocol.history as PlatformProtocolVersion[]).at(-1)!.version;
