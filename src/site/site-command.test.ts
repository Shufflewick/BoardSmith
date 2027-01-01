import { describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { boardsmithPackageRoot } from '../cli/lib/boardsmith-version.js';
import { spawnCli } from '../cli/spawn-cli.test-helper.js';
import { rejectionMessage } from '../testing/rejection.test-helper.js';
import { tempTree } from '../testing/temp-tree.test-helper.js';
import { BUCKET } from './bucket.js';
import type { Cloudflare } from './cloudflare.js';
import { addToFolder, folderReleases } from './folder-releases.js';
import { SITE } from './pages.js';
import { addRelease, packRelease } from './release.js';
import { builtSite, deploySite, requireOwnCheckout, requireStartCommands } from './site-command.js';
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

const cloudflare: Cloudflare = { account: 'account', send: async () => new Response() };

async function deploy({ named, answer, merged = async () => 'the commit', check = async () => {} }: { named?: string; answer?: string; merged?: () => Promise<string>; check?: () => Promise<void> }) {
  const did: string[] = [];
  const error = await deploySite({
    named,
    ask: answer === undefined ? undefined : async () => (did.push('asked'), answer),
    commit: 'the commit',
    merged,
    say: (line) => did.push(/makes boardsmith\.dev public/.test(line) ? 'said it is public' : 'said it checks'),
    open: async () => (did.push('signed in'), cloudflare),
    check: async (using) => {
      expect(using).toBe(cloudflare);
      await check();
      did.push('checked');
    },
    upload: async (using) => {
      expect(using).toBe(cloudflare);
      did.push('uploaded');
    },
  }).then(() => undefined, (thrown: Error) => thrown.message);
  return { did, error };
}

const DEPLOYED = ['signed in', 'said it checks', 'checked', 'uploaded'];

describe('boardsmith site deploy', () => {
  it('says it is public, then checks and deploys when the command names the domain, or on a yes at a terminal', async () => {
    expect(await deploy({ named: 'boardsmith.dev' })).toEqual({ error: undefined, did: ['said it is public', ...DEPLOYED] });
    expect(await deploy({ answer: 'yes' })).toEqual({ error: undefined, did: ['said it is public', 'asked', ...DEPLOYED] });
  });

  it('does not even sign in without a yes', async () => {
    for (const run of [{}, { named: 'example.com' }, { answer: 'no' }]) {
      const { did, error } = await deploy(run);
      expect(did).not.toContain('signed in');
      expect(error).toMatch(/Nothing was made public/);
    }
  });

  it('deploys nothing when its check fails', async () => {
    const { did, error } = await deploy({ named: 'boardsmith.dev', check: async () => { throw new Error('init failed'); } });
    expect(did).not.toContain('uploaded');
    expect(error).toBe('init failed');
  });

  it.each([
    ['has changes', async () => { throw new Error('uncommitted changes'); }, 'uncommitted changes'],
    ['is at another commit, even a merged one', async () => 'another commit', /^Nothing was deployed\. This checkout moved to another commit/],
  ])('deploys nothing when the checkout %s once its check is done (#2269)', async (_, after, why) => {
    const { did, error } = await deploy({ named: 'boardsmith.dev', merged: after });
    expect(did.at(-1)).toBe('checked');
    expect(error).toMatch(why);
  });

  it('refuses to run from another checkout, whose own pages it would deploy (#2269)', () => {
    expect(() => requireOwnCheckout(boardsmithPackageRoot())).not.toThrow();
    expect(() => requireOwnCheckout(root)).toThrow(/Nothing was deployed.*`node bin\/boardsmith\.js site deploy`/s);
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

describe('boardsmith site deploy, as it is typed where there is no terminal', () => {
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, stdio: 'pipe' });

  it('refuses a checkout that is not merged, and then asks for a yes in chat to the domain', async () => {
    const checkout = join(root, 'checkout');
    mkdirSync(join(checkout, 'src', 'stepped'), { recursive: true });
    writeFileSync(join(checkout, 'package.json'), '{}');
    mkdirSync(join(checkout, 'src', 'site'));
    writeFileSync(join(checkout, 'src', 'site', 'wrangler.json'), JSON.stringify(wrangler));
    git(checkout, 'init', '-q', '-b', 'main');
    const draft = await spawnCli(['site', 'deploy'], checkout);
    expect(draft).toMatchObject({ code: 1, stderr: expect.stringMatching(/uncommitted/) });

    git(checkout, 'add', 'package.json', 'src/site/wrangler.json');
    git(checkout, 'commit', '-q', '-m', 'one');
    git(root, 'clone', '-q', '--bare', checkout, join(root, 'origin.git'));
    git(checkout, 'remote', 'add', 'origin', join(root, 'origin.git'));
    const unnamed = await spawnCli(['site', 'deploy'], checkout);
    const misnamed = await spawnCli(['site', 'deploy', 'example.com'], checkout);
    expect(unnamed).toMatchObject({ code: 1, stderr: expect.stringMatching(/in chat.*`boardsmith site deploy boardsmith\.dev`/) });
    expect(misnamed).toMatchObject({ code: 1, stderr: expect.stringMatching(/names example\.com/) });
  }, 60_000);
});
