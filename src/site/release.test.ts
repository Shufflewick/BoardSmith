import { afterAll, describe, expect, it } from 'vitest';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, linkSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

import { addRelease, packRelease } from './release.js';
import { registryResponse, type Releases } from './registry.js';
import { addToFolder, folderReleases } from './folder-releases.js';
import { PAGE_HEADERS } from './pages.js';
import { siteServer } from './serve.js';
import { tempTree } from '../testing/temp-tree.test-helper.js';
import { rejectionMessage } from '../testing/rejection.test-helper.js';

const servers: Server[] = [];
afterAll(() => servers.forEach((server) => server.close()));

const root = tempTree('bs-release-');
const pkg = join(root, 'package');
const releases = join(root, 'releases');
const page = join(root, 'site');

function writePackage(version: string, says: string): void {
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@boardsmith/engine', version, type: 'module', bin: { boardsmith: './cli.js' } }, null, 2) + '\n');
  writeFileSync(join(pkg, 'cli.js'), `#!/usr/bin/env node\nconsole.log(${JSON.stringify(says)});\n`);
}

async function release(version: string, says: string): Promise<void> {
  writePackage(version, says);
  await addRelease(await packRelease(pkg), addToFolder(releases));
}

const contents = (dir: string) => Object.fromEntries((readdirSync(dir, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => {
  const path = join(entry.parentPath, entry.name);
  return [path.slice(dir.length), readFileSync(path).toString('base64')];
}));

async function serve(folder: string): Promise<string> {
  const server = siteServer(page, folderReleases(folder));
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

// Each install has a cache of its own, named on the command line because `npx vitest` hands npm its own cache in the environment.
function npm(cwd: string, args: string[], registry: string): Promise<{ code: number; output: string }> {
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cwd, '.npmrc'), `@boardsmith:registry=${registry}\n`);
  return new Promise((done) => {
    execFile('npm', ['--cache=npm-cache', '--fetch-retries=0', ...args], { cwd }, (error, stdout, stderr) => done({ code: error ? 1 : 0, output: stdout + stderr }));
  });
}

// Only BoardSmith's owner releases, from a Mac.
const WINDOWS = process.platform === 'win32';

async function releaseAndInstall() {
  mkdirSync(page);
  writeFileSync(join(page, 'index.html'), 'home');
  mkdirSync(pkg);
  execFileSync('git', ['init', '-q'], { cwd: pkg });

  await release('1.9.0', 'one nine');
  const afterFirst = contents(releases);
  await release('1.9.0', 'one nine');
  const afterRepeat = contents(releases);
  const changed = await rejectionMessage(release('1.9.0', 'changed'));
  const afterRefusal = contents(releases);
  await release('1.10.0', 'one ten');
  const afterSecond = contents(releases);

  const registry = await serve(releases);
  const latest = join(root, 'latest');
  const older = join(root, 'older');
  const tampered = join(root, 'tampered-releases');
  cpSync(releases, tampered, { recursive: true });
  writeFileSync(join(tampered, 'tarballs', 'engine-1.10.0.tgz'), readFileSync(join(releases, 'tarballs', 'engine-1.9.0.tgz')));
  const [installed, installedOlder, refused, started] = await Promise.all([
    npm(latest, ['install', '@boardsmith/engine'], registry),
    npm(older, ['install', '@boardsmith/engine@1.9.0'], registry),
    serve(tampered).then((address) => npm(join(root, 'tampered'), ['install', '@boardsmith/engine'], address)),
    npm(join(root, 'started'), ['exec', '--yes', '--package=@boardsmith/engine', '--', 'boardsmith'], registry),
  ]);
  return { afterFirst, afterRepeat, changed, afterRefusal, afterSecond, registry, latest, older, installed, installedOlder, refused, started };
}

// npm takes seconds, so it all runs here, where no test timeout applies.
const { afterFirst, afterRepeat, changed, afterRefusal, afterSecond, registry, latest, older, installed, installedOlder, refused, started } = WINDOWS ? ({} as Awaited<ReturnType<typeof releaseAndInstall>>) : await releaseAndInstall();

describe.skipIf(WINDOWS)('a release', () => {
  it('can be repeated after an interruption, and changes nothing', () => {
    expect(Object.keys(afterFirst).sort()).toEqual(['/manifests/1.9.0.json', '/tarballs/engine-1.9.0.tgz']);
    expect(afterRepeat).toEqual(afterFirst);
  });

  it('refuses a version that is already released with other contents, and leaves it as it was', () => {
    expect(changed).toMatch(/1\.9\.0.*already released/s);
    expect(changed).toMatch(/"version" in package\.json/);
    expect(afterRefusal).toEqual(afterFirst);
  });

  it('leaves every file of the one before it unchanged', () => {
    expect(afterSecond).toMatchObject(afterFirst);
    expect(Object.keys(afterSecond)).toHaveLength(4);
  });
});

describe.skipIf(WINDOWS)('a release to a folder', () => {
  it('stays as it was when an interrupted one left its working file linked to it', async () => {
    const folder = join(root, 'interrupted');
    await addToFolder(folder)('tarballs/engine-1.0.0.tgz', Buffer.from('one'));
    linkSync(join(folder, 'tarballs', 'engine-1.0.0.tgz'), join(folder, 'tarballs', 'engine-1.0.0.tgz.part'));
    expect(await rejectionMessage(addToFolder(folder)('tarballs/engine-1.0.0.tgz', Buffer.from('two')))).toMatch(/already released/);
    expect(contents(folder)).toEqual({ '/tarballs/engine-1.0.0.tgz': expect.anything() });
    expect(readFileSync(join(folder, 'tarballs', 'engine-1.0.0.tgz'), 'utf8')).toBe('one');
  });
});

describe.skipIf(WINDOWS)('what a release says it holds', () => {
  it('is what the tarball holds, not what the checkout does', async () => {
    const dir = join(root, 'compact');
    mkdirSync(dir);
    const compact = JSON.stringify({ name: '@boardsmith/engine', version: '4.0.0', scripts: { setup: 'npm link' }, devDependencies: { vitest: '5.1.2' } });
    writeFileSync(join(dir, 'package.json'), compact);
    execFileSync('git', ['init', '-q'], { cwd: dir });
    const { files, tarball, manifest } = await packRelease(dir);
    writeFileSync(join(dir, 'packed.tgz'), tarball);
    const shipped = execFileSync('tar', ['-xzOf', 'packed.tgz', 'package/package.json'], { cwd: dir });
    expect(shipped.length).not.toBe(compact.length);
    expect(files).toEqual([{ path: 'package.json', content: shipped }]);
    expect(JSON.parse(String(manifest))).toEqual({ name: '@boardsmith/engine', version: '4.0.0', dist: expect.objectContaining({ fileCount: 1, unpackedSize: shipped.length }) });
  });
});

describe.skipIf(WINDOWS)('npm and the registry', () => {
  it('installs the highest version, by number and not by spelling, and its command runs', () => {
    expect(installed.output).not.toMatch(/npm error/);
    expect(execFileSync(process.execPath, [join(latest, 'node_modules', '@boardsmith', 'engine', 'cli.js')], { encoding: 'utf8' })).toBe('one ten\n');
  });

  it('records the released tarball and its sha512 in the lockfile', () => {
    const locked = JSON.parse(readFileSync(join(latest, 'package-lock.json'), 'utf8')).packages['node_modules/@boardsmith/engine'];
    const sha512 = createHash('sha512').update(readFileSync(join(releases, 'tarballs', 'engine-1.10.0.tgz'))).digest('base64');
    expect(locked).toMatchObject({ version: '1.10.0', resolved: `${registry}/@boardsmith/engine/-/engine-1.10.0.tgz`, integrity: `sha512-${sha512}` });
  });

  it('still installs an older version', () => {
    expect(installedOlder.output).not.toMatch(/npm error/);
    expect(execFileSync(process.execPath, [join(older, 'node_modules', '@boardsmith', 'engine', 'cli.js')], { encoding: 'utf8' })).toBe('one nine\n');
  });

  it('refuses a tarball that is not the one released', () => {
    expect(refused).toMatchObject({ code: 1, output: expect.stringContaining('EINTEGRITY') });
  });

  it('runs the command without installing it first', () => {
    expect(started).toMatchObject({ code: 0, output: expect.stringContaining('one ten') });
  });
});

describe.skipIf(WINDOWS)('the private copy of the site', () => {
  it('sends the security headers the public one does, so what they block fails here first', async () => {
    const { headers } = await fetch(`${registry}/`);
    expect(Object.fromEntries(headers)).toMatchObject(Object.fromEntries(Object.entries(PAGE_HEADERS).map(([name, value]) => [name.toLowerCase(), value])));
  });
});

describe.skipIf(WINDOWS)('the registry over HTTP', () => {
  it.each(['PUT', 'POST', 'DELETE'])('refuses %s, since it is read-only', async (method) => {
    const response = await fetch(`${registry}/@boardsmith%2fengine`, { method });
    expect(response.status).toBe(405);
    expect(await response.json()).toEqual({ error: expect.stringMatching(/read-only/) });
  });

  it('offers no tarball of a release that was interrupted before its manifest', async () => {
    const half = join(root, 'half-released');
    await addToFolder(half)('tarballs/engine-3.0.0.tgz', Buffer.from('tarball'));
    expect((await fetch(`${await serve(half)}/@boardsmith/engine/-/engine-3.0.0.tgz`)).status).toBe(404);
  });

  it('answers whether a tarball is there without sending it', async () => {
    const response = await fetch(`${registry}/@boardsmith/engine/-/engine-1.9.0.tgz`, { method: 'HEAD' });
    expect({ status: response.status, body: await response.text() }).toEqual({ status: 200, body: '' });
  });

  it('says a package or version it does not have is not there', async () => {
    for (const path of ['/@boardsmith%2fother', '/@boardsmith/engine/-/engine-9.9.9.tgz', '/@boardsmith/engine/-/..%2f..%2fmanifests%2f1.9.0.json']) {
      expect((await fetch(registry + path)).status, path).toBe(404);
    }
  });

  it('lets a cache keep a tarball for good, and the list of versions only briefly', async () => {
    const [list, tarball] = await Promise.all([fetch(`${registry}/@boardsmith%2fengine`), fetch(`${registry}/@boardsmith/engine/-/engine-1.9.0.tgz`)]);
    expect(list.headers.get('cache-control')).toBe('public, max-age=60');
    expect(tarball.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    await tarball.arrayBuffer();
  });

  it('dates each version, which npm needs to hold back new ones', async () => {
    const { time } = await (await fetch(`${registry}/@boardsmith%2fengine`)).json();
    expect(Object.keys(time)).toEqual(expect.arrayContaining(['1.9.0', '1.10.0']));
    expect(Number.isNaN(Date.parse(time['1.9.0']))).toBe(false);
  });
});

describe.skipIf(WINDOWS)('a bucket too big to list at once', () => {
  it('still offers every version', async () => {
    const keys = ['manifests/1.0.0.json', 'manifests/1.1.0.json', 'manifests/notes.txt', 'manifests/1.2.0.json'];
    const paged: Releases = {
      list: async ({ cursor = '0' }) => ({ objects: [{ key: keys[Number(cursor)]!, uploaded: new Date(0) }], truncated: Number(cursor) < 3, cursor: String(Number(cursor) + 1) }),
      head: async () => ({}),
      get: async () => ({ body: '', text: async () => '{"dist":{}}' }),
    };
    const list = await (await registryResponse(new Request('https://boardsmith.dev/@boardsmith%2fengine'), paged)).json();
    expect(Object.keys(list.versions)).toEqual(['1.0.0', '1.1.0', '1.2.0']);
  });
});
