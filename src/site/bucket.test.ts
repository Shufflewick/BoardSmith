import { describe, expect, it } from 'vitest';
import { addToBucket, BUCKET, bucketReleases } from './bucket.js';
import { releasedVersions } from './registry.js';
import { addRelease } from './release.js';
import { rejectionMessage } from '../testing/rejection.test-helper.js';

const FOR_GOOD = { enabled: true, condition: { type: 'Indefinite' } };

// Answers as Cloudflare's API does: one object to a page, a missing file is a 404, and a lock refuses to replace a file.
function bucket({ holds = {}, rules = [FOR_GOOD], status, reply, onRead }: { holds?: Record<string, string>; rules?: object[] | null; status?: (method: string, path: string) => number | undefined; reply?: (method: string) => Response | undefined; onRead?: (objects: Map<string, string>, key: string) => void } = {}) {
  const objects = new Map(Object.entries(holds));
  const wrote: string[] = [];
  const send = async (path: string, { method = 'GET', body }: { method?: string; body?: BodyInit | null } = {}): Promise<Response> => {
    const url = new URL(path, 'http://localhost');
    const under = url.pathname.replace(`/r2/buckets/${BUCKET}`, '');
    const given = status?.(method, under);
    if (given !== undefined) return new Response('{"errors":[{"message":"do-not-show"}]}', { status: given });
    const instead = reply?.(method);
    if (instead !== undefined) return instead;
    if (under === '/lock') return rules === null ? new Response('{}', { status: 404 }) : Response.json({ success: true, result: rules.length === 0 ? {} : { rules } });
    if (under === '/objects') {
      const keys = [...objects.keys()].filter((key) => key.startsWith(url.searchParams.get('prefix')!));
      const index = Number(url.searchParams.get('cursor') ?? 0);
      const result = keys.slice(index, index + 1).map((key) => ({ key, last_modified: '2027-01-01T00:00:00Z' }));
      return Response.json({ success: true, result, result_info: { cursor: String(index + 1), is_truncated: index + 1 < keys.length } });
    }
    const key = under.replace('/objects/', '');
    if (method === 'GET') {
      const found = objects.get(key);
      onRead?.(objects, key);
      return found === undefined ? new Response('{}', { status: 404 }) : new Response(found);
    }
    if (objects.has(key)) return new Response('{}', { status: 409 });
    objects.set(key, await new Response(body).text());
    wrote.push(key);
    return Response.json({ success: true });
  };
  return { send, wrote, released: () => Object.fromEntries(objects) };
}

const release = { version: '0.2.0', files: [], tarball: Buffer.from('tarball'), manifest: Buffer.from('manifest') };
const TARBALL = 'tarballs/engine-0.2.0.tgz';
const MANIFEST = 'manifests/0.2.0.json';

describe('adding a release to the bucket', () => {
  it('adds the tarball and then the manifest, and changes nothing when it is run again', async () => {
    const r2 = bucket();
    await addRelease(release, await addToBucket(r2));
    await addRelease(release, await addToBucket(r2));
    expect(r2.wrote).toEqual([TARBALL, MANIFEST]);
    expect(r2.released()).toEqual({ [TARBALL]: 'tarball', [MANIFEST]: 'manifest' });
  });

  it('finishes a release that was interrupted between its two files', async () => {
    const r2 = bucket({ holds: { [TARBALL]: 'tarball' } });
    await addRelease(release, await addToBucket(r2));
    expect(r2.wrote).toEqual([MANIFEST]);
  });

  it('refuses other contents under a version that is there, and leaves it as it was', async () => {
    const others: Record<string, string>[] = [{ [TARBALL]: 'other' }, { [TARBALL]: 'tarball', [MANIFEST]: 'other' }];
    for (const holds of others) {
      const r2 = bucket({ holds });
      expect(await rejectionMessage(addToBucket(r2).then((add) => addRelease(release, add)))).toMatch(/already released/);
      expect(r2.released()).toEqual(holds);
    }
  });

  it('looks again when the lock refuses a file that another release added since it looked', async () => {
    const other = bucket({ onRead: (objects, key) => objects.set(key, 'other') });
    expect(await rejectionMessage(addToBucket(other).then((add) => addRelease(release, add)))).toMatch(/already released/);
    expect(other.released()).toEqual({ [TARBALL]: 'other' });

    const same = bucket({ onRead: (objects, key) => objects.set(key, key === TARBALL ? 'tarball' : 'manifest') });
    await addRelease(release, await addToBucket(same));
    expect(same.wrote).toEqual([]);
  });

  it('never adds a manifest when its tarball could not be added', async () => {
    const r2 = bucket({ status: (method) => (method === 'PUT' ? 500 : undefined) });
    const message = await rejectionMessage(addToBucket(r2).then((add) => addRelease(release, add)));
    expect(message).toMatch(/refused to add tarballs.*500/);
    expect(message).not.toContain('do-not-show');
    expect(r2.released()).toEqual({});
  });

  it('never takes an upload for done on its status alone', async () => {
    for (const body of ['{"success":false,"errors":[{"code":10001}],"result":null}', '{}', '', '<html>']) {
      const r2 = bucket({ reply: (method) => (method === 'PUT' ? new Response(body) : undefined) });
      expect(await rejectionMessage(addToBucket(r2).then((add) => addRelease(release, add))), body).toMatch(/refused to add tarballs/);
      expect(r2.released()).toEqual({});
    }
  });

  it('never takes a lock or a list of releases that Cloudflare says it could not read', async () => {
    const r2 = bucket({ reply: () => Response.json({ success: false, result: { rules: [FOR_GOOD] } }) });
    expect(await rejectionMessage(addToBucket(r2))).toMatch(/refused to read/);
    expect(await rejectionMessage(releasedVersions(bucketReleases(r2)))).toMatch(/refused to read/);
  });

  it('adds nothing when Cloudflare will not say whether a file is there', async () => {
    const r2 = bucket({ status: (_, path) => (path.startsWith('/objects/') ? 403 : undefined) });
    expect(await rejectionMessage(addToBucket(r2).then((add) => addRelease(release, add)))).toMatch(/refused to read.*403/);
    expect(r2.wrote).toEqual([]);
  });
});

describe('the lock a release needs', () => {
  it.each([
    ['is not there', []],
    ['is on a bucket that is not there', null],
    ['is turned off', [{ ...FOR_GOOD, enabled: false }]],
    ['covers only some files', [{ ...FOR_GOOD, prefix: 'tarballs/' }]],
    ['runs out', [{ enabled: true, condition: { type: 'Age', maxAgeSeconds: 86400 } }, { enabled: true, condition: { type: 'Date', date: '2030-01-01T00:00:00Z' } }]],
  ])('refuses the release when it %s', async (_, rules) => {
    expect(await rejectionMessage(addToBucket(bucket({ rules })))).toMatch(/Nothing was released.*bucket lock/);
  });

  it('may stand among others, and may name an empty prefix', async () => {
    await expect(addToBucket(bucket({ rules: [{ ...FOR_GOOD, prefix: 'notes/' }, { ...FOR_GOOD, prefix: '' }] }))).resolves.toBeTypeOf('function');
  });

  it('refuses the release when it cannot be read', async () => {
    expect(await rejectionMessage(addToBucket(bucket({ status: () => 403 })))).toMatch(/refused to read.*403/);
  });
});

describe('the releases a deploy reads from the bucket', () => {
  it('are every version there, a page at a time', async () => {
    const releases = bucketReleases(bucket({ holds: { 'manifests/0.1.0.json': '{}', 'manifests/0.2.0.json': '{"a":1}', 'manifests/lock-check': '', 'tarballs/engine-0.1.0.tgz': 'tarball' } }));
    expect([...(await releasedVersions(releases)).keys()]).toEqual(['0.1.0', '0.2.0']);
    expect(await (await releases.get('manifests/0.2.0.json'))!.text()).toBe('{"a":1}');
    expect(await releases.head('manifests/0.3.0.json')).toBeNull();
  });
});
