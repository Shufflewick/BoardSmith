import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

import { assertBareName, assertGameName } from './user-name.js';

// Links the files this test reads by path, so `--changed` runs it when one alone changes (#1418).
import.meta.glob([
  '../cli.ts',
  '../pipeline-cli.ts',
  '../commands/{init,chunk-provenance,claim-quotes,chunk-signoff,constraint-check,test-step-check,parallel-check,chunk-merge,review-gate}.ts',
]);

describe('assertGameName', () => {
  it('accepts the kebab-case names the catalogue actually uses', () => {
    for (const name of ['hex', 'go-fish', 'doom-machine', 'one-two-punch', 'lacuna-expanse', 'seven']) {
      expect(() => assertGameName(name)).not.toThrow();
    }
    expect(() => assertGameName('catan-1995')).not.toThrow();
  });

  it('refuses a path-shaped name, which is the whole of #240', () => {
    expect(() => assertGameName('/private/tmp/scratch/mygame')).toThrow(/path, not a name/);
    expect(() => assertGameName('nested/mygame')).toThrow(/path, not a name/);
    expect(() => assertGameName('../mygame')).toThrow(/path, not a name/);
    expect(() => assertGameName('..')).toThrow(/path, not a name/);
    expect(() => assertGameName('.')).toThrow(/path, not a name/);
    expect(() => assertGameName('~/mygame')).toThrow(/path, not a name/);
    expect(() => assertGameName('c:\\games\\mygame')).toThrow(/path, not a name/);
  });

  it('tells a path-shaped name to cd first rather than silently relocating', () => {
    expect(() => assertGameName('/tmp/scratch/mygame')).toThrow(/cd <the-parent-directory>/);
    expect(() => assertGameName('/tmp/scratch/mygame')).toThrow(/boardsmith init my-game/);
  });

  it('refuses a scoped name and says why a game name has no scope', () => {
    expect(() => assertGameName('@me/game')).toThrow(/not npm-scoped/);
    expect(() => assertGameName('@me/game')).toThrow(/Try: boardsmith init game/);
  });

  it('refuses a name whose PascalCase form would not be a TypeScript identifier', () => {
    // toPascalCase splits only on - and _, so a space, dot or leading digit makes source that does not parse.
    expect(() => assertGameName('My Game')).toThrow(/kebab-case/);
    expect(() => assertGameName('my.game')).toThrow(/kebab-case/);
    expect(() => assertGameName('7-wonders')).toThrow(/kebab-case/);
  });

  it('refuses uppercase, underscores and stray hyphens', () => {
    for (const name of ['MyGame', 'my_game', '-mygame', 'mygame-', 'my--game']) {
      expect(() => assertGameName(name)).toThrow(/kebab-case/);
    }
  });

  it('offers the kebab-case form of what was typed, without ever substituting it', () => {
    expect(() => assertGameName('My Game')).toThrow(/Try: boardsmith init my-game/);
    expect(() => assertGameName('MyGame')).toThrow(/Try: boardsmith init my-game/);
    expect(() => assertGameName('my_game')).toThrow(/Try: boardsmith init my-game/);
  });

  it('omits the suggestion rather than proposing a different name than was typed', () => {
    for (const name of ['123', '7-wonders', '2048']) {
      expect(() => assertGameName(name)).toThrow(/kebab-case/);
      expect(() => assertGameName(name)).not.toThrow(/Try:/);
    }
  });

  it('refuses an empty name rather than creating a directory named nothing', () => {
    expect(() => assertGameName('')).toThrow(/empty/i);
    expect(() => assertGameName('   ')).toThrow(/empty/i);
  });

  it('refuses a name npm could not accept as a package name', () => {
    expect(() => assertGameName('a'.repeat(215))).toThrow(/at most 214/);
  });

  it('never quotes a filesystem path of its own in a refusal', () => {
    for (const name of ['/tmp/x/y', 'My Game', '@me/game', '..']) {
      let message = '';
      try {
        assertGameName(name);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).not.toContain(process.cwd());
      expect(message).not.toMatch(/\.ts:\d+/);
    }
  });
});

describe('assertBareName', () => {
  const REMEDY = 'Pass the slug of a chunk in this project.';

  it('refuses a location where an identity is expected, naming the argument', () => {
    expect(() =>
      assertBareName('<slug>', '../other-project/design/chunks/thing', REMEDY),
    ).toThrow(/<slug> "\.\.\/other-project\/design\/chunks\/thing" is a path, not a name/);
    expect(() => assertBareName('<slug>', '', REMEDY)).toThrow(/<slug> is empty/);
  });

  it("carries the calling command's own remedy, because only it knows where the thing goes", () => {
    expect(() => assertBareName('<slug>', '../thing', REMEDY)).toThrow(new RegExp(REMEDY));
    expect(() => assertBareName('<slug>', '', REMEDY)).toThrow(new RegExp(REMEDY));
  });

  it('accepts a slug that is only an identity', () => {
    expect(() => assertBareName('<slug>', 'board-and-pawn-move', REMEDY)).not.toThrow();
    expect(() => assertBareName('<slug>', 'icon_gear', REMEDY)).not.toThrow();
  });
});

describe('every positional CLI argument is decided to be a name or a path', () => {
  const cliDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const cliText = ['cli.ts', 'pipeline-cli.ts'].map((file) => readFileSync(join(cliDir, file), 'utf-8')).join('\n');

  const PATH_ARGUMENTS = ['ingest-archive <rulebook>', 'test [patterns...]', 'run-op <request>'];

  const NAME_ARGUMENTS: Record<string, string> = {
    'init <name>': 'commands/init.ts',
    'chunk-check <slug>': 'commands/chunk-provenance.ts',
    'claim-quote-check <slug>': 'commands/claim-quotes.ts',
    'chunk-signoff <slug>': 'commands/chunk-signoff.ts',
    'constraint-check [slug]': 'commands/constraint-check.ts',
    'chunk-reopen <slug>': 'commands/chunk-signoff.ts',
    'test-step-check <slug>': 'commands/test-step-check.ts',
    'parallel-check <slugs...>': 'commands/parallel-check.ts',
    'chunk-merge <slug>': 'commands/chunk-merge.ts',
    'review-gate <slug>': 'commands/review-gate.ts',
  };

  const CHOICE_ARGUMENTS: Record<string, string> = {
    'agent <role>': 'lib/agent-roles.ts',
  };

  const declared = [...cliText.matchAll(/\.command\('([a-z-]+ (?:<[a-z.]+>|\[[a-z.]+\]))'\)/g)].map((m) => m[1]);

  it('finds the command table it thinks it is reading', () => {
    expect(declared).toContain('init <name>');
  });

  it('has classified every one of them', () => {
    const unclassified = declared.filter(
      (arg) => !PATH_ARGUMENTS.includes(arg) && NAME_ARGUMENTS[arg] === undefined && CHOICE_ARGUMENTS[arg] === undefined,
    );
    expect(unclassified).toEqual([]);
  });

  it('validates every identity argument in the command that receives it', () => {
    const unvalidated = Object.entries(NAME_ARGUMENTS)
      .filter(([, module]) => !readFileSync(join(cliDir, module), 'utf-8').includes('user-name.js'))
      .map(([arg]) => arg);
    expect(unvalidated).toEqual([]);
  });
});
