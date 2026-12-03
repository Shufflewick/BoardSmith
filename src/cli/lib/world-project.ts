// boardsmith.json's backend is the single declaration of a world; no command takes a flag to say so (#304).

export const WORLD_AUTHORING_DOC = 'docs/persistent-worlds.md';

// The one place the CLI branches on the backend name: picking a host, before rules load. What a game promises is capabilities.
export function resolveWorldMode(config: { backend?: unknown }): boolean {
  return config.backend === 'world';
}

// A real-time game has no table or world host: dev serves its page beside a relay, and build bundles that page with no server rules.
export function resolveRealtimeMode(config: { backend?: unknown }): boolean {
  return config.backend === 'realtime';
}
