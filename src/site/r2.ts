import { createHash, createHmac } from 'node:crypto';
import { alreadyReleased, type AddFile } from './release.js';

export const BUCKET = 'boardsmith-releases';

export interface ReleaseKey {
  readonly endpoint: string;
  readonly keyId: string;
  readonly secret: string;
}

const sha256 = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');
const hmac = (key: string | Buffer, data: string): Buffer => createHmac('sha256', key).update(data).digest();

// AWS Signature Version 4, which R2 checks. Every header given is signed.
export function authorization(request: {
  method: string;
  url: URL;
  headers: Readonly<Record<string, string>>;
  region: string;
  keyId: string;
  secret: string;
}): string {
  const names = Object.keys(request.headers).sort();
  const signedHeaders = names.join(';');
  const time = request.headers['x-amz-date']!;
  const scope = [time.slice(0, 8), request.region, 's3', 'aws4_request'];
  const canonical = [
    request.method,
    request.url.pathname,
    request.url.searchParams.toString(),
    ...names.map((name) => `${name}:${request.headers[name]}`),
    '',
    signedHeaders,
    request.headers['x-amz-content-sha256'],
  ].join('\n');
  const key = scope.reduce<string | Buffer>((from, part) => hmac(from, part), `AWS4${request.secret}`);
  const signature = hmac(key as Buffer, ['AWS4-HMAC-SHA256', time, scope.join('/'), sha256(canonical)].join('\n')).toString('hex');
  return `AWS4-HMAC-SHA256 Credential=${request.keyId}/${scope.join('/')},SignedHeaders=${signedHeaders},Signature=${signature}`;
}

const LOCKED = 'ObjectLockedByBucketPolicy';

// The bucket's lock is what keeps a released file from being replaced or deleted, whoever holds the key, so nothing is added until it is seen to work.
export async function addToR2({ endpoint, keyId, secret }: ReleaseKey): Promise<AddFile> {
  const send = async (method: 'GET' | 'PUT', key: string, body?: Buffer, extra: Record<string, string> = {}) => {
    const url = new URL(`/${BUCKET}/${key}`, endpoint);
    const headers = {
      host: url.host,
      'x-amz-content-sha256': sha256(body ?? ''),
      'x-amz-date': new Date().toISOString().replace(/[-:]|\.\d+/g, ''),
      ...extra,
    };
    const response = await fetch(url, {
      method,
      headers: { ...headers, authorization: authorization({ method, url, headers, region: 'auto', keyId, secret }) },
      body: body && new Uint8Array(body),
    });
    const content = Buffer.from(await response.arrayBuffer());
    return { status: response.status, ok: response.ok, content, code: response.ok ? undefined : /<Code>(\w+)<\/Code>/.exec(content.toString())?.[1] };
  };
  const failed = (doing: string, answer: { status: number; code?: string }): Error =>
    new Error(
      `Cloudflare refused ${doing} (${answer.status} ${answer.code ?? 'with no reason'}). ` +
        `Check that the endpoint, key id and secret are from one R2 token with Object Read & Write on the ${BUCKET} bucket, then run the release again: what was already added stays as it is.`,
    );
  // These two stay for good, so a lock that has since run out is caught here as well as one that was never there.
  for (const folder of ['tarballs', 'manifests']) {
    const probe = `${folder}/lock-check`;
    const first = await send('PUT', probe, Buffer.from('lock-check'));
    if (!first.ok && first.code !== LOCKED) throw failed(`to add ${probe}`, first);
    const second = await send('PUT', probe, Buffer.from('lock-check'));
    if (second.code === LOCKED) continue;
    if (!second.ok) throw failed(`a check of the lock on ${probe}`, second);
    throw new Error(
      `Nothing was released. The ${BUCKET} bucket let a file in ${folder}/ be replaced, so a released version could be changed. ` +
        `Add an indefinite bucket lock rule with no prefix to ${BUCKET} in the Cloudflare dashboard, then run the release again.`,
    );
  }
  return async (key, bytes) => {
    const added = await send('PUT', key, bytes, { 'if-none-match': '*' });
    if (added.status === 409 || added.status === 412) {
      const there = await send('GET', key);
      if (!there.ok) throw failed(`to read ${key}`, there);
      if (!there.content.equals(bytes)) throw alreadyReleased(key);
    } else if (!added.ok) {
      throw failed(`to add ${key}`, added);
    }
  };
}
