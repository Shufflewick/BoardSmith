import { describe, it, expect, vi } from 'vitest';
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { freePort } from '../lib/free-port.js';
import { endsWithTest, spawnDev } from './dev-project.test-helper.js';
import {
  devCommand,
  parseBotSeats,
  validateBotSeats,
  resolveHost,
  formatUnknownKeyWarnings,
  shouldOpenBrowser,
  resolvePlayerCount,
} from './dev.js';
import { hostHoldings } from '../dev-host/shutdown.js';

const cleanups = vi.hoisted(() => ({ runs: 0 }));
vi.mock('../dev-host/shutdown.js', async (importOriginal) => {
  const shutdown = await importOriginal<typeof import('../dev-host/shutdown.js')>();
  return {
    ...shutdown,
    hostHoldings: (...args: Parameters<typeof hostHoldings>) => {
      const holdings = shutdown.hostHoldings(...args);
      const run = holdings.run;
      return { ...holdings, run: () => { cleanups.runs += 1; return run(); } };
    },
  };
});

const NOT_POSITIVE_WHOLE = ['0', '-1', '1.5', '1e3', '12abc', ''];

function expectRefusal(refuse: () => unknown, message: string): void {
  let refusal: unknown;
  try { refuse(); } catch (error) { refusal = error; }
  expect(refusal).toBeInstanceOf(Error);
  expect((refusal as Error).constructor).toBe(Error);
  expect((refusal as Error).message).toBe(message);
}

async function expectDevRefusal(options: Parameters<typeof devCommand>[0], message: string): Promise<void> {
  const listening = { SIGINT: process.listeners('SIGINT'), SIGTERM: process.listeners('SIGTERM') };
  try {
    const refusal = await devCommand(options).then(() => undefined, (error: unknown) => error);
    expect(refusal).toBeInstanceOf(Error);
    expect((refusal as Error).constructor).toBe(Error);
    expect((refusal as Error).message).toBe(message);
  } finally {
    // devCommand installs its Ctrl+C handlers and never removes them; a test run must not keep them.
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      for (const handler of process.listeners(signal)) if (!listening[signal].includes(handler)) process.off(signal, handler);
    }
  }
}

describe('dev refuses a count flag that is not a positive whole number (#1047)', () => {
  it.each(NOT_POSITIVE_WHOLE)('--players "%s" is refused by name', (raw) => {
    expect(() => resolvePlayerCount(raw, 1, 2000)).toThrow(`--players takes a positive whole number, got "${raw}".`);
  });

  it.each(NOT_POSITIVE_WHOLE)('--bot "%s" is refused by name', (raw) => {
    expect(() => parseBotSeats([`1,${raw}`])).toThrow(`--bot takes a positive whole number, got "${raw}".`);
  });

  it.each(NOT_POSITIVE_WHOLE)('--port "%s" is refused by name before any server work', async (raw) => {
    await expectDevRefusal({ port: raw }, `--port takes a positive whole number, got "${raw}".`);
  });

  it.each(['65536', '70000', '99999999999999999999'])('--port "%s" above 65535 is refused before any server work (#1119)', async (raw) => {
    await expectDevRefusal({ port: raw }, `--port takes a port number from 1 to 65535, got "${raw}".`);
  });

  it('takes a positive whole number', () => {
    expect(resolvePlayerCount('3', 1, 4)).toBe(3);
  });
});

describe('every dev flag refusal is a plain one-line Error naming the flag, what it takes and what it got (#1126)', () => {
  it('--port a browser blocks is refused, through the shared cleanup, without exiting the process', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`process.exit(${code}) was called`);
    });
    const before = cleanups.runs;
    try {
      await expectDevRefusal(
        { port: '6000' },
        '--port takes a port browsers allow, got "6000", which browsers block for security. ' +
          'Try 5173, 3000, 8080, or another port above 1024 that browsers do not block.',
      );
      expect(exit).not.toHaveBeenCalled();
      expect(cleanups.runs).toBe(before + 1);
    } finally {
      exit.mockRestore();
    }
  });

  it('--bot naming a seat the game does not have', () => {
    expectRefusal(() => validateBotSeats([3, 5], 2), '--bot takes seats from 1 to 2 for this game, got "3,5".');
  });

  it('--lan together with --host', () => {
    expectRefusal(
      () => resolveHost({ lan: true, host: '127.0.0.1' }),
      '--lan takes no --host, since it is shorthand for --host 0.0.0.0, got --host 127.0.0.1. Pass one or the other.',
    );
  });

});

describe('a startup failure after the flags is the same plain Error, through the shared cleanup (#1139)', () => {
  it('"paths.ui" naming a directory that does not exist', async () => {
    const project = tempTree('bs-dev-ui-');
    writeFileSync(join(project, 'boardsmith.json'), JSON.stringify({ name: 'ui-path-test', backend: 'realtime', paths: { ui: 'web' } }));
    writeFileSync(join(project, 'index.html'), '<!doctype html>');
    const page = join(project, 'web', 'index.html');
    const port = await new Promise<number>((resolve) => {
      const probe = createServer().listen(0, '127.0.0.1', () => {
        const { port: free } = probe.address() as { port: number };
        probe.close(() => resolve(free));
      });
    });
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(project);
    const exit = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`process.exit(${code}) was called`);
    });
    const before = cleanups.runs;
    try {
      await expectDevRefusal(
        { port: String(port) },
        `A real-time game's page is ${page}, which does not exist. Create it, or point "paths.ui" in boardsmith.json at the directory that holds its index.html.`,
      );
      expect(exit).not.toHaveBeenCalled();
      expect(cleanups.runs).toBe(before + 1);
    } finally {
      exit.mockRestore();
      cwd.mockRestore();
    }
  });
});

describe('dev bundles the rules against the project\'s own boardsmith, whatever its layout (#1731)', () => {
  it('a project with a src/stepped directory is not bundled against this checkout', async () => {
    const project = tempTree('bs-dev-stepped-dir-');
    writeFileSync(join(project, 'boardsmith.json'), JSON.stringify({ name: 'stepped-dir-test', backend: 'table' }));
    mkdirSync(join(project, 'src', 'stepped'), { recursive: true });
    mkdirSync(join(project, 'src', 'rules'), { recursive: true });
    writeFileSync(join(project, 'src', 'rules', 'index.ts'), "export { game } from 'boardsmith/stepped';");
    const installed = tempTree('bs-dev-other-boardsmith-');
    writeFileSync(join(installed, 'package.json'), JSON.stringify({ name: 'boardsmith', type: 'module', exports: { './stepped': './stepped.js' } }));
    writeFileSync(join(installed, 'stepped.js'), "export const game = { name: 'Other', schema: { kind: 'schema' }, setup() {}, moves: {}, players: { min: 2, max: 2 } };");
    mkdirSync(join(project, 'node_modules'));
    symlinkSync(installed, join(project, 'node_modules', 'boardsmith'), 'junction');
    const cli = realpathSync.native(fileURLToPath(new URL('../../..', import.meta.url)));
    // Its own process: the guard reads esbuild's starting directory, which a chdir here would not move.
    const run = spawnDev(project, await freePort());
    endsWithTest(run.child);
    const { code, output } = await run.ended;
    expect(code).toBe(1);
    expect(output).toContain(
      `This game's rules import boardsmith from ${realpathSync.native(installed)}, ` +
        `but this boardsmith command runs from ${cli}.`,
    );
  }, 60_000);
});

describe('parseBotSeats (CLIX-06: fail-fast --bot parsing, no silent filtering)', () => {
  it('parses comma-separated and repeated --bot flags into a flat seat list', () => {
    expect(parseBotSeats(['1,2'])).toEqual([1, 2]);
    expect(parseBotSeats(['1', '2'])).toEqual([1, 2]);
  });

  it('returns an empty list when --bot was not passed', () => {
    expect(parseBotSeats(undefined)).toEqual([]);
  });
});

describe('validateBotSeats (CLIX-06/F34: validated against the effective post-resolution count)', () => {
  it('accepts bot seats within the effective player count', () => {
    expect(() => validateBotSeats([1, 2], 2)).not.toThrow();
  });

  it('rejects bot seats beyond the effective (not a stale raw) player count', () => {
    expectRefusal(() => validateBotSeats([5], 2), '--bot takes seats from 1 to 2 for this game, got "5".');
  });
});

describe('resolveHost (CLIX-04: default 127.0.0.1, --lan/--host 0.0.0.0 opts into LAN exposure)', () => {
  it('defaults to 127.0.0.1 (local-only) when neither --host nor --lan is passed', () => {
    const { host, isNonLocal } = resolveHost({});
    expect(host).toBe('127.0.0.1');
    expect(isNonLocal).toBe(false);
  });

  it('resolves --lan to 0.0.0.0 and flags it as non-local', () => {
    const { host, isNonLocal } = resolveHost({ lan: true });
    expect(host).toBe('0.0.0.0');
    expect(isNonLocal).toBe(true);
  });

  it('resolves an explicit --host 0.0.0.0 as non-local', () => {
    const { host, isNonLocal } = resolveHost({ host: '0.0.0.0' });
    expect(host).toBe('0.0.0.0');
    expect(isNonLocal).toBe(true);
  });

  it('does not flag an explicit --host 127.0.0.1 as non-local', () => {
    const { host, isNonLocal } = resolveHost({ host: '127.0.0.1' });
    expect(host).toBe('127.0.0.1');
    expect(isNonLocal).toBe(false);
  });

  it('errors when --lan and --host are combined instead of silently dropping --lan (WR-04)', () => {
    expect(() => resolveHost({ lan: true, host: '127.0.0.1' })).toThrow(/^--lan takes no --host/);
  });

  it('errors even when --lan and --host agree — pass one or the other', () => {
    expect(() => resolveHost({ lan: true, host: '0.0.0.0' })).toThrow(/^--lan takes no --host/);
  });
});

describe('formatUnknownKeyWarnings (CLIX-02: dev startup warns loudly, does not exit)', () => {
  it('returns a warning naming the unknown key and its suggestion', () => {
    const warnings = formatUnknownKeyWarnings({ name: 'x', displayName: 'X', description: 'd', playtim: {} });
    expect(warnings.length).toBe(1);
    expect(warnings[0]).toMatch(/playtim\b/);
    expect(warnings[0]).toMatch(/playtime/);
  });

  it('returns no warnings for a clean config with only allowed keys', () => {
    const warnings = formatUnknownKeyWarnings({ name: 'x', displayName: 'X', description: 'd' });
    expect(warnings).toEqual([]);
  });

  it('warns about a retired key in the words validate refuses it with (#1829)', () => {
    const [warning] = formatUnknownKeyWarnings({ name: 'x', asyncPlay: true });
    expect(warning).toMatch(/^Warning: Unknown key 'asyncPlay'/);
    expect(warning).toContain('Remove this key from boardsmith.json');
  });
});

describe("resolvePlayerCount (D14/DEVHOST-02: default --players to the game's fewest players, not a literal 2)", () => {
  it('defaults to minPlayers=1 for a solo game when --players is unset (bare `dev` on minPlayers=1,maxPlayers=1 must NOT error)', () => {
    expect(resolvePlayerCount(undefined, 1, 1)).toBe(1);
  });

  it('defaults to minPlayers=2 when --players is unset on a min=2 game', () => {
    expect(resolvePlayerCount(undefined, 2, 4)).toBe(2);
  });

  it('still ERRORS naming the bound when an EXPLICIT --players is out of range (range-check not weakened)', () => {
    expect(() => resolvePlayerCount('5', 1, 1)).toThrow('--players takes a whole number from 1 to 1 for this game, got "5".');
  });
});

describe('shouldOpenBrowser (138: --no-open opts out of auto-launching a real browser tab)', () => {
  it('defaults to true when --no-open was not passed', () => {
    expect(shouldOpenBrowser({})).toBe(true);
  });

  it('is false when --no-open sets options.open to false', () => {
    // Commander's negatable-option convention: --no-open sets options.open = false.
    expect(shouldOpenBrowser({ open: false })).toBe(false);
  });

  it('stays true when options.open is explicitly true', () => {
    expect(shouldOpenBrowser({ open: true })).toBe(true);
  });
});

