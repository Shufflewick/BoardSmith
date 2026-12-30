import { describe, expect, it } from 'vitest';
import { deploySite } from './site.js';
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

describe('asking the owner', () => {
  it('is refused where there is no terminal, so a script or an agent cannot answer', async () => {
    const [site, release] = await Promise.all([spawnCli(['site', 'deploy']), spawnCli(['release'])]);
    for (const run of [site, release]) {
      expect(run.code).toBe(1);
      expect(run.stderr).toMatch(/owner/);
    }
  }, 60_000);
});
