import { afterAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { addToR2, authorization } from './r2.js';
import { rejectionMessage } from '../testing/rejection.test-helper.js';

describe('the signature on an upload', () => {
  it("matches Amazon's published example of a PUT", () => {
    const signed = authorization({
      method: 'PUT',
      url: new URL('https://examplebucket.s3.amazonaws.com/test%24file.text'),
      headers: {
        date: 'Fri, 24 May 2013 00:00:00 GMT',
        host: 'examplebucket.s3.amazonaws.com',
        'x-amz-content-sha256': '44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072',
        'x-amz-date': '20130524T000000Z',
        'x-amz-storage-class': 'REDUCED_REDUNDANCY',
      },
      region: 'us-east-1',
      keyId: 'AKIAIOSFODNN7EXAMPLE',
      secret: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    });
    expect(signed).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,' +
        'SignedHeaders=date;host;x-amz-content-sha256;x-amz-date;x-amz-storage-class,' +
        'Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd',
    );
  });
});

const servers: Server[] = [];
afterAll(() => servers.forEach((server) => server.close()));

// Answers a write as Cloudflare documents it: a lock is checked before If-None-Match, and refuses with 409 ObjectLockedByBucketPolicy.
async function bucket({ locked, holds = {}, expired = false, denied = false }: { locked: RegExp; holds?: Record<string, string>; expired?: boolean; denied?: boolean }) {
  const objects = new Map(Object.entries(holds));
  const unlocked = new Set(expired ? Object.keys(holds) : []);
  const server = createServer(async (request, response) => {
    const key = request.url!.replace('/boardsmith-releases/', '');
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const error = (status: number, code: string) => response.writeHead(status).end(`<Error><Code>${code}</Code></Error>`);
    if (denied) return error(403, 'AccessDenied');
    if (request.method === 'GET') return objects.has(key) ? response.end(objects.get(key)) : error(404, 'NoSuchKey');
    if (objects.has(key) && locked.test(key) && !unlocked.has(key)) return error(409, 'ObjectLockedByBucketPolicy');
    if (objects.has(key) && request.headers['if-none-match'] === '*') return error(412, 'PreconditionFailed');
    objects.set(key, Buffer.concat(chunks).toString());
    unlocked.delete(key);
    return response.end();
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const released = () => Object.fromEntries([...objects].filter(([key]) => !key.endsWith('/lock-check')));
  return { released, open: () => addToR2({ endpoint, keyId: 'id', secret: 'do-not-show' }) };
}

const EVERYTHING = /^/;
const NOTHING = /$^/;

describe('adding a file to the release bucket', () => {
  it('adds a new file, and accepts the same file again, in this release or a later one', async () => {
    const { released, open } = await bucket({ locked: EVERYTHING });
    const add = await open();
    await add('tarballs/a.tgz', Buffer.from('one'));
    await add('tarballs/a.tgz', Buffer.from('one'));
    await (await open())('tarballs/a.tgz', Buffer.from('one'));
    expect(released()).toEqual({ 'tarballs/a.tgz': 'one' });
  });

  it('never replaces a file that has other contents', async () => {
    const { released, open } = await bucket({ locked: EVERYTHING, holds: { 'tarballs/a.tgz': 'one' } });
    expect(await rejectionMessage((await open())('tarballs/a.tgz', Buffer.from('two')))).toMatch(/already released/);
    expect(released()).toEqual({ 'tarballs/a.tgz': 'one' });
  });

  it.each([
    ['nothing', NOTHING],
    ['only the tarballs', /^tarballs/],
    ['only the manifests', /^manifests/],
  ])('adds nothing when the bucket\'s lock covers %s', async (_, locked) => {
    const { released, open } = await bucket({ locked });
    expect(await rejectionMessage(open())).toMatch(/Nothing was released.*bucket lock/);
    expect(released()).toEqual({});
  });

  it('adds nothing when the lock on an earlier release has run out, though it locks new files', async () => {
    const earlier = { 'tarballs/lock-check': 'lock-check', 'manifests/lock-check': 'lock-check' };
    const { released, open } = await bucket({ locked: EVERYTHING, holds: earlier, expired: true });
    expect(await rejectionMessage(open())).toMatch(/Nothing was released.*bucket lock/);
    expect(released()).toEqual({});
  });

  it('says what to check when the key is refused, and never repeats the secret', async () => {
    const { open } = await bucket({ locked: EVERYTHING, denied: true });
    const message = await rejectionMessage(open());
    expect(message).toMatch(/AccessDenied/);
    expect(message).toMatch(/Object Read & Write/);
    expect(message).not.toContain('do-not-show');
  });
});
