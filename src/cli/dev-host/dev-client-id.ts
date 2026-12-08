// Persisted so a reload is a reconnect; table and world keep separate keys so opening a world cannot reassign a table tab's identity.

export const TABLE_CLIENT_KEY = 'boardsmith:dev-client-id';

export const WORLD_CLIENT_KEY = 'boardsmith:world-dev-client-id';

export const LOBBY_DUPLICATE_TAB = 4009;

export function loadDevClientId(key: string, prefix: string, storage: Storage = localStorage): string {
  const stored = storage.getItem(key);
  if (stored) return stored;
  const minted = `${prefix}-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
  storage.setItem(key, minted);
  return minted;
}

export function loadLobbyClientId(key: string, prefix: string, renewTab = false): string {
  if (renewTab) sessionStorage.removeItem(key);
  return `${loadDevClientId(key, prefix)}.${loadDevClientId(key, prefix, sessionStorage)}`;
}

export function sameLobbyBrowser(first: string | null, second: string): boolean {
  const browser = (id: string | null) => /^([a-z0-9-]+)\.[a-z0-9-]+$/i.exec(id ?? '')?.[1];
  const firstBrowser = browser(first);
  return firstBrowser !== undefined && firstBrowser === browser(second);
}
