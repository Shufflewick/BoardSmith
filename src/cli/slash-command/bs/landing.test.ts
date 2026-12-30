import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import { beforeEach, describe, expect, it } from 'vitest';
import { commitAll, git, recordPassingVerify, writeFiles } from '../../lib/verify-result.test-helper.js';
import { CLI_BIN } from '../../spawn-cli.test-helper.js';
import { tempTree } from '../../../testing/temp-tree.test-helper.js';
import { skillMarkdown } from '../skill-markdown.test-helper.js';

const landing = skillMarkdown('bs/state-machine.md').split('\n## Branches and Landing\n')[1]!.split('\n## ')[0]!;
const [, landCommand] = [...landing.matchAll(/```bash\n([\s\S]*?)```/g)].map((match) => match[1]!);

let game: string;
let origin: string;
let bin: string;
let mutate: string;

// The command as the skill writes it, in a shell whose npx runs this checkout's boardsmith, but for mutate, which has tests of its own.
async function land(): Promise<{ landed: boolean; output: string }> {
  const run = promisify(execFile)('sh', ['-c', landCommand!.replaceAll('<branch>', 'chunk-deal')], {
    cwd: game,
    env: { ...process.env, MUTATE: mutate, PATH: `${bin}${delimiter}${process.env.PATH}` },
  });
  return run.then(
    ({ stdout, stderr }) => ({ landed: true, output: stdout + stderr }),
    (error: { stdout: string; stderr: string }) => ({ landed: false, output: error.stdout + error.stderr }),
  );
}

const at = (dir: string, ref: string) => git(dir, 'rev-parse', ref).trim();
const branches = () => git(game, 'branch', '--format=%(refname:short)').trim().split('\n');

// The skills land from a POSIX shell. Each landing starts the CLI, which takes seconds on a busy machine, so the timeout only stops a hang.
describe.skipIf(process.platform === 'win32')("the landing command, run as state-machine.md writes it (#2235)", { timeout: 180_000 }, () => {
  let scaffold: string;

  beforeEach(async () => {
    const root = tempTree('bs-landing-');
    [game, origin, bin] = ['game', 'origin.git', 'bin'].map((name) => join(root, name)) as [string, string, string];
    mutate = 'true';
    for (const dir of [game, bin]) mkdirSync(dir);
    writeFileSync(join(bin, 'npx'), `#!/bin/sh\n[ "$1" = boardsmith ] && shift\n[ "$1" = mutate ] && exec "$MUTATE"\nexec "${process.execPath}" "${CLI_BIN}" "$@"\n`);
    chmodSync(join(bin, 'npx'), 0o755);
    git(root, 'init', '-q', '--bare', '-b', 'main', origin);
    git(game, 'init', '-q', '-b', 'main');
    await writeFiles(game, { 'rules.ts': 'export const cards = 5;\n' });
    scaffold = commitAll(game, 'scaffold');
    git(game, 'remote', 'add', 'origin', origin);
    git(game, 'push', '-q', '-u', 'origin', 'main');
    git(game, 'switch', '-q', '-c', 'chunk-deal', 'main');
    await writeFiles(game, { 'rules.ts': 'export const cards = 7;\n' });
  });

  it('puts the exact verified commit on main, here and on origin, and deletes the branch', async () => {
    const verified = await recordPassingVerify(game);
    expect(await land()).toMatchObject({ landed: true });
    expect([at(game, 'main'), at(origin, 'main'), at(game, 'HEAD')]).toEqual([verified, verified, verified]);
    expect(branches()).toEqual(['main']);
  });

  it.each([
    ['a commit made after verify', 'No `boardsmith verify` result for the current commit', async () => {
      await recordPassingVerify(game);
      commitAll(game, 'one more change');
    }],
    ["a chunk's fast checks", 'not the full verify', () => recordPassingVerify(game, { chunk: 'deal' })],
    ['uncommitted work', 'uncommitted changes', async () => {
      await recordPassingVerify(game);
      await writeFiles(game, { 'left-out.ts': '' });
    }],
    ['a change no test notices, whatever verify result is on file', '', async () => {
      await recordPassingVerify(game);
      mutate = 'false';
    }],
  ])('refuses %s, and lands nothing', async (_, why, prepare) => {
    await prepare();
    expect(await land()).toMatchObject({ landed: false, output: expect.stringContaining(why) });
    expect([at(game, 'main'), at(origin, 'main')]).toEqual([scaffold, scaffold]);
    expect(branches()).toContain('chunk-deal');
  });

  it('refuses a branch without the newest main, and lands it once main is merged in and verified', async () => {
    await recordPassingVerify(game);
    const elsewhere = join(tempTree('bs-landing-other-'), 'game');
    git(game, 'clone', '-q', origin, elsewhere);
    await writeFiles(elsewhere, { 'notes.md': 'from another machine\n' });
    const theirs = commitAll(elsewhere, 'work from another machine');
    git(elsewhere, 'push', '-q', 'origin', 'main');

    expect(await land()).toMatchObject({ landed: false });
    expect([at(game, 'main'), at(origin, 'main'), at(game, 'HEAD')]).toEqual([scaffold, theirs, at(game, 'chunk-deal')]);

    git(game, 'fetch', '-q', 'origin');
    git(game, 'merge', '-q', '--no-edit', 'origin/main');
    const verified = await recordPassingVerify(game);
    expect(await land()).toMatchObject({ landed: true });
    expect([at(game, 'main'), at(origin, 'main')]).toEqual([verified, verified]);
  });

  it('finishes a landing whose push was refused when it is run again', async () => {
    const verified = await recordPassingVerify(game);
    const hook = join(origin, 'hooks', 'pre-receive');
    writeFileSync(hook, '#!/bin/sh\necho "closed for the night"\nexit 1\n');
    chmodSync(hook, 0o755);
    expect(await land()).toMatchObject({ landed: false, output: expect.stringContaining('closed for the night') });
    expect([at(game, 'main'), at(origin, 'main')]).toEqual([scaffold, scaffold]);

    chmodSync(hook, 0o644);
    expect(await land()).toMatchObject({ landed: true });
    expect(at(origin, 'main')).toBe(verified);
    expect(branches()).toEqual(['main']);
  });
});
