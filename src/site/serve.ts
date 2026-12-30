import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { readIfExistsSync } from '../cli/lib/read-if-exists.js';
import { folderReleases } from './folder-releases.js';
import { PAGE_HEADERS } from './pages.js';
import { isRegistryRequest, registryResponse } from './registry.js';

const TYPES: Readonly<Record<string, string>> = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };

// Finds a page as Cloudflare does: /docs/rules is docs/rules.html, and /docs/ is docs/index.html.
function pageResponse(site: string, request: Request): Response {
  const path = normalize(decodeURIComponent(new URL(request.url).pathname));
  const file = path.endsWith('/') ? `${path}index.html` : extname(path) === '' ? `${path}.html` : path;
  const found = readIfExistsSync(join(site, file), (at) => readFileSync(at));
  const type = found === undefined ? TYPES['.html'] : (TYPES[extname(file)] ?? 'application/octet-stream');
  return new Response(new Uint8Array(found ?? readFileSync(join(site, '404.html'))), { status: found === undefined ? 404 : 200, headers: { ...PAGE_HEADERS, 'content-type': type } });
}

// The whole of boardsmith.dev on this machine: the built pages, and the registry over a folder of releases.
export function siteServer(site: string, releases: string): Server {
  const registry = folderReleases(releases);
  return createServer(async (incoming, outgoing) => {
    try {
      const request = new Request(`http://${incoming.headers.host}${incoming.url}`, { method: incoming.method });
      const response = isRegistryRequest(request) ? await registryResponse(request, registry) : pageResponse(site, request);
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(request.method === 'HEAD' ? undefined : Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      outgoing.writeHead(500, { 'content-type': 'text/plain' }).end(`The local copy of the site could not answer: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  });
}
