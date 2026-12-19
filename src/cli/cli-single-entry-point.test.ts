import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { generatePackageJson } from './lib/project-scaffold.js';

// A spawn can exceed vitest's 5s default under load; a hang guard, not a budget (spawn-cli.test-helper.ts).
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const execFileAsync = promisify(execFile);

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, '..', '..');
const CLI_BIN = join(REPO_ROOT, 'bin', 'boardsmith.js');
const PIPELINE_BIN = join(REPO_ROOT, 'bin', 'boardsmith-pipeline.js');

const LINK_COMMAND = 'npm link';

describe('the CLI is the only entry point', () => {
  describe("BoardSmith's own package.json", () => {
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf-8'));

    it('declares exactly one script, and it links the CLI', () => {
      const names = Object.keys(pkg.scripts);
      expect(names).toHaveLength(1);
      expect(pkg.scripts[names[0]]).toBe(LINK_COMMAND);
    });

    it('has no npm lifecycle hook doing build work', () => {
      // These scripts run implicitly, hiding work from the CLI; `boardsmith pack` builds the bundle explicitly.
      for (const hook of ['prepack', 'prepare', 'prepublishOnly', 'postinstall']) {
        expect(pkg.scripts).not.toHaveProperty(hook);
      }
    });

    it('still exposes the boardsmith bins that the link script installs', () => {
      expect(Object.keys(pkg.bin)).toEqual(['boardsmith', 'boardsmith-pipeline']);
    });
  });

  describe('scaffolded game projects', () => {
    const generated = JSON.parse(
      generatePackageJson(
        {
          name: 'test-game',
          backend: 'table' as const,
          displayName: 'Test Game',
          description: 'x',
          playerCount: { min: 2, max: 4 },
        },
        '/tmp/test-game',
      ),
    );

    it('get no scripts at all — the CLI is their one interface', () => {
      expect(generated).not.toHaveProperty('scripts');
    });

    it('still depend on boardsmith, so npx boardsmith resolves locally', () => {
      expect(generated.dependencies).toHaveProperty('boardsmith');
    });
  });

  describe('every capability that used to be an npm script is a CLI command', () => {
    let help = '';

    beforeAll(async () => {
      const [author, pipeline] = await Promise.all(
        [CLI_BIN, PIPELINE_BIN].map((bin) => execFileAsync(process.execPath, [bin, '--help'], { cwd: REPO_ROOT })),
      );
      help = author.stdout + pipeline.stdout;
    });

    const replacements: Array<[removedScript: string, command: string]> = [
      ['test', 'test'],
      ['test:watch', 'test'],
      ['build:cli', 'build'],
      ['lint', 'lint'],
      ['lint:css', 'lint'],
      ['audit', 'audit'],
      ['audit:dead-code', 'audit'],
      ['audit:duplication', 'audit'],
      ['harness:ingest', 'harness-ingest'],
    ];

    for (const [removedScript, command] of replacements) {
      it(`\`npm run ${removedScript}\` -> \`${command}\` command`, () => {
        expect(help).toMatch(new RegExp(`^\\s+${command}[\\s[]`, 'm'));
      });
    }
  });
});
