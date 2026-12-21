import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { trackedFiles } from './tracked-files.test-helper.mjs';

// Links this guard to the files it scans, so `--changed` runs it when one changes; the folder itself is a rerun trigger in vitest.config.ts, so an ignored leftover there is never parsed (#2105).
import.meta.glob(['/**/*.{md,ts,mjs,vue}', '!/{dist,coverage,scratchpad}/**']);

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SELF = 'scripts/no-planning-folder.test.mjs';
const CONFIG = 'vitest.config.ts';
const FOLDER = '.planning';

// A leading identifier character or `)` means a member access such as `host.planning(`, not the folder.
const FOLDER_MENTION = '(^|[^[:alnum:]_$)])\\.planning([^[:alnum:]_]|$)';
// The folder's own documents, such as 177-CONTEXT.md, 177-FINAL-PROOF.md, TRACK-B-FINDINGS.md or bs-skills-plan.md, went with it.
const DOCUMENT_MENTION =
  '[0-9]-([A-Z]+-)*(CONTEXT|RESEARCH|PROOF|EXPERIMENTS|PLAN|REVIEW|SUMMARY|FIXTURES)([^[:alnum:]]|$)' +
  '|bs-skills-plan|[A-Z]-FINDINGS|MILESTONE-AUDIT|v[0-9.]+-(ROADMAP|REQUIREMENTS)';

function mentions(pattern) {
  try {
    return execFileSync('git', ['grep', '-n', '-E', pattern, '--', `:!${SELF}`, `:!${CONFIG}`], { cwd: ROOT, encoding: 'utf-8' })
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
    expect(mentions(FOLDER_MENTION), `Point at a file that exists in the repository, or drop the reference.`).toEqual([]);
  });

  it('is named by no tracked file through one of its documents', () => {
    expect(mentions(DOCUMENT_MENTION), `State the rule itself instead of citing the retired planning document.`).toEqual([]);
  });
});
