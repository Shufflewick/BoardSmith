import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  describeAudienceMismatch,
  resolveTarget,
  PublishTargetError,
  savedPlatformIds,
  recordPlatformIds,
  staleIdsHint,
  abortInFlightPublish,
  publishCommand,
} from './publish.js';
import {
  getPlatformUrl,
  type TaxonomyAudience,
  abortPublish,
  checkVersionAvailable,
  completePublish,
  fetchTaxonomy,
  initiatePublish,
  uploadBundle,
} from '../lib/publish-api.js';
import { getApiKey, saveApiKey } from '../lib/config.js';
import { typeCheckProject, validateProject } from './validate.js';
import { buildProject } from './build.js';
import type * as PublishApi from '../lib/publish-api.js';
import type * as Validate from './validate.js';
import { spawnCli } from '../spawn-cli.test-helper.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { publishGate } from '../lib/publish-gate.js';
import { bundleDigest, createZip, readDistDir } from '../lib/zip.js';
import { VERIFY_CHECK_NAMES, buildVerifyResult, verifyResultPath, writeVerifyResult, type VerifyCheckResult } from '../lib/verify-result.js';
import { commitAll, git, initRepo, writeFiles } from '../lib/verify-result.test-helper.js';

// A spawn can pass vitest's 5s default under full-suite load. A hang guard, not a budget.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

vi.mock('../lib/publish-api.js', async (importOriginal) => {
  const actual = await importOriginal<typeof PublishApi>();
  return {
    ...actual,
    checkVersionAvailable: vi.fn(actual.checkVersionAvailable),
    fetchTaxonomy: vi.fn(actual.fetchTaxonomy),
    initiatePublish: vi.fn(actual.initiatePublish),
    uploadBundle: vi.fn(actual.uploadBundle),
    completePublish: vi.fn(actual.completePublish),
    abortPublish: vi.fn(actual.abortPublish),
  };
});
vi.mock('./validate.js', async (importOriginal) => {
  const actual = await importOriginal<typeof Validate>();
  return { ...actual, validateProject: vi.fn(actual.validateProject), typeCheckProject: vi.fn(actual.typeCheckProject) };
});
vi.mock('./build.js', () => ({ buildProject: vi.fn() }));
vi.mock('../lib/config.js', async (importOriginal) => ({ ...(await importOriginal<object>()), getApiKey: vi.fn(() => 'spk_test'), saveApiKey: vi.fn() }));

const AUDIENCES: TaxonomyAudience[] = [
  { value: 'strategy', label: 'Strategy', helperText: 'For dedicated gamers', litmus: 'l1' },
  { value: 'casual', label: 'Casual', helperText: 'For anyone', litmus: 'l2' },
  { value: 'party', label: 'Party', helperText: 'For groups', litmus: 'l3' },
];

describe('describeAudienceMismatch (publish preflight)', () => {
  it('returns null for a valid audience', () => {
    expect(describeAudienceMismatch('casual', AUDIENCES)).toBeNull();
  });

  it('names the invalid value and lists every valid audience with its helper text', () => {
    const lines = describeAudienceMismatch('familly', AUDIENCES);
    expect(lines).not.toBeNull();
    const joined = lines!.join('\n');
    expect(joined).toContain('"familly"');
    for (const a of AUDIENCES) {
      expect(joined).toContain(a.value);
      expect(joined).toContain(a.helperText);
    }
  });

  it('reports a missing audience (undefined) rather than crashing', () => {
    const lines = describeAudienceMismatch(undefined, AUDIENCES);
    expect(lines).not.toBeNull();
    expect(lines![0]).toContain('missing');
  });
});

describe('resolveTarget (#36: production is never the zero-effort default)', () => {
  it('requires an explicit target rather than shipping to production', () => {
    // No default target: one forgotten flag once put a work-in-progress build in front of players.
    expect(() => resolveTarget({})).toThrow(PublishTargetError);
    expect(() => resolveTarget({})).toThrow(/--prod/);
    expect(() => resolveTarget({})).toThrow(/--dev/);
  });

  it('does not offer the retired test platform (#264)', () => {
    // test.shufflewick.pub is gone, and a flag for it would sit one character from --prod.
    expect(() => resolveTarget({})).not.toThrow(/--test/);
    expect(() => resolveTarget({})).not.toThrow(/test\.shufflewick\.pub/);
  });

  it('resolves each target from its own flag', () => {
    expect(resolveTarget({ dev: true })).toBe('dev');
    expect(resolveTarget({ prod: true })).toBe('prod');
  });

  it('refuses two targets at once rather than picking one', () => {
    expect(() => resolveTarget({ dev: true, prod: true })).toThrow(PublishTargetError);
  });

  it('names every flag that was passed, so the fix is obvious', () => {
    expect(() => resolveTarget({ dev: true, prod: true })).toThrow(/--dev/);
    expect(() => resolveTarget({ dev: true, prod: true })).toThrow(/--prod/);
  });
});

describe('platform URLs', () => {
  it('keeps the two surviving platforms pointed where they were', () => {
    expect(getPlatformUrl('dev')).toBe('http://localhost:3006');
    expect(getPlatformUrl('prod')).toBe('https://shufflewick.pub');
  });
});

describe('publish --help (what the real CLI registers)', () => {
  it('offers --dev and --prod and nothing else to name a platform', async () => {
    const result = await spawnCli(['publish', '--help']);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('--dev');
    expect(result.stdout).toContain('--prod');
    expect(result.stdout).not.toContain('--test');
    expect(result.stdout).not.toContain('test.shufflewick.pub');
  });
});

describe('per-platform ids (#704: dev and prod are separate deployments with separate ids)', () => {
  const bothPlatforms = () => ({
    name: 'x',
    platforms: {
      dev: { gameId: 'dev-game', publisherId: 'dev-pub' },
      prod: { gameId: 'prod-game', publisherId: 'prod-pub' },
    },
  });

  it('reads only the target platform\'s ids', () => {
    expect(savedPlatformIds(bothPlatforms(), 'prod')).toEqual({ gameId: 'prod-game', publisherId: 'prod-pub' });
    expect(savedPlatformIds(bothPlatforms(), 'dev')).toEqual({ gameId: 'dev-game', publisherId: 'dev-pub' });
  });

  it('has no ids for a platform never published to, whatever the other platform holds', () => {
    const config = { name: 'x', platforms: { dev: { gameId: 'dev-game', publisherId: 'dev-pub' } } };
    expect(savedPlatformIds(config, 'prod')).toEqual({});
    expect(savedPlatformIds({ name: 'x' }, 'dev')).toEqual({});
  });

  it('refuses the old top-level ids, saying where they go and what to do when unsure', () => {
    for (const old of [{ gameId: 'g' }, { publisherId: 'p' }]) {
      let message = '';
      try {
        savedPlatformIds({ name: 'x', ...old }, 'prod');
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message).toContain(Object.keys(old)[0]);
      expect(message).toContain('platforms.dev');
      expect(message).toContain('platforms.prod');
      expect(message).toMatch(/delete it and publish again/);
    }
  });

  it('a prod publish writes platforms.prod and leaves platforms.dev exactly as it was', () => {
    const config = bothPlatforms();
    const devBefore = structuredClone(config.platforms.dev);
    expect(recordPlatformIds(config, 'prod', { gameId: 'new-prod-game', publisherId: 'new-prod-pub' })).toBe(true);
    expect(config.platforms.prod).toEqual({ gameId: 'new-prod-game', publisherId: 'new-prod-pub' });
    expect(config.platforms.dev).toEqual(devBefore);
  });

  it('a dev publish writes platforms.dev and leaves platforms.prod exactly as it was', () => {
    const config = bothPlatforms();
    const prodBefore = structuredClone(config.platforms.prod);
    expect(recordPlatformIds(config, 'dev', { gameId: 'new-dev-game', publisherId: 'new-dev-pub' })).toBe(true);
    expect(config.platforms.dev).toEqual({ gameId: 'new-dev-game', publisherId: 'new-dev-pub' });
    expect(config.platforms.prod).toEqual(prodBefore);
  });

  it('a first publish to a platform creates its block, and an unchanged republish writes nothing', () => {
    const config: Record<string, unknown> = { name: 'x' };
    expect(recordPlatformIds(config, 'prod', { gameId: 'g', publisherId: 'p' })).toBe(true);
    expect(config.platforms).toEqual({ prod: { gameId: 'g', publisherId: 'p' } });
    expect(recordPlatformIds(config, 'prod', { gameId: 'g', publisherId: 'p' })).toBe(false);
  });

  it('a stale-id hint names only the target platform\'s block', () => {
    const dev = staleIdsHint('dev');
    expect(dev).toContain('"platforms.dev"');
    expect(dev).toContain('--dev --publisher');
    expect(dev).not.toContain('platforms.prod');
    expect(staleIdsHint('prod')).toContain('"platforms.prod"');
    expect(staleIdsHint('prod')).not.toContain('platforms.dev');
  });

  it('the real CLI refuses old top-level ids before any key or network, and leaves boardsmith.json alone', async () => {
    const dir = tempTree('bs704-');
    const configText = JSON.stringify({ name: 'x', gameId: 'g', publisherId: 'p' }, null, 2) + '\n';
    writeFileSync(join(dir, 'boardsmith.json'), configText);
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0' }));

    const result = await spawnCli(['publish', '--prod'], dir);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('platforms.prod');
    expect(result.stderr).not.toMatch(/API key/);
    expect(readFileSync(join(dir, 'boardsmith.json'), 'utf-8')).toBe(configText);
  });
});

describe('abortInFlightPublish (#745: a refused abort is reported, not silent)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([401, 500])('prints the could-not-clean-up note on HTTP %i', async (status) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status })));
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});

    await abortInFlightPublish('https://platform.example', 'key', 'version-id');

    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining('Could not clean up'));
  });

  it('prints nothing when the abort succeeds', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 200 })));
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});

    await abortInFlightPublish('https://platform.example', 'key', 'version-id');

    expect(errorLog).not.toHaveBeenCalled();
  });
});

describe('publish requires a full, passing boardsmith verify for the commit on a clean tree (#984)', () => {
  const TABLE_MANIFEST = { backend: 'table', audience: 'casual', playerCount: { min: 2, max: 2 } };

  function writeDist(dir: string, rules = 'export {};\n', manifest: Record<string, unknown> = TABLE_MANIFEST): void {
    mkdirSync(join(dir, 'dist'), { recursive: true });
    writeFileSync(join(dir, 'dist', 'boardsmith.json'), JSON.stringify(manifest));
    writeFileSync(join(dir, 'dist', 'rules.js'), rules);
    writeFileSync(join(dir, 'dist', 'index.html'), '<!doctype html>\n');
  }

  async function game(project: { config?: object; pkg?: object; manifest?: Record<string, unknown> } = {}): Promise<{ dir: string; head: string }> {
    const dir = join(tempTree('bs984-'), 'game');
    await writeFiles(dir, {
      '.gitignore': '.boardsmith/\ndist/\n',
      'boardsmith.json': JSON.stringify(project.config ?? { name: 'x' }),
      'package.json': JSON.stringify(project.pkg ?? { name: 'x', version: '1.0.0' }),
      'index.html': '<!doctype html>\n',
      'src/rules.ts': 'export const x = 1;\n',
    });
    initRepo(dir);
    writeDist(dir, undefined, project.manifest);
    return { dir, head: commitAll(dir, 'first') };
  }

  const passed = (dir: string) => (name: VerifyCheckResult['name']): VerifyCheckResult => ({
    name,
    passed: true,
    summary: `${name} passed`,
    ...(name === 'build' ? { bundle: bundleDigest(readDistDir(join(dir, 'dist'))) } : {}),
  });

  async function verified(dir: string, commit: string, overrides: { cleanTree?: boolean; checks?: VerifyCheckResult[] } = {}): Promise<void> {
    await writeVerifyResult(dir, buildVerifyResult({
      commit,
      cleanTree: overrides.cleanTree ?? true,
      base: { ref: 'main', commit },
      checks: overrides.checks ?? VERIFY_CHECK_NAMES.map(passed(dir)),
    }));
  }

  const problemOf = async (dir: string) => {
    const gate = await publishGate(dir);
    return 'problem' in gate ? gate.problem : undefined;
  };

  it('refuses a commit with no result, saying to run boardsmith verify', async () => {
    const { dir, head } = await game();
    const problem = await problemOf(dir);
    expect(problem).toContain(`No \`boardsmith verify\` result for the current commit (${head.slice(0, 12)}). Run \`boardsmith verify\`.`);
    expect(problem).not.toMatch(/--base|Commit your work/);
  });

  it('refuses uncommitted and untracked changes, saying to commit first', async () => {
    const { dir, head } = await game();
    await verified(dir, head);
    writeFileSync(join(dir, 'src/rules.ts'), 'export const x = 3;\n');
    expect(await problemOf(dir)).toMatch(/uncommitted changes.*Commit your work/s);
    git(dir, 'checkout', '--', 'src/rules.ts');
    writeFileSync(join(dir, 'src/new.ts'), '');
    expect(await problemOf(dir)).toMatch(/uncommitted changes.*Commit your work/s);
  });

  it('refuses a chunk\'s fast checks from `verify --chunk` (#985)', async () => {
    const { dir, head } = await game();
    await writeVerifyResult(dir, buildVerifyResult({
      commit: head,
      cleanTree: true,
      base: { ref: 'base of chunk-deal', commit: head },
      chunk: 'deal',
      checks: [passed(dir)('test'), passed(dir)('typecheck')],
    }));
    expect(await problemOf(dir)).toMatch(/chunk "deal"'s fast checks.*not the full verify/s);
  });

  it('refuses a failed result, and a result made on a dirty tree', async () => {
    const { dir, head } = await game();
    await verified(dir, head, {
      checks: VERIFY_CHECK_NAMES.map((name): VerifyCheckResult => (name === 'verbs' ? { name, passed: false, summary: 'a verb no test dispatches' } : passed(dir)(name))),
    });
    expect(await problemOf(dir)).toMatch(/did not pass/);
    await verified(dir, head, { cleanTree: false });
    expect(await problemOf(dir)).toMatch(/uncommitted changes/);
  });

  it('accepts a passing full result on a clean tree, handing over the bundle verify built in dist/ (#1495)', async () => {
    const { dir, head } = await game();
    await verified(dir, head);
    expect(await publishGate(dir)).toEqual({ commit: head, files: readDistDir(join(dir, 'dist')) });
  });

  it('refuses when dist/ is gone, or is not the bundle verify built for the commit, saying to verify again (#1495)', async () => {
    const { dir, head } = await game();
    await verified(dir, head);
    writeDist(dir, 'export const rebuilt = true;\n');
    expect(await problemOf(dir)).toMatch(/dist\/ is not the bundle `boardsmith verify` built for .*Run `boardsmith verify` again/s);
    rmSync(join(dir, 'dist'), { recursive: true });
    expect(await problemOf(dir)).toMatch(/dist\/ is missing or incomplete.*Run `boardsmith verify` again/s);
  });

  it('the real CLI refuses before any API key lookup', async () => {
    const { dir } = await game();
    const result = await spawnCli(['publish', '--prod'], dir);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('No `boardsmith verify` result for the current commit');
    expect(result.stdout + result.stderr).not.toMatch(/API key/);
  });

  describe('publishCommand', () => {
    const STONES = { config: { name: 'stones', backend: 'table', publisher: 'pub' }, pkg: { name: 'stones' }, manifest: { ...TABLE_MANIFEST, displayName: 'Stones', rulesWire: 1 } };
    const WHO_CAN_OPEN = 'Only the publisher’s own people can open it.';

    afterEach(() => {
      vi.mocked(buildProject).mockReset();
      vi.mocked(validateProject).mockReset();
      for (const mock of [checkVersionAvailable, fetchTaxonomy, initiatePublish, uploadBundle, completePublish, abortPublish]) {
        vi.mocked(mock).mockRestore();
      }
      vi.restoreAllMocks();
    });

    // Publishes the verified game in dir, the platform numbering it `version`; returns what was printed.
    async function published(dir: string, options: Parameters<typeof publishCommand>[0], version: string | undefined, refusal?: { step: typeof initiatePublish | typeof uploadBundle | typeof completePublish; error: PublishApi.PublishError }): Promise<string> {
      vi.spyOn(process, 'cwd').mockReturnValue(dir);
      const errors: string[] = [];
      vi.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`process.exit(${code}): ${errors.join(' ')}`); });
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args.join(' ')); });
      if (refusal) vi.mocked<(...args: never[]) => Promise<unknown>>(refusal.step).mockRejectedValueOnce(refusal.error);
      vi.mocked(checkVersionAvailable).mockResolvedValueOnce();
      vi.mocked(fetchTaxonomy).mockResolvedValueOnce({ audiences: AUDIENCES });
      vi.mocked(initiatePublish).mockResolvedValueOnce({ versionId: 'v', gameId: 'g', publisherId: 'p', uploadUrl: 'u', uploadCode: 'c', ...(version === undefined ? {} : { version }) });
      vi.mocked(abortPublish).mockResolvedValueOnce();
      vi.mocked(uploadBundle).mockResolvedValueOnce();
      vi.mocked(completePublish).mockResolvedValueOnce({ gameUrl: 'https://example.test/x', whoCanOpen: WHO_CAN_OPEN });
      await publishCommand(options);
      return log.mock.calls.flat().join('\n');
    }

    it('uploads the bundle verify built, without validating, type-checking or building again (#1495)', async () => {
      const { dir, head } = await game();
      await verified(dir, head);
      // A platform from before #2071 says no version; the package's is the one published.
      expect(await published(dir, { prod: true, publisher: 'pub' }, undefined)).toMatch(/^ {2}x v1\.0\.0$/m);
      expect(vi.mocked(uploadBundle).mock.calls[0]?.[2]).toEqual(createZip(readDistDir(join(dir, 'dist'))));
      expect(validateProject).not.toHaveBeenCalled();
      expect(typeCheckProject).not.toHaveBeenCalled();
      expect(buildProject).not.toHaveBeenCalled();
      expect(vi.mocked(initiatePublish).mock.calls[0]?.[2]).not.toHaveProperty('preview');
    });

    it('says who can open the link, in the platform’s words (#2237)', async () => {
      const { dir, head } = await game();
      await verified(dir, head);
      expect(await published(dir, { prod: true, publisher: 'pub' }, undefined)).toMatch(new RegExp(`https://example\\.test/x\n.*${WHO_CAN_OPEN}`));
    });

    it('says so when the platform does not say who can open the link (#2237)', async () => {
      const { dir, head } = await game();
      await verified(dir, head);
      vi.mocked(completePublish).mockResolvedValueOnce({ gameUrl: 'https://example.test/x' });
      const printed = await published(dir, { prod: true, publisher: 'pub' }, undefined);
      expect(printed).toContain('did not say who can open it');
      expect(printed).not.toContain('undefined');
    });

    it('--preview builds and validates work nobody verified or committed, and tells the platform it is a preview (#2237)', async () => {
      const { dir } = await game(STONES);
      writeFileSync(join(dir, 'src/rules.ts'), 'export const x = 2;\n');
      vi.mocked(buildProject).mockImplementationOnce(async () => writeDist(dir, 'export const built = 2;\n', STONES.manifest));
      vi.mocked(validateProject).mockImplementationOnce(async () => expect(readFileSync(join(dir, 'dist/rules.js'), 'utf8')).toContain('built = 2'));

      const printed = await published(dir, { dev: true, preview: true }, '1');

      expect(validateProject).toHaveBeenCalledTimes(1);
      expect(vi.mocked(initiatePublish).mock.calls[0]?.[2]).toEqual({ gameSlug: 'stones', publisherSlug: 'pub', manifest: STONES.manifest, preview: true });
      expect(vi.mocked(uploadBundle).mock.calls[0]?.[2]).toEqual(createZip(readDistDir(join(dir, 'dist'))));
      expect(printed).toContain('https://example.test/x');
      expect(printed).toContain(WHO_CAN_OPEN);
    });

    it.each(['build', 'validate'])('--preview uploads nothing when %s fails (#2237)', async (step) => {
      const { dir } = await game(STONES);
      vi.mocked(step === 'build' ? buildProject : validateProject).mockRejectedValueOnce(new Error(`${step} failed`));
      await expect(published(dir, { dev: true, preview: true }, '1')).rejects.toThrow(`${step} failed`);
      expect(initiatePublish).not.toHaveBeenCalled();
    });

    it.each([
      ['initiate', initiatePublish, { kind: 'SERVER', statusCode: 401, message: 'Invalid or revoked API key' }, 'boardsmith login --dev'],
      ['complete', completePublish, { kind: 'SERVER', statusCode: 401, message: 'Invalid or revoked API key' }, 'boardsmith login --dev'],
      ['initiate', initiatePublish, { kind: 'NO_ACCESS', statusCode: 403, message: 'You no longer belong to this key’s publisher.' }, 'develop access'],
      ['initiate', initiatePublish, { kind: 'SCOPE_VIOLATION', statusCode: 403, message: 'Forbidden.' }, 'boardsmith login --dev'],
      ['initiate', initiatePublish, { kind: 'SERVER', statusCode: 403, message: 'This API key expired on 2026-12-01.' }, ''],
    ] as const)('shows the platform’s own refusal from %s, then what to do (#2237)', async (_name, step, error, next) => {
      const { dir, head } = await game(STONES);
      await verified(dir, head);
      const failure = await published(dir, { dev: true }, '1', { step, error }).then(() => '', (thrown: Error) => thrown.message);
      expect(failure).toContain(error.message);
      expect(failure).toContain(next);
    });

    it('publishes a @boardsmith/engine/stepped game under the version the platform assigns, by publisher and slug, and drops ids copied with the project (#2071)', async () => {
      const manifest = { ...TABLE_MANIFEST, displayName: 'Stones', rulesWire: 1, engineRevision: 1 };
      const { dir, head } = await game({
        config: { name: 'stones', backend: 'table', publisher: 'pub', platforms: { dev: { gameId: 'copied', publisherId: 'copied-pub' } } },
        pkg: { name: 'stones' },
        manifest,
      });
      await verified(dir, head);
      const printed = await published(dir, { dev: true }, '3');
      expect(checkVersionAvailable).not.toHaveBeenCalled();
      expect(vi.mocked(initiatePublish).mock.calls[0]?.slice(2)).toEqual([{ gameSlug: 'stones', publisherSlug: 'pub', manifest }]);
      expect(printed).toContain('Stones v3');
      expect(JSON.parse(readFileSync(join(dir, 'boardsmith.json'), 'utf8'))).toEqual({ name: 'stones', backend: 'table', publisher: 'pub' });
    });

    it('says to sign in when there is no key for the platform (#2237)', async () => {
      const { dir, head } = await game(STONES);
      await verified(dir, head);
      vi.mocked(getApiKey).mockReturnValueOnce(undefined);
      await expect(published(dir, { dev: true }, '1')).rejects.toThrow('boardsmith login --dev');
    });

    it('saves a key and asks for a missing one before a preview is built (#2237)', async () => {
      const { dir } = await game(STONES);
      vi.mocked(getApiKey).mockReturnValueOnce(undefined);
      await expect(published(dir, { dev: true, preview: true }, '1')).rejects.toThrow('boardsmith login --dev');
      expect(buildProject).not.toHaveBeenCalled();

      vi.mocked(buildProject).mockRejectedValueOnce(new Error('build failed'));
      await expect(published(dir, { dev: true, preview: true, apiKey: 'spk_by_hand' }, '1')).rejects.toThrow('build failed');
      expect(saveApiKey).toHaveBeenCalledWith('dev', 'spk_by_hand');
    });

    it('does not send an author to sign in over a refused upload, which its own one-use code opens (#2237)', async () => {
      const { dir, head } = await game(STONES);
      await verified(dir, head);
      const error = { kind: 'SERVER', statusCode: 401, message: 'Upload code expired' } as const;
      const failure = await published(dir, { dev: true }, '1', { step: uploadBundle, error }).then(() => '', (thrown: Error) => thrown.message);
      expect(failure).toContain('Upload code expired');
      expect(failure).not.toContain('login');
    });

    it('refuses a @boardsmith/engine/stepped game on a platform that does not number its versions, cleaning up the started publish (#2071)', async () => {
      const { dir, head } = await game({ config: { name: 'stones', backend: 'table', publisher: 'pub' }, pkg: { name: 'stones' }, manifest: { ...TABLE_MANIFEST, rulesWire: 1 } });
      await verified(dir, head);
      await expect(published(dir, { dev: true }, undefined)).rejects.toThrow('did not number this version');
      expect(uploadBundle).not.toHaveBeenCalled();
      expect(abortPublish).toHaveBeenCalledWith(getPlatformUrl('dev'), 'spk_test', 'v');
    });
  });
});
