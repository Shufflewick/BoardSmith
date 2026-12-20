// A real-time game has no table or world host: dev serves its page beside a relay, and build bundles that page with no server rules.
export function resolveRealtimeMode(config: { backend?: unknown }): boolean {
  return config.backend === 'realtime';
}
