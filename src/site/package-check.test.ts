import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { packageProblems } from './package-check.js';

const file = (path: string, content = '') => ({ path, content: Buffer.from(content) });

describe('what a release may contain', () => {
  it('accepts source, docs and the license', () => {
    expect(packageProblems([file('LICENSE'), file('package.json', '{}'), file('src/ui/Board.vue'), file('docs/rules.md', 'Write to /Users/me or ~/games.')])).toEqual([]);
  });

  it.each(['src/ui/card.png', 'docs/font.woff2', '.env', 'src/.env.local', 'keys/release.pem', 'src/ui/sound.mp3'])('refuses %s, a kind of file nobody has cleared', (path) => {
    expect(packageProblems([file(path)])).toEqual([expect.stringContaining(path)]);
  });

  it.each([['HOME names', homedir()], ['the account has', userInfo().homedir]])('refuses a path in the home folder %s', (_, home) => {
    expect(packageProblems([file('dist/cli.js', `// ${join(home, 'BoardSmith', 'src')}`)])).toEqual([expect.stringMatching(/dist\/cli\.js.*home folder/)]);
  });

  it.each(['Run `agent-policy verify`.', '.agent-policy.json', 'import policy from "agentPolicy";'])("refuses %s, a tool only BoardSmith's own repositories have (#2235)", (text) => {
    expect(packageProblems([file('docs/start.md', text)])).toEqual([expect.stringMatching(/docs\/start\.md.*private tool/)]);
  });

  it.each([
    ['a private key', ['-----BEGIN', 'PRIVATE KEY-----'].join(' ')],
    ['a GitHub token', `ghp_${'a1B2'.repeat(9)}`],
    ['an npm token', `npm_${'a1B2'.repeat(9)}`],
    ['an AWS key', `AKIA${'ABCD'.repeat(4)}`],
    ['a live Stripe key', `sk_live_${'a1B2'.repeat(6)}`],
  ])('refuses %s, and does not repeat it', (_, secret) => {
    const problems = packageProblems([file('src/a.ts', `const key = '${secret}';`)]);
    expect(problems).toEqual([expect.stringMatching(/src\/a\.ts.*secret/)]);
    expect(problems[0]).not.toContain(secret);
  });
});
