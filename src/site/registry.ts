import { name as PACKAGE } from '../../package.json';

// The part of an R2 bucket the registry reads. A folder can stand in for it.
export interface Releases {
  list(options: { prefix: string; cursor?: string }): Promise<{ objects: { key: string; uploaded: Date }[]; truncated: boolean; cursor?: string }>;
  head(key: string): Promise<object | null>;
  get(key: string): Promise<{ body: BodyInit; text(): Promise<string> } | null>;
}

const MANIFESTS = 'manifests/';
const FILE = PACKAGE.slice(PACKAGE.indexOf('/') + 1);

export const VERSION = /^\d+\.\d+\.\d+$/;

export const manifestKey = (version: string): string => `${MANIFESTS}${version}.json`;
export const tarballKey = (version: string): string => `tarballs/${FILE}-${version}.tgz`;

const reply = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

function byVersion(a: string, b: string): number {
  const [left, right] = [a, b].map((version) => version.split('.').map(Number));
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

export async function releasedVersions(releases: Releases): Promise<Map<string, Date>> {
  const found = new Map<string, Date>();
  let cursor: string | undefined;
  do {
    const page = await releases.list({ prefix: MANIFESTS, cursor });
    for (const { key, uploaded } of page.objects) {
      const version = key.slice(MANIFESTS.length, -'.json'.length);
      if (VERSION.test(version) && key === manifestKey(version)) found.set(version, uploaded);
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor !== undefined);
  return new Map([...found].sort(([a], [b]) => byVersion(a, b)));
}

// Built from the released files on each request, so no list of versions is stored that could be changed.
async function versionList(releases: Releases, origin: string): Promise<Response> {
  const released = await releasedVersions(releases);
  const latest = [...released.keys()].at(-1);
  if (latest === undefined) return reply(404, { error: `No version of ${PACKAGE} has been released yet.` });
  const versions = await Promise.all([...released.keys()].map(async (version) => {
    const manifest = JSON.parse(await (await releases.get(manifestKey(version)))!.text());
    const tarball = `${origin}/${PACKAGE}/-/${FILE}-${version}.tgz`;
    return [version, { ...manifest, name: PACKAGE, version, _id: `${PACKAGE}@${version}`, dist: { ...manifest.dist, tarball } }] as const;
  }));
  const time = Object.fromEntries([...released].map(([version, uploaded]) => [version, uploaded.toISOString()]));
  return reply(200, { _id: PACKAGE, name: PACKAGE, 'dist-tags': { latest }, versions: Object.fromEntries(versions), time }, { 'cache-control': 'public, max-age=60' });
}

// npm asks for a scoped package with its slash encoded.
const registryPath = (url: URL): string => url.pathname.replace(/^\/(@[^/%]+)%2f/i, '/$1/');

export const isRegistryRequest = (request: Request): boolean => new URL(request.url).pathname.startsWith('/@');

export async function registryResponse(request: Request, releases: Releases): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return reply(405, { error: `This registry is read-only. It serves released versions of ${PACKAGE}.` }, { allow: 'GET, HEAD' });
  }
  const url = new URL(request.url);
  const path = registryPath(url);
  if (path === `/${PACKAGE}`) return versionList(releases, url.origin);
  const start = `/${PACKAGE}/-/${FILE}-`;
  const version = path.startsWith(start) && path.endsWith('.tgz') ? path.slice(start.length, -'.tgz'.length) : '';
  // A tarball goes in before its manifest, so without the manifest it is not released yet.
  if (!VERSION.test(version) || (await releases.head(manifestKey(version))) === null) return reply(404, { error: `There is nothing at ${path}. This registry serves only released versions of ${PACKAGE}.` });
  const tarball = request.method === 'HEAD' ? null : (await releases.get(tarballKey(version)))!.body;
  return new Response(tarball, { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'public, max-age=31536000, immutable' } });
}
