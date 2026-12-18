import contract from './engine-contract.json' with { type: 'json' };
import protocol from './platform-protocol.json' with { type: 'json' };
import rulesWire from './rules-wire.json' with { type: 'json' };

export interface EngineContractRevision {
  revision: number;
  date: string;
  /**
   * The stored form of a world's partitions. Absent only on history entries
   * r1 to r60, recorded before this fingerprint existed.
   */
  formatHash?: string;
  summary: string;
}

export interface EngineContract {
  /**
   * Information only: a game carries its own engine, so the platform pins
   * nothing to it. `boardsmith build` stamps it into every manifest as
   * `engineRevision`, chunk provenance records it, and `boardsmith validate`
   * shows a game author the summaries recorded since their last build.
   */
  revision: number;
  /**
   * The serialization format of a world's durable partitions. `boardsmith
   * build` stamps it into a world manifest, and the platform moves a world
   * only onto a bundle that declares the format its partitions are stored in.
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
 * An engine change that leaves the wire alone does not move it.
 */
export const PLATFORM_PROTOCOL_VERSION: number = (protocol.history as PlatformProtocolVersion[]).at(-1)!.version;

/**
 * The version of the wire a rules bundle built from `boardsmith/next` exports (`RulesWire`, in
 * src/next/wire.ts): the newest recorded. Each version only adds members, so a host built for one
 * runs every bundle of that version or later. `boardsmith build` stamps it into the manifest as `rulesWire`.
 */
export const RULES_WIRE_VERSION: number = Math.max(...Object.keys(rulesWire.versions).map(Number));

/** What a rules bundle exports at RULES_WIRE_VERSION, by name. */
export const RULES_WIRE_MEMBERS: readonly string[] = Object.keys((rulesWire.versions as Record<string, Record<string, string>>)[RULES_WIRE_VERSION]!);
