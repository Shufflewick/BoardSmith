import { afterAll, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { delimiter, join } from 'node:path';
import { boardsmithPackageRoot } from '../cli/lib/boardsmith-version.js';
import { spawnCli } from '../cli/spawn-cli.test-helper.js';
import { rejectionMessage } from '../testing/rejection.test-helper.js';
import { tempTree } from '../testing/temp-tree.test-helper.js';
import { bucketReleases, type DeployKey } from './bucket-releases.js';
import { addToFolder, folderReleases } from './folder-releases.js';
import { SITE } from './pages.js';
import { BUCKET } from './r2.js';
import { releasedVersions } from './registry.js';
import { addRelease, packRelease } from './release.js';
import { builtSite, deploySite, requireStartCommands, wranglerDeploy } from './site-command.js';
import wrangler from './wrangler.json';

// Only BoardSmith's owner deploys, from a Mac.
const WINDOWS = process.platform === 'win32';

const root = tempTree('bs-site-command-');

async function releasePackage(name: string, version: string, cli: string): Promise<void> {
  const dir = join(root, `${name}-${version}`);
  mkdirSync(join(dir, 'game'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@boardsmith/engine', version, type: 'module', bin: { boardsmith: './cli.js' } }));
  writeFileSync(join(dir, 'game', 'package.json'), JSON.stringify({ name: 'my-game', dependencies: { '@boardsmith/engine': '*' } }));
  writeFileSync(join(dir, 'cli.js'), `#!/usr/bin/env node\n${cli}\n`);
  execFileSync('git', ['init', '-q'], { cwd: dir });
  await addRelease(await packRelease(dir), addToFolder(join(root, name)));
}

// Writes a game that installs this package, whose `boardsmith` then answers each check.
const WORKS = `import { cpSync } from 'node:fs';
const command = process.argv[2];
if (command === 'init') cpSync(new URL('game', import.meta.url), 'my-game', { recursive: true });`;
const REFUSES_WORLDS = "if (process.argv.includes('--world')) { console.error('unknown option --world'); process.exit(1); }";
const FAILS_ITS_TESTS = `${WORKS}\nif (command === 'test') { console.error('1 test failed'); process.exit(1); }`;

async function tryCommands() {
  await releasePackage('mended', '0.2.0', REFUSES_WORLDS);
  await releasePackage('mended', '0.10.0', WORKS);
  await releasePackage('broken', '0.2.0', REFUSES_WORLDS);
  await releasePackage('worsened', '0.2.0', WORKS);
  await releasePackage('worsened', '0.10.0', REFUSES_WORLDS);
  await releasePackage('untested', '0.2.0', FAILS_ITS_TESTS);
  const longAgo = new Date('2026-01-01');
  utimesSync(join(root, 'worsened', 'manifests', '0.2.0.json'), longAgo, longAgo);
  // An owner's own npm setting that passes over new releases, which a visitor's npm would not have.
  vi.stubEnv('npm_config_min_release_age', '7');
  return Promise.all([
    requireStartCommands(root, folderReleases(join(root, 'mended'))).then(() => 'every command ran'),
    rejectionMessage(requireStartCommands(root, folderReleases(join(root, 'broken')))),
    rejectionMessage(requireStartCommands(root, folderReleases(join(root, 'worsened')))),
    rejectionMessage(requireStartCommands(root, folderReleases(join(root, 'untested')))),
  ]).finally(() => vi.unstubAllEnvs());
}

// npm takes seconds, so it runs here, where no test timeout applies.
const [mended, broken, worsened, untested] = WINDOWS ? [] : await tryCommands();

const account = '0123456789abcdef0123456789abcdef';

async function deploy(answers: string[], check = async (): Promise<void> => {}) {
  const uploaded: DeployKey[] = [];
  const said: string[] = [];
  const asked: { said: number; hidden: boolean }[] = [];
  const left = [...answers];
  const error = await deploySite({
    ask: async (_question, { hidden = false } = {}) => {
      asked.push({ said: said.length, hidden });
      return left.shift()!;
    },
    say: (line) => said.push(line),
    check,
    upload: async (key) => void uploaded.push(key),
  }).then(() => undefined, (thrown: Error) => thrown.message);
  return { uploaded, said: said.join('\n'), asked, error };
}

describe('boardsmith site deploy', () => {
  it('puts nothing online without a whole deploy key', async () => {
    for (const answers of [[''], [account, ''], ['yes', 'token'], ['../../user', 'token']]) {
      expect(await deploy(answers)).toMatchObject({ uploaded: [], error: expect.stringMatching(/Nothing was/) });
    }
  });

  it('says it is public before it asks, then deploys with the key the owner pastes and never shows the token', async () => {
    const { uploaded, said, asked, error } = await deploy([account, 'hidden-token']);
    expect(error).toBeUndefined();
    expect(uploaded).toEqual([{ account, token: 'hidden-token' }]);
    expect(asked).toEqual([{ said: 1, hidden: false }, { said: 1, hidden: true }]);
    expect(said).toMatch(/public/);
    expect(said).not.toContain('hidden-token');
  });

  it('deploys nothing when its check fails', async () => {
    expect(await deploy([account, 'token'], async () => { throw new Error('init failed'); })).toMatchObject({ uploaded: [], error: 'init failed' });
  });

  it('refuses before a first release, whose absence would break the home page', async () => {
    expect(await rejectionMessage(requireStartCommands(root, folderReleases(join(root, 'none'))))).toMatch(/Nothing was deployed.*boardsmith release/s);
  });
});

describe.skipIf(WINDOWS)('the home page\'s commands before a deploy', () => {
  it('must all run in the newest release, whatever an older one did', () => {
    expect(mended).toBe('every command ran');
    for (const refusal of [broken, worsened]) expect(refusal).toMatch(/Nothing was deployed.*init my-game --world\n.*unknown option --world/s);
  });

  it('must each make a game that passes every check as it is', () => {
    expect(untested).toMatch(/Nothing was deployed.*fails `npx boardsmith test`.*init my-game\n.*1 test failed/s);
  });
});

const servers: Server[] = [];
afterAll(() => servers.forEach((server) => server.close()));

// Answers as Cloudflare documents listing and reading a bucket's objects, one object to a page.
async function cloudflare(objects: Record<string, string>): Promise<string> {
  const at = `/client/v4/accounts/${account}/r2/buckets/${BUCKET}/objects`;
  const server = createServer((request, response) => {
    const url = new URL(request.url!, 'http://localhost');
    if (request.headers.authorization !== 'Bearer token') return response.writeHead(403).end();
    if (url.pathname !== at) {
      const body = objects[url.pathname.slice(at.length + 1)];
      return body === undefined ? response.writeHead(404).end() : response.end(body);
    }
    const keys = Object.keys(objects).filter((key) => key.startsWith(url.searchParams.get('prefix')!));
    const index = Number(url.searchParams.get('cursor') ?? 0);
    const result = keys.slice(index, index + 1).map((key) => ({ key, last_modified: '2027-01-01T00:00:00Z' }));
    return response.end(JSON.stringify({ result, result_info: { cursor: String(index + 1), is_truncated: index + 1 < keys.length } }));
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('the releases a deploy reads from the bucket', () => {
  it('are every version there, a page at a time', async () => {
    const releases = bucketReleases({ account, token: 'token' }, await cloudflare({ 'manifests/0.1.0.json': '{}', 'manifests/0.2.0.json': '{"a":1}', 'manifests/lock-check': '', 'tarballs/engine-0.1.0.tgz': 'tarball' }));
    expect([...(await releasedVersions(releases)).keys()]).toEqual(['0.1.0', '0.2.0']);
    expect(await (await releases.get('manifests/0.2.0.json'))!.text()).toBe('{"a":1}');
    expect(await releases.head('manifests/0.3.0.json')).toBeNull();
  });

  it('cannot be read with a refused token, which is not repeated', async () => {
    const message = await rejectionMessage(releasedVersions(bucketReleases({ account, token: 'do-not-show' }, await cloudflare({}))));
    expect(message).toMatch(/403.*Workers R2 Storage Read/);
    expect(message).not.toContain('do-not-show');
  });
});

describe('what wrangler is told to deploy', () => {
  const repo = boardsmithPackageRoot();

  it('is the pages the command builds and the bucket a release goes to', () => {
    expect(join(repo, 'src', 'site', wrangler.assets.directory)).toBe(builtSite(repo));
    expect(wrangler.r2_buckets.map((bucket) => bucket.bucket_name)).toEqual([BUCKET]);
  });

  it('can be reached only at the site\'s own domain', () => {
    expect(wrangler.routes).toEqual([{ pattern: new URL(SITE).host, custom_domain: true }]);
    expect(wrangler).toMatchObject({ workers_dev: false, preview_urls: false });
  });

  it('answers a registry address opened in a browser, which Cloudflare otherwise takes for a missing page', () => {
    expect(wrangler.assets.run_worker_first).toEqual(['/@*']);
  });
});

describe.skipIf(WINDOWS)('wrangler', () => {
  afterAll(() => vi.unstubAllEnvs());

  it('gets only the key the owner pasted, whatever else this machine has set or keeps in .env', async () => {
    const bin = join(root, 'bin');
    mkdirSync(bin);
    const key = { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: 'pasted' };
    // Fails, saying what differed, unless it is run as it should be.
    writeFileSync(join(bin, 'wrangler'), `#!/usr/bin/env node
const { deepStrictEqual } = require('node:assert');
deepStrictEqual(Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(CLOUDFLARE|CF|WRANGLER)_/.test(name))), ${JSON.stringify(key)});
deepStrictEqual(process.argv.slice(2, 4), ['deploy', '--env-file=/dev/null']);
`, { mode: 0o755 });
    vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH}`);
    for (const name of ['CLOUDFLARE_API_KEY', 'CLOUDFLARE_EMAIL', 'CLOUDFLARE_API_BASE_URL', 'CLOUDFLARE_API_TOKEN']) vi.stubEnv(name, 'inherited');

    await expect(wranglerDeploy(root, { account, token: 'pasted' })).resolves.toBeUndefined();
  });
});

describe('asking the owner', () => {
  it('is refused where there is no terminal, so a script cannot answer', async () => {
    const [site, release] = await Promise.all([spawnCli(['site', 'deploy']), spawnCli(['release'])]);
    for (const run of [site, release]) {
      expect(run.code).toBe(1);
      expect(run.stderr).toMatch(/owner/);
    }
  }, 60_000);
});
