import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { trackedFiles } from './tracked-files.test-helper.mjs';

// Links this guard to the code it scans, so `--changed` runs it when one changes; Markdown is left out because importing it would mark it tested.
import.meta.glob(['/**/*.{ts,mjs,vue}', '/.planning/**']);

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SELF = 'scripts/no-planning-folder.test.mjs';
const FOLDER = '.planning';

// A leading identifier character or `)` means a member access such as `host.planning(`, not the folder.
const FOLDER_MENTION = '(^|[^[:alnum:]_$)])\\.planning([^[:alnum:]_]|$)';

function folderMentions() {
  try {
    return execFileSync('git', ['grep', '-n', '-E', FOLDER_MENTION, '--', `:!${SELF}`], { cwd: ROOT, encoding: 'utf-8' })
      .split('\n')
      .filter(Boolean);
  } catch (error) {
    if (error.status === 1) return [];
    throw error;
  }
}

describe(`the retired ${FOLDER} folder`, () => {
  it('tracks no file under it', () => {
    expect(trackedFiles([FOLDER]), `Move what a test needs next to the test, and leave plans out of the repository.`).toEqual([]);
  });

  it('is named by no tracked file', () => {
    expect(folderMentions(), `Point at a file that exists in the repository, or drop the reference.`).toEqual([]);
  });
});
