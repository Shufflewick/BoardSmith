import { isRegistryRequest, registryResponse, type Releases } from './registry.js';

interface Env {
  readonly RELEASES: Releases;
  readonly ASSETS: { fetch(request: Request): Promise<Response> };
}

declare const caches: { readonly default: Pick<Cache, 'match' | 'put'> };

// boardsmith.dev on Cloudflare. Every page is a static file, so this runs only for npm and for a page that is not there.
export default {
  async fetch(request: Request, env: Env, context: { waitUntil(work: Promise<unknown>): void }): Promise<Response> {
    if (!isRegistryRequest(request)) return env.ASSETS.fetch(request);
    if (request.method !== 'GET') return registryResponse(request, env.RELEASES);
    // Without its query, so nobody can get past the cache by changing it.
    const { origin, pathname } = new URL(request.url);
    const key = new Request(origin + pathname);
    const cached = await caches.default.match(key);
    if (cached) return cached;
    const response = await registryResponse(request, env.RELEASES);
    if (response.ok) context.waitUntil(caches.default.put(key, response.clone()));
    return response;
  },
};
