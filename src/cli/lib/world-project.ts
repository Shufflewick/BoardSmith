// boardsmith.json's backend is the single declaration of a world; no command takes a flag to say so (#304).

export const WORLD_AUTHORING_DOC = 'docs/persistent-worlds.md';

// The one place the CLI branches on the backend name: picking a host, before rules load. What a game promises is capabilities.
export function resolveWorldMode(config: { backend?: unknown }): boolean {
  return config.backend === 'world';
}

// Only `boardsmith dev` runs a real-time game so far, and lint and validate pick its lint rules by it; build and validate still refuse the backend until the platform has a relay.
export function resolveRealtimeMode(config: { backend?: unknown }): boolean {
  return config.backend === 'realtime';
}
