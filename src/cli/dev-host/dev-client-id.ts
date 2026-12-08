// Persisted so a reload is a reconnect; table and world keep separate keys so opening a world cannot reassign a table tab's identity.

export const TABLE_CLIENT_KEY = 'boardsmith:dev-client-id';

export const WORLD_CLIENT_KEY = 'boardsmith:world-dev-client-id';

export function loadDevClientId(key: string, prefix: string, storage: Storage = localStorage): string {
  const stored = storage.getItem(key);
  if (stored) return stored;
  const minted = `${prefix}-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
  storage.setItem(key, minted);
  return minted;
}
