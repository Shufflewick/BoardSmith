import { homedir, userInfo } from 'node:os';
import type { PackedFile } from './release.js';

// No pictures, fonts or sounds: each needs someone to say it may be shared, and adding its kind here is where they say so.
const KINDS = /(?:^LICENSE|\.(?:ts|vue|js|mjs|json|md|css|html))$/;

const SECRET = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|npm_|sk_live_|rk_live_|sk-ant-)[\w-]{20,}|\bAKIA[A-Z0-9]{16}\b/;

// An author does not have it, and npm's package of that name is someone else's.
const PRIVATE_TOOL = /agent[-_ ]?policy/i;

export function packageProblems(files: readonly PackedFile[]): string[] {
  // Both, since homedir() reads HOME, which a test run points somewhere else (#2256).
  const homes = [homedir(), userInfo().homedir];
  return files.flatMap(({ path, content }) => {
    const text = content.toString('utf8');
    return [
      ...(KINDS.test(path) ? [] : [`${path} is not a kind of file the package ships. Leave it out with "files" in package.json, or allow its kind in src/site/package-check.ts.`]),
      ...(homes.some((home) => text.includes(home)) ? [`${path} names this machine's home folder. Write the path relative to the package.`] : []),
      ...(SECRET.test(text) ? [`${path} holds what looks like a secret. Remove it, and replace the secret if it was real.`] : []),
      ...(PRIVATE_TOOL.test(text) ? [`${path} names a private tool that only BoardSmith's own repositories use. Say what an author runs instead, such as \`npx boardsmith verify\`.`] : []),
    ];
  });
}
