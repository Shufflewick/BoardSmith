import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SITE } from '../../site/pages.js';
import { BUCKET } from '../../site/r2.js';
import wrangler from '../../site/wrangler.json';
import { boardsmithPackageRoot } from '../lib/boardsmith-version.js';
import { builtSite, deploySite } from './site.js';
import { spawnCli } from '../spawn-cli.test-helper.js';

async function deploy(answer: string) {
  const ran: string[] = [];
  const said: string[] = [];
  const error = await deploySite({ ask: async () => answer, say: (line) => said.push(line), build: () => ran.push('build'), upload: async () => void ran.push('upload') })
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
    expect(ran).toEqual(['build', 'upload']);
  });
});

describe('what wrangler is told to deploy', () => {
  const root = boardsmithPackageRoot();

  it('is the pages the command builds and the bucket a release goes to', () => {
    expect(join(root, 'src', 'site', wrangler.assets.directory)).toBe(builtSite(root));
    expect(wrangler.r2_buckets.map((bucket) => bucket.bucket_name)).toEqual([BUCKET]);
  });

  it('can be reached only at the site\'s own domain', () => {
    expect(wrangler.routes).toEqual([{ pattern: new URL(SITE).host, custom_domain: true }]);
    expect(wrangler).toMatchObject({ workers_dev: false, preview_urls: false });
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
