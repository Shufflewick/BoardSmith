import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { addToFolder } from '../../site/folder-releases.js';
import { SITE } from '../../site/pages.js';
import { BUCKET } from '../../site/r2.js';
import { addRelease, packRelease } from '../../site/release.js';
import wrangler from '../../site/wrangler.json';
import { boardsmithPackageRoot } from '../lib/boardsmith-version.js';
import { rejectionMessage } from '../../testing/rejection.test-helper.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { builtSite, deploySite, requireStartCommands } from './site.js';
import { spawnCli } from '../spawn-cli.test-helper.js';

const root = tempTree('bs-site-command-');

async function runCommands(name: string, cli: string): Promise<void> {
  const dir = join(root, name);
  mkdirSync(dir);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@boardsmith/engine', version: '0.2.0', type: 'module', bin: { boardsmith: './cli.js' } }));
  writeFileSync(join(dir, 'cli.js'), `#!/usr/bin/env node\n${cli}\n`);
  execFileSync('git', ['init', '-q'], { cwd: dir });
  await requireStartCommands(root, async (releases) => addRelease(await packRelease(dir), addToFolder(releases)));
}

// npm takes seconds, so it runs here, where no test timeout applies.
const [works, refusesWorlds] = await Promise.all([
  runCommands('works', "import { mkdirSync } from 'node:fs'; mkdirSync(process.argv[3]);").then(() => 'every command ran'),
  rejectionMessage(runCommands('no-worlds', "if (process.argv.includes('--world')) { console.error('unknown option --world'); process.exit(1); }")),
]);

async function deploy(answer: string, check = async (): Promise<void> => {}) {
  const ran: string[] = [];
  const said: string[] = [];
  const error = await deploySite({ ask: async () => answer, say: (line) => said.push(line), check, upload: async () => void ran.push('upload') })
    .then(() => undefined, (thrown: Error) => thrown.message);
  return { ran, said: said.join('\n'), error };
}

describe('boardsmith site deploy', () => {
  it('puts nothing online unless the owner types the site\'s name', async () => {
    for (const answer of ['', 'y', 'yes', 'boardsmith']) {
      expect(await deploy(answer)).toMatchObject({ ran: [], error: expect.stringMatching(/Nothing was deployed/) });
    }
  });

  it('says it is public before it asks, and deploys once the owner has typed it', async () => {
    const { ran, said, error } = await deploy('boardsmith.dev');
    expect(said).toMatch(/public/);
    expect(error).toBeUndefined();
    expect(ran).toEqual(['upload']);
  });

  it('does not ask, or deploy, when its check fails', async () => {
    const { ran, said, error } = await deploy('boardsmith.dev', async () => { throw new Error('init failed'); });
    expect({ ran, error }).toEqual({ ran: [], error: 'init failed' });
    expect(said).not.toMatch(/public:/);
  });

  it('goes ahead only when every command on the home page runs', () => {
    expect(works).toBe('every command ran');
    expect(refusesWorlds).toMatch(/Nothing was deployed.*init my-game --world\n.*unknown option --world/s);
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

describe('asking the owner', () => {
  it('is refused where there is no terminal, so a script or an agent cannot answer', async () => {
    const [site, release] = await Promise.all([spawnCli(['site', 'deploy']), spawnCli(['release'])]);
    for (const run of [site, release]) {
      expect(run.code).toBe(1);
      expect(run.stderr).toMatch(/owner/);
    }
  }, 60_000);
});
