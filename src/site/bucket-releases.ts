import { BUCKET } from './r2.js';
import type { Releases } from './registry.js';

export interface DeployKey {
  readonly account: string;
  readonly token: string;
}

// The public bucket's releases, read before the site is deployed, when no worker answers for them yet.
export function bucketReleases({ account, token }: DeployKey, api = 'https://api.cloudflare.com'): Releases {
  const read = async (path: string): Promise<Response | null> => {
    const response = await fetch(`${api}/client/v4/accounts/${account}/r2/buckets/${BUCKET}/objects${path}`, { headers: { authorization: `Bearer ${token}` } });
    if (response.ok) return response;
    if (response.status === 404) return null;
    throw new Error(`Cloudflare refused to read the ${BUCKET} bucket (${response.status}). Check the account ID, and that the deploy token has Workers R2 Storage Read, then run this again.`);
  };
  const get: Releases['get'] = async (key) => {
    const found = await read(`/${key}`);
    if (found === null) return null;
    const body = await found.arrayBuffer();
    return { body, text: async () => new TextDecoder().decode(body) };
  };
  return {
    async list({ prefix, cursor }) {
      const page = await read(`?${new URLSearchParams({ prefix, per_page: '1000', ...(cursor === undefined ? {} : { cursor }) })}`);
      if (page === null) return { objects: [], truncated: false };
      const { result, result_info: info } = (await page.json()) as { result: { key: string; last_modified: string }[]; result_info?: { cursor?: string; is_truncated?: boolean } };
      return { objects: result.map((object) => ({ key: object.key, uploaded: new Date(object.last_modified) })), truncated: info?.is_truncated === true, cursor: info?.cursor };
    },
    head: get,
    get,
  };
}
