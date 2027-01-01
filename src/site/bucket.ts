import { replyOf, type Cloudflare } from './cloudflare.js';
import type { Releases } from './registry.js';
import { alreadyReleased, type AddFile } from './release.js';

export const BUCKET = 'boardsmith-releases';

type Bucket = Pick<Cloudflare, 'send'>;

const at = (path: string): string => `/r2/buckets/${BUCKET}${path}`;

const refused = (doing: string, status: number): Error =>
  new Error(`Cloudflare refused to ${doing} (${status}). Check that wrangler's login may read and write the ${BUCKET} bucket, then run this again: a file already released stays as it is.`);

async function read({ send }: Bucket, path: string): Promise<Response | null> {
  const response = await send(at(path));
  if (response.ok) return response;
  if (response.status === 404) return null;
  throw refused(`read the ${BUCKET} bucket`, response.status);
}

async function readReply<T>(bucket: Bucket, path: string) {
  const response = await read(bucket, path);
  if (response === null) return null;
  const reply = await replyOf<T>(response);
  if (reply === undefined) throw refused(`read the ${BUCKET} bucket`, response.status);
  return reply;
}

// The public bucket's releases, read before the site is deployed, when no worker answers for them yet.
export function bucketReleases(bucket: Bucket): Releases {
  const get: Releases['get'] = async (key) => {
    const found = await read(bucket, `/objects/${key}`);
    if (found === null) return null;
    const body = await found.arrayBuffer();
    return { body, text: async () => new TextDecoder().decode(body) };
  };
  return {
    async list({ prefix, cursor }) {
      const page = await readReply<{ key: string; last_modified: string }[]>(bucket, `/objects?${new URLSearchParams({ prefix, per_page: '1000', ...(cursor === undefined ? {} : { cursor }) })}`);
      if (page === null) return { objects: [], truncated: false };
      const { result, result_info: info } = page;
      return { objects: result.map((object) => ({ key: object.key, uploaded: new Date(object.last_modified) })), truncated: info?.is_truncated === true, cursor: info?.cursor };
    },
    head: get,
    get,
  };
}

interface LockRule {
  readonly enabled: boolean;
  readonly prefix?: string;
  readonly condition: { readonly type: string };
}

// The bucket's lock is what keeps a released file from being replaced or deleted, whoever has the login, so nothing is added without it.
export async function addToBucket(bucket: Bucket): Promise<AddFile> {
  const lock = await readReply<{ rules?: LockRule[] }>(bucket, '/lock');
  const rules = lock?.result.rules ?? [];
  if (!rules.some(({ enabled, prefix, condition }) => enabled && !prefix && condition.type === 'Indefinite')) {
    throw new Error(
      `Nothing was released. The ${BUCKET} bucket has no lock that keeps every file for good, so a released version could be changed. ` +
        `Add an indefinite bucket lock rule with no prefix to ${BUCKET} in the Cloudflare dashboard, then run the release again.`,
    );
  }
  const holds = async (key: string, bytes: Buffer): Promise<boolean> => {
    const there = await read(bucket, `/objects/${key}`);
    if (there === null) return false;
    if (!Buffer.from(await there.arrayBuffer()).equals(bytes)) throw alreadyReleased(key);
    return true;
  };
  return async (key, bytes) => {
    if (await holds(key, bytes)) return;
    const added = await bucket.send(at(`/objects/${key}`), { method: 'PUT', body: new Uint8Array(bytes) });
    // Looked at again, since the lock refuses a file that another release added in between.
    if ((await replyOf(added)) === undefined && !(await holds(key, bytes))) throw refused(`add ${key}`, added.status);
  };
}
