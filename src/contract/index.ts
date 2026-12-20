import contract from './engine-contract.json' with { type: 'json' };
import rulesWire from './rules-wire.json' with { type: 'json' };

export interface EngineContractRevision {
  revision: number;
  date: string;
  summary: string;
}

export interface EngineContract {
  // Information only: a game carries its own engine, so the platform pins nothing to it.
  revision: number;
  history: EngineContractRevision[];
}

export const ENGINE_CONTRACT: EngineContract = contract as EngineContract;

export const ENGINE_REVISION: number = ENGINE_CONTRACT.revision;

// Each version only adds members, so a host built for one runs every bundle of that version or later.
export const RULES_WIRE_VERSION: number = Math.max(...Object.keys(rulesWire.versions).map(Number));

export const RULES_WIRE_MEMBERS: readonly string[] = Object.keys((rulesWire.versions as Record<string, Record<string, string>>)[RULES_WIRE_VERSION]!);
