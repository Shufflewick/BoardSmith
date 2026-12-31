import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  ALLOWED_TOP_LEVEL_KEYS,
  CONVEX_SINK_KEYS,
  suggestKey,
  findUnknownKeys,
  ASSET_PATH_KEYS,
} from '../lib/config-schema.js';
import {
  checkMetadataIssues,
  checkTaxonomyShape,
  validateBundleSize,
  checkServerBundleSize,
  validateAssetPaths,
  validateCoverArt,
  parseProgramFiles,
  findUntypedTestFiles,
  hasBlockingFailure,
  validateRequiredFiles,
  nextSteps,
  passedLine,
  typeScriptFailureDetails,
  validateProject,
  listVitestFiles,
} from './validate.js';
import { ENGINE_REVISION } from '../../contract/index.js';
import {
  MAX_TABLE_RULES_ENCODED_BYTES,
  MAX_UPLOAD_ZIP_BYTES,
  MAX_ZIP_ENTRIES,
  describeZipSizeViolation,
  encodedRulesBytes,
} from '../lib/bundle-limits.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { pngBytes } from '../lib/cover-art.test-helper.js';
import { linkGameModules } from '../../testing/installed-modules.test-helper.js';
import { GAME_VITE_CONFIG } from '../lib/test-run-scope.js';
import boardsmithSchema from '../lib/boardsmith.schema.json' with { type: 'json' };

const schema = boardsmithSchema as { properties: Record<string, Record<string, unknown>> };

function diskConfig(dir: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(dir, 'boardsmith.json'), 'utf-8')) as Record<string, unknown>;
}


describe('config-schema', () => {
  it('ALLOWED_TOP_LEVEL_KEYS matches boardsmith.schema.json properties (single source, no drift)', () => {
    expect([...ALLOWED_TOP_LEVEL_KEYS].sort()).toEqual(Object.keys(schema.properties).sort());
  });

  it('the editor schema requires exactly the fields validate requires, per backend', () => {
    const requiredBy = (stepped: boolean) =>
      checkMetadataIssues({}, stepped).flatMap((issue) => issue.match(/^Missing required field: (\w+)$/)?.slice(1) ?? []).sort();
    const realtimeRule = (boardsmithSchema as { allOf?: { if: unknown; then: { required: string[] } }[] }).allOf?.find(
      (rule) => JSON.stringify(rule.if) === JSON.stringify({ properties: { backend: { const: 'realtime' } } }),
    );

    expect([...boardsmithSchema.required].sort()).toEqual(requiredBy(true));
    expect([...boardsmithSchema.required, ...(realtimeRule?.then.required ?? [])].sort()).toEqual(requiredBy(false));
  });

  it('ASSET_PATH_KEYS is exactly the set of properties marked x-asset-path', () => {
    const marked = Object.entries(schema.properties)
      .filter(([, property]) => property['x-asset-path'] === true)
      .map(([key]) => key);

    expect([...ASSET_PATH_KEYS].sort()).toEqual(marked.sort());
    expect(ASSET_PATH_KEYS).toContain('thumbnail');
  });

  it('every top-level schema property declares an x-convex-sink disposition', () => {
    const undeclared = Object.entries(schema.properties)
      .filter(([, property]) => typeof property['x-convex-sink'] !== 'boolean')
      .map(([key]) => key);

    expect(undeclared).toEqual([]);
  });

  it('CONVEX_SINK_KEYS is exactly the set of properties marked x-convex-sink', () => {
    const marked = Object.entries(schema.properties)
      .filter(([, property]) => property['x-convex-sink'] === true)
      .map(([key]) => key);

    expect([...CONVEX_SINK_KEYS].sort()).toEqual(marked.sort());
  });

  it('suggestKey maps a near-miss typo to the correct allowed key', () => {
    expect(suggestKey('playtim')).toBe('playtime');
    expect(suggestKey('displayNme')).toBe('displayName');
    expect(suggestKey('thumbnial')).toBe('thumbnail');
  });

  it('suggestKey returns undefined for a string far from any allowed key', () => {
    expect(suggestKey('completelyUnrelatedXyz')).toBeUndefined();
  });

  it('findUnknownKeys reports only the unknown key, with a suggestion when close enough', () => {
    const result = findUnknownKeys({ name: 'x', playtim: {} });
    expect(result).toEqual([{ key: 'playtim', suggestion: 'playtime' }]);
  });

  it('findUnknownKeys ignores every valid key and returns nothing for a fully valid config', () => {
    const result = findUnknownKeys({
      name: 'x',
      displayName: 'X',
      description: 'desc',
      audience: 'casual',
      tags: ['abstract'],
      playtime: { min: 15, max: 30 },
      cooperative: false,
      paths: { rules: 'src/rules' },
      platforms: { prod: { gameId: 'abc123' } },
    });
    expect(result).toEqual([]);
  });

  it('findUnknownKeys rejects a "version" key, because a game states its version in package.json', () => {
    expect(findUnknownKeys({ name: 'x', version: '1.0.0' })).toEqual([{ key: 'version' }]);
  });

  it('findUnknownKeys reports an unknown key with no suggestion when nothing is close', () => {
    const result = findUnknownKeys({ name: 'x', completelyUnrelatedXyz: true });
    expect(result).toEqual([{ key: 'completelyUnrelatedXyz' }]);
  });

  it('accepts the editor $schema key — the shipped boardsmith.schema.json is consumed via exactly this key (CR-02 regression)', () => {
    // Every game in ~/BoardSmithGames carries $schema, so rejecting it would fail them all.
    const result = findUnknownKeys({
      $schema: 'https://boardsmith.io/schemas/boardsmith.schema.json',
      name: 'x',
      displayName: 'X',
      description: 'desc',
    });
    expect(result).toEqual([]);
  });
});

function validConfig(): Record<string, unknown> {
  return {
    name: 'x',
    backend: 'table',
    displayName: 'X',
    description: 'desc',
    audience: 'casual',
    tags: ['abstract'],
    playtime: { min: 15, max: 30 },
    cooperative: false,
  };
}

describe('validate.ts checkMetadataIssues', () => {
  it('fails on an unknown top-level key and names a suggestion', () => {
    const issues = checkMetadataIssues({
      name: 'x',
      displayName: 'X',
      description: 'desc',
      playtim: {},
    });
    expect(issues.some((i) => i.includes('playtim') && i.includes('playtime'))).toBe(true);
  });

  it('fails on a leftover playerCount key and says which rules key holds the count for each backend', () => {
    const issues = checkMetadataIssues({ ...validConfig(), playerCount: { min: 2, max: 4 } });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(/table game declares `players`.*world or real-time game declares `seats`.*src\/rules\/index\.ts/);
  });

  it('does not require playerCount as a top-level key', () => {
    const issues = checkMetadataIssues({
      name: 'x',
      displayName: 'X',
      description: 'desc',
    });
    expect(issues.some((i) => i.includes('Missing required field: playerCount'))).toBe(false);
  });

  it('PROC-02: pre-fix validate silently PASSES a config carrying an unknown key / playerCount — the new check must flip it to FAIL', () => {
    const issues = checkMetadataIssues({
      name: 'x',
      displayName: 'X',
      description: 'desc',
      gameOption: {},
      playerCount: { min: 2, max: 4 },
    });
    expect(issues.length).toBeGreaterThan(0);
  });

  it('passes a fully valid config with no unknown keys and no playerCount', () => {
    expect(checkMetadataIssues(validConfig())).toEqual([]);
  });

  it('passes an "agents" block that maps roles to agent types', () => {
    expect(checkMetadataIssues({ ...validConfig(), agents: { judgement: 'senior', review: 'reviewer' } })).toEqual([]);
  });

  it('refuses an "agents" block naming an unknown role, suggesting the right one', () => {
    const issues = checkMetadataIssues({ ...validConfig(), agents: { judgment: 'senior' } });
    expect(issues).toEqual([
      'Unknown role "judgment" in "agents"; did you mean "judgement"? The roles are mechanical, bounded, judgement, review and second-opinion.',
    ]);
  });

  it('passes a "mutation" budget, and refuses one too small for its trials (#955)', () => {
    expect(checkMetadataIssues({ ...validConfig(), mutation: { trials: 2, workers: 8 } })).toEqual([]);
    expect(checkMetadataIssues({ ...validConfig(), mutation: { trials: 2, workers: 1 } })).toEqual([
      '"mutation.workers" (1) must be at least "mutation.trials" (2), so every trial running at once has a test worker. Raise workers or lower trials.',
    ]);
  });

  it("rejects a leftover 'ui' key and names src/ui/index.ts as the replacement", () => {
    const issues = checkMetadataIssues({ ...validConfig(), ui: 'auto' });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain("Unknown key 'ui'");
    expect(issues[0]).toContain('src/ui/index.ts');
  });

  it("rejects a leftover 'paths.ui' and names src/ui/index.ts as the replacement (#2227)", () => {
    expect(checkMetadataIssues({ ...validConfig(), paths: { rules: 'src/rules' } })).toEqual([]);
    expect(checkMetadataIssues({ ...validConfig(), paths: { ui: 'web' } })).toEqual([
      "Unknown key 'ui' in \"paths\": a game's page comes from what src/ui/index.ts gives defineUi. Remove it from boardsmith.json.",
    ]);
    expect(checkMetadataIssues({ ...validConfig(), paths: { rule: 'src/rules' } })).toEqual(["Unknown key 'rule' in \"paths\" — did you mean 'rules'?"]);
  });

  it("rejects a leftover 'scoreboard' key and says to remove it", () => {
    const issues = checkMetadataIssues({ ...validConfig(), scoreboard: { stats: ['score'] } });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain("Unknown key 'scoreboard'");
    expect(issues[0]).toContain('Remove this key from boardsmith.json');
  });

  it('passes a config carrying the editor $schema key (CR-02 regression)', () => {
    const issues = checkMetadataIssues({
      $schema: 'https://boardsmith.io/schemas/boardsmith.schema.json',
      ...validConfig(),
    });
    expect(issues).toEqual([]);
  });

  it('requires the taxonomy fields: audience, tags, playtime, cooperative', () => {
    const issues = checkMetadataIssues({ name: 'x', displayName: 'X', description: 'desc' });
    for (const field of ['audience', 'tags', 'playtime', 'cooperative']) {
      expect(issues).toContain(`Missing required field: ${field}`);
    }
  });

  it('accepts cooperative: false as present (falsy but valid)', () => {
    const issues = checkMetadataIssues(validConfig());
    expect(issues).toEqual([]);
  });

  it('fails a leftover categories key with a pointed migration message naming audience and tags', () => {
    const issues = checkMetadataIssues({ ...validConfig(), categories: ['card-game'] });
    expect(issues.some((i) => i.includes("'categories'") && i.includes('audience') && i.includes('tags'))).toBe(true);
  });

  it('fails a leftover estimatedDuration key with a pointed migration message naming playtime', () => {
    const issues = checkMetadataIssues({ ...validConfig(), estimatedDuration: '15-30 minutes' });
    expect(issues.some((i) => i.includes("'estimatedDuration'") && i.includes('playtime'))).toBe(true);
  });
});

describe('validate.ts checkTaxonomyShape', () => {
  it('returns nothing for a fully valid config', () => {
    expect(checkTaxonomyShape(validConfig())).toEqual([]);
  });

  it('rejects a non-string audience', () => {
    const issues = checkTaxonomyShape({ ...validConfig(), audience: ['casual'] });
    expect(issues.some((i) => i.includes('"audience"'))).toBe(true);
  });

  it('rejects an empty-string audience', () => {
    const issues = checkTaxonomyShape({ ...validConfig(), audience: '' });
    expect(issues.some((i) => i.includes('"audience"'))).toBe(true);
  });

  it('does NOT validate the audience VALUE against the platform list (validate stays offline)', () => {
    expect(checkTaxonomyShape({ ...validConfig(), audience: 'obviously-not-a-real-audience' })).toEqual([]);
  });

  it('rejects tags that are not an array of non-empty strings', () => {
    expect(checkTaxonomyShape({ ...validConfig(), tags: 'abstract' }).length).toBe(1);
    expect(checkTaxonomyShape({ ...validConfig(), tags: ['abstract', 7] }).length).toBe(1);
    expect(checkTaxonomyShape({ ...validConfig(), tags: [''] }).length).toBe(1);
  });

  it('accepts an empty tags array', () => {
    expect(checkTaxonomyShape({ ...validConfig(), tags: [] })).toEqual([]);
  });

  it('rejects playtime that is not an object with integer min/max', () => {
    expect(checkTaxonomyShape({ ...validConfig(), playtime: '15-30 minutes' }).length).toBe(1);
    expect(checkTaxonomyShape({ ...validConfig(), playtime: { min: 15 } }).length).toBe(1);
    expect(checkTaxonomyShape({ ...validConfig(), playtime: { min: 15.5, max: 30 } }).length).toBe(1);
  });

  it('rejects playtime with min > max, naming both values', () => {
    const issues = checkTaxonomyShape({ ...validConfig(), playtime: { min: 45, max: 30 } });
    expect(issues.length).toBe(1);
    expect(issues[0]).toContain('45');
    expect(issues[0]).toContain('30');
  });

  it('rejects playtime with min < 1', () => {
    expect(checkTaxonomyShape({ ...validConfig(), playtime: { min: 0, max: 30 } }).length).toBe(1);
  });

  it('accepts min === max (a fixed-length game)', () => {
    expect(checkTaxonomyShape({ ...validConfig(), playtime: { min: 20, max: 20 } })).toEqual([]);
  });

  it('rejects a non-boolean cooperative', () => {
    const issues = checkTaxonomyShape({ ...validConfig(), cooperative: 'yes' });
    expect(issues.some((i) => i.includes('"cooperative"'))).toBe(true);
  });
});

describe('bundle-limits', () => {
  it('MAX_UPLOAD_ZIP_BYTES is 200MB, matching the authoritative games-worker upload gate', () => {
    expect(MAX_UPLOAD_ZIP_BYTES).toBe(200 * 1024 * 1024);
  });

  it('describeZipSizeViolation returns null at or under the limit (WR-05)', () => {
    expect(describeZipSizeViolation(0)).toBeNull();
    expect(describeZipSizeViolation(MAX_UPLOAD_ZIP_BYTES)).toBeNull();
  });

  it('describeZipSizeViolation returns an actionable message naming both sizes when over the limit (WR-05)', () => {
    const message = describeZipSizeViolation(MAX_UPLOAD_ZIP_BYTES + 1024 * 1024);
    expect(message).not.toBeNull();
    expect(message).toContain('201.0 MB');
    expect(message).toContain('200.0 MB');
    expect(message?.toLowerCase()).toContain('reduce');
  });

  it('encodedRulesBytes counts the JSON-encoded form the executor measures, not the bytes on disk (#221)', () => {
    expect(encodedRulesBytes('ab')).toBe(4);
    expect(encodedRulesBytes('"')).toBe(4);
    expect(encodedRulesBytes('\n')).toBe(4);
    expect(encodedRulesBytes('\u0001')).toBe(8);
  });
});

describe('validateBundleSize measures the real publish zip, not the raw dist (WR-05)', () => {
  // Without a backend, seat count and entry point, every measurement falls to 'not measurable' and proves nothing.
  function makeDist(
    cwd: string,
    bigFileBytes: number,
  ): void {
    const distDir = join(cwd, 'dist');
    mkdirSync(distDir, { recursive: true });
    writeFileSync(join(distDir, 'boardsmith.json'), JSON.stringify({ name: 'fixture', backend: 'table', playerCount: { min: 2, max: 4 } }));
    writeFileSync(join(distDir, 'rules.js'), 'module.exports = {};\n');
    writeFileSync(join(distDir, 'index.html'), '<!DOCTYPE html><html></html>');
    // Zeros deflate to almost nothing, and files stay under the per-file ceiling so only the TOTAL gate can answer.
    const chunk = 32 * 1024 * 1024;
    let written = 0;
    for (let i = 0; written < bigFileBytes; i += 1) {
      const size = Math.min(chunk, bigFileBytes - written);
      writeFileSync(join(distDir, `big${i}.json`), Buffer.alloc(size, 0x30));
      written += size;
    }
  }

  async function measure(build: (cwd: string) => void): Promise<{ passed: boolean; details: string }> {
    const cwd = tempTree('bs-bundle-size-');
    build(cwd);
    const result = await validateBundleSize(cwd, 'stepped');
    return { passed: result.passed, details: (result.details ?? []).join('\n') };
  }

  it('PASSES a dist whose raw size exceeds the zip limit but whose zip is far under it (the server gates the zip)', async () => {
    const { passed } = await measure((cwd) => makeDist(cwd, 55 * 1024 * 1024));
    expect(passed).toBe(true);
  }, 30_000);

  it('reports the compressed size in its detail output so the number matches what publish uploads', async () => {
    const { passed, details } = await measure((cwd) => makeDist(cwd, 1024));
    expect(passed).toBe(true);
    expect(details).toMatch(/compressed/i);
  });

  it('FAILS a bundle over the games worker file-count ceiling even though it zips small (#220)', async () => {
    const { passed, details } = await measure((cwd) => {
      makeDist(cwd, 16);
      const many = join(cwd, 'dist', 'many');
      mkdirSync(many, { recursive: true });
      for (let i = 0; i <= MAX_ZIP_ENTRIES; i += 1) writeFileSync(join(many, `f${i}.txt`), 'x');
    });
    expect(passed).toBe(false);
    expect(details).toMatch(/file ceiling/i);
  }, 60_000);

  it('WARNS, never passes, when there is no build to measure (#845)', async () => {
    const result = await validateBundleSize(tempTree('bs-bundle-size-'), 'stepped');
    expect(result).toMatchObject({ passed: false, severity: 'warning' });
    expect(result.message).toMatch(/not measured/i);
  });

  it('WARNS, never passes, when the built dist cannot be packaged to measure (#845)', async () => {
    const cwd = tempTree('bs-bundle-size-');
    makeDist(cwd, 16);
    rmSync(join(cwd, 'dist', 'boardsmith.json'));
    const result = await validateBundleSize(cwd, 'stepped');
    expect(result).toMatchObject({ passed: false, severity: 'warning' });
    expect(result.message).toMatch(/not measured/i);
    expect((result.details ?? []).join('\n')).toMatch(/not measurable/);
  });
});

describe('checkServerBundleSize measures rules.js as the executor does (#221, #1948)', () => {
  // Under the limit as it sits on disk, over it once JSON-encoded.
  const STRING_HEAVY_RULES = `/*${'"'.repeat(MAX_TABLE_RULES_ENCODED_BYTES / 2 + 1000)}*/`;
  const details = (result: { details?: string[] }): string => (result.details ?? []).join('\n');

  it('FAILS a rules.js under the limit raw and over it JSON-encoded, and names the encoding overhead', () => {
    expect(Buffer.byteLength(STRING_HEAVY_RULES, 'utf-8')).toBeLessThan(MAX_TABLE_RULES_ENCODED_BYTES);
    expect(encodedRulesBytes(STRING_HEAVY_RULES)).toBeGreaterThan(MAX_TABLE_RULES_ENCODED_BYTES);

    const result = checkServerBundleSize(STRING_HEAVY_RULES);
    expect(result.passed).toBe(false);
    expect(details(result)).toMatch(/JSON string/i);
    expect(details(result)).toMatch(/on disk/i);
    expect(details(result)).toMatch(/engine/i);
  });

  it('warns while a rules.js is still under the limit but past the warning band', () => {
    const result = checkServerBundleSize(`/*${'x'.repeat(Math.round(MAX_TABLE_RULES_ENCODED_BYTES * 0.9))}*/`);
    expect(result.passed).toBe(true);
    expect(details(result)).toMatch(/Warning: rules\.js is at 9\d% of/);
  });
});

describe('platform-consumed blocks', () => {
  it('requires a backend, because a default is a backend nobody chose', () => {
    const { backend: _backend, ...noBackend } = validConfig();
    expect(checkMetadataIssues(noBackend)).toContain('Missing required field: backend');
  });

  it('accepts either backend and rejects a name this engine does not run', () => {
    expect(checkMetadataIssues({ ...validConfig(), backend: 'world' })).toEqual([]);
    const [message] = checkMetadataIssues({ ...validConfig(), backend: 'tables' });
    expect(message).toContain('"backend" must be "table", "world", "realtime"');
  });

  it('rejects the world block, which the rules declare (#171)', () => {
    const [message] = checkMetadataIssues({ ...validConfig(), world: { maxPlayers: 200 } });
    expect(message).toContain("Unknown key 'world'");
    expect(message).toContain('"backend": "world"');
    expect(message).toContain('worldRulesFor(schema).world');
  });

  it('rejects `bot` and `persistence`, which come from the rules', () => {
    const [bot] = checkMetadataIssues({ ...validConfig(), bot: true });
    expect(bot).toContain("Unknown key 'bot'");
    expect(bot).toContain("game's rules");
    const [persistence] = checkMetadataIssues({ ...validConfig(), persistence: true });
    expect(persistence).toContain("Unknown key 'persistence'");
    expect(persistence).toContain("game's rules");
  });

  it('rejects `asyncPlay` and `joinInProgress`, each saying why it is gone (#1829)', () => {
    const [asyncPlay] = checkMetadataIssues({ ...validConfig(), asyncPlay: true });
    expect(asyncPlay).toContain("Unknown key 'asyncPlay'");
    expect(asyncPlay).toContain('long gaps between moves');
    expect(asyncPlay).toContain('Remove this key');
    const [joinInProgress] = checkMetadataIssues({ ...validConfig(), joinInProgress: true });
    expect(joinInProgress).toContain("Unknown key 'joinInProgress'");
    expect(joinInProgress).toContain('already underway');
    expect(joinInProgress).toContain('Remove this key');
  });

  it('accepts an optional single-line firstTurnTip and refuses empty, non-string, or multi-line values (#2024)', () => {
    expect(checkMetadataIssues({ ...validConfig(), firstTurnTip: 'Ask another player for a rank you hold to collect sets of four.' })).toEqual([]);
    for (const bad of ['', '   ', 42, true, 'First line.\nSecond line.']) {
      const [message] = checkMetadataIssues({ ...validConfig(), firstTurnTip: bad });
      expect(message).toContain('"firstTurnTip"');
    }
  });

  it('takes a colorPalette for a table game and refuses one for a world or a real-time game (#2115)', () => {
    const colorPalette = [{ id: 'red', label: 'Red', hex: '#b5544e' }];
    expect(checkMetadataIssues({ ...validConfig(), colorPalette })).toEqual([]);
    for (const backend of ['world', 'realtime']) {
      expect(checkMetadataIssues({ ...validConfig(), backend, colorPalette })).toEqual([
        expect.stringContaining('boardsmith.json "colorPalette" is for a table game'),
      ]);
    }
  });

  it.each(['gameOptions', 'defaultTimePerTurn', 'maxWatchSeconds', 'idleAction', 'roundDeadline'])(
    'refuses %s, which only the removed element-tree engine read (#2060)',
    (key) => {
      const [message] = checkMetadataIssues({ ...validConfig(), [key]: {} });
      expect(message).toContain(`Unknown key '${key}'`);
    },
  );

  it("points playerOptions at the seat options a table game declares in its rules (#2190)", () => {
    const [message] = checkMetadataIssues({ ...validConfig(), playerOptions: {} });
    expect(message).toBe("Unknown key 'playerOptions': a table game declares the options each seat chooses as `seatOptions` in `rules.game`, in src/rules/index.ts. Remove this key from boardsmith.json.");
  });
});

describe('the platforms block', () => {
  it('accepts ids for dev and prod', () => {
    expect(checkMetadataIssues({
      ...validConfig(),
      platforms: {
        dev: { gameId: 'dev-game', publisherId: 'dev-pub' },
        prod: { gameId: 'prod-game', publisherId: 'prod-pub' },
      },
    })).toEqual([]);
  });

  it('refuses the old top-level ids, saying which block they move to', () => {
    for (const key of ['gameId', 'publisherId']) {
      const [message] = checkMetadataIssues({ ...validConfig(), [key]: 'x' });
      expect(message).toContain(`Unknown key '${key}'`);
      expect(message).toContain('platforms.dev');
      expect(message).toContain('platforms.prod');
      expect(message).toMatch(/delete it and publish again/);
    }
  });

  it('refuses a platform publish cannot target and an unknown key inside one', () => {
    const [platform] = checkMetadataIssues({ ...validConfig(), platforms: { staging: { gameId: 'g' } } });
    expect(platform).toContain("Unknown key 'staging' in \"platforms\"");
    const [key] = checkMetadataIssues({ ...validConfig(), platforms: { dev: { gameid: 'g' } } });
    expect(key).toContain("Unknown key 'gameid' in \"platforms.dev\"");
  });

  it('refuses a platforms block, or a platform, that is not an object, and an id that is not a string', () => {
    expect(checkMetadataIssues({ ...validConfig(), platforms: 'dev' })[0]).toContain('"platforms" must be an object');
    expect(checkMetadataIssues({ ...validConfig(), platforms: { prod: 'g' } })[0]).toContain('"platforms.prod" must be an object');
    expect(checkMetadataIssues({ ...validConfig(), platforms: { prod: { gameId: 7 } } })[0]).toContain('"platforms.prod.gameId" must be a string');
  });
});


describe('validate.ts validateAssetPaths — declared manifest assets must resolve', () => {
  let projectDir: string;

  beforeEach(() => {
    projectDir = tempTree('boardsmith-asset-paths-');
  });

  function writeConfig(config: Record<string, unknown>): void {
    writeFileSync(join(projectDir, 'boardsmith.json'), JSON.stringify(config, null, 2));
  }

  async function scanShippedFile(relativePath: string, content: string) {
    mkdirSync(join(projectDir, 'public', 'cards'), { recursive: true });
    mkdirSync(dirname(join(projectDir, relativePath)), { recursive: true });
    writeFileSync(join(projectDir, relativePath), content);
    writeConfig({ name: 'x' });
    return validateAssetPaths(projectDir, diskConfig(projectDir));
  }

  it('fails on a thumbnail path that resolves to nothing', async () => {
    writeConfig({ name: 'x', thumbnail: './public/thumbnail.png' });
    const result = await validateAssetPaths(projectDir, diskConfig(projectDir));

    expect(result.passed).toBe(false);
    expect((result.details ?? []).join('\n')).toContain('thumbnail');
    expect((result.details ?? []).join('\n')).toContain('public/thumbnail.png');
  });

  it('fails even when the project has no public/ directory at all', async () => {
    writeConfig({ name: 'x', thumbnail: 'art/cover.png' });
    const result = await validateAssetPaths(projectDir, diskConfig(projectDir));
    expect(result.passed).toBe(false);
  });

  it('passes once the declared file exists', async () => {
    mkdirSync(join(projectDir, 'public'), { recursive: true });
    writeFileSync(join(projectDir, 'public', 'thumbnail.png'), 'png-bytes');
    writeConfig({ name: 'x', thumbnail: './public/thumbnail.png' });

    const result = await validateAssetPaths(projectDir, diskConfig(projectDir));
    expect(result.passed).toBe(true);
  });

  it('passes a manifest that declares no asset paths at all', async () => {
    writeConfig({ name: 'x' });
    const result = await validateAssetPaths(projectDir, diskConfig(projectDir));
    expect(result.passed).toBe(true);
  });

  it('catches absolute public/ path style in the built rules bundle', async () => {
    const result = await scanShippedFile(
      join('dist', 'rules.js'),
      'card.$images = { face: { sprite: "/cards/deck-sprite.svg" } };',
    );

    expect(result.passed).toBe(false);
    expect((result.details ?? []).join('\n')).toContain('dist/rules.js');
  });

  it('leaves alone a file the build copied from public/, as a vendored script names URLs it never loads (#2228)', async () => {
    const vendored = '// https://example.com/logo.png\nload("/cards/one.png");';
    mkdirSync(join(projectDir, 'public', 'vendor'), { recursive: true });
    writeFileSync(join(projectDir, 'public', 'vendor', 'lib.js'), vendored);
    expect(await scanShippedFile(join('dist', 'vendor', 'lib.js'), vendored)).toMatchObject({ passed: true });
  });

  it('still catches absolute public/ path style in data JSON', async () => {
    const result = await scanShippedFile(
      join('data', 'cards.json'),
      JSON.stringify([{ image: '/cards/one.png' }]),
    );

    expect(result.passed).toBe(false);
    expect((result.details ?? []).join('\n')).toContain('/cards/');
  });

  it('matches a public folder whose name has regex characters literally (#846)', async () => {
    mkdirSync(join(projectDir, 'public', 'art (v2)'), { recursive: true });
    mkdirSync(join(projectDir, 'public', 'a.b'), { recursive: true });
    const result = await scanShippedFile(
      join('data', 'cards.json'),
      JSON.stringify([{ image: '/art (v2)/one.png', other: '/axb/two.png' }]),
    );

    expect(result.passed).toBe(false);
    const details = (result.details ?? []).join('\n');
    expect(details).toContain('"/art (v2)/..."');
    expect(details).not.toContain('a.b');
  });
});

describe('validate.ts validateCoverArt', () => {
  function projectWithLogo(bytes?: Uint8Array): string {
    const dir = tempTree('boardsmith-cover-art-check-');
    writeFileSync(join(dir, 'boardsmith.json'), JSON.stringify({ name: 'x', logo: 'art/logo.png' }));
    if (bytes) {
      mkdirSync(join(dir, 'art'));
      writeFileSync(join(dir, 'art', 'logo.png'), bytes);
    }
    return dir;
  }

  it('passes a logo within the spec, and a game that declares no art', async () => {
    const logo = projectWithLogo(pngBytes(1500, 1500, 'rgba'));
    expect((await validateCoverArt(logo, diskConfig(logo))).passed).toBe(true);
    const none = tempTree('boardsmith-cover-art-check-');
    writeFileSync(join(none, 'boardsmith.json'), JSON.stringify({ name: 'x' }));
    expect((await validateCoverArt(none, diskConfig(none))).passed).toBe(true);
  });

  it('fails a logo outside the spec, naming what to fix', async () => {
    const dir = projectWithLogo(pngBytes(1500, 1500, 'rgb'));
    const result = await validateCoverArt(dir, diskConfig(dir));
    expect(result.passed).toBe(false);
    expect(result.severity).toBeUndefined();
    expect((result.details ?? []).join('\n')).toContain('transparent background');
  });

  it('leaves a missing logo to Asset Paths, which fails naming the file to add', async () => {
    const dir = projectWithLogo();
    expect((await validateCoverArt(dir, diskConfig(dir))).passed).toBe(true);
    const assets = await validateAssetPaths(dir, diskConfig(dir));
    expect(assets.passed).toBe(false);
    expect((assets.details ?? []).join('\n')).toContain(`Add the file at ${join(dir, 'art', 'logo.png')}`);
  });
});

describe('validate.ts test-type-coverage', () => {
  describe('parseProgramFiles', () => {
    it('keeps the compiled files and drops the diagnostics they are printed beside', () => {
      const output = [
        '/repo/src/rules/game.ts',
        '/repo/tests/game.test.ts',
        '/repo/tests/game.test.ts(12,5): error TS2345: Argument of type X.',
        '',
        'Found 1 error in 1 file.',
      ].join('\n');

      expect(parseProgramFiles(output)).toEqual([
        '/repo/src/rules/game.ts',
        '/repo/tests/game.test.ts',
      ]);
    });

    it('reads a Windows drive-letter path as a file, not as prose', () => {
      const output = ['C:\\repo\\src\\rules\\game.ts', 'Found 0 errors.'].join('\r\n');
      expect(parseProgramFiles(output)).toEqual(['C:\\repo\\src\\rules\\game.ts']);
    });

    it('reads the forward-slash drive-letter path tsc lists on Windows as a file (#2038)', () => {
      const output = ['C:/repo/tests/game.test.ts', 'C:/repo/tests/game.test.ts(3,1): error TS2304: Cannot find name X.'].join('\r\n');
      expect(parseProgramFiles(output)).toEqual(['C:/repo/tests/game.test.ts']);
    });
  });

  describe('findUntypedTestFiles', () => {
    const cwd = '/repo';

    it('names every test file vitest runs that the compiler never opened', () => {
      const program = ['/repo/src/rules/game.ts', '/repo/tests/covered.test.ts'];
      const tests = ['tests/covered.test.ts', 'tests/orphan.test.ts', 'tests/second.test.ts'];

      expect(findUntypedTestFiles(program, tests, cwd)).toEqual([
        'tests/orphan.test.ts',
        'tests/second.test.ts',
      ]);
    });

    it('finds nothing when the program covers every file vitest runs', () => {
      const program = ['/repo/src/rules/game.ts', '/repo/tests/a.test.ts', '/repo/tests/b.test.ts'];
      expect(findUntypedTestFiles(program, ['tests/a.test.ts', 'tests/b.test.ts'], cwd)).toEqual([]);
    });

    it('matches whether vitest reported a path relative or absolute', () => {
      const program = ['/repo/tests/a.test.ts'];
      expect(findUntypedTestFiles(program, ['/repo/tests/a.test.ts'], cwd)).toEqual([]);
    });

    it('reports a file outside the project relative to it, rather than losing it', () => {
      expect(findUntypedTestFiles([], ['/elsewhere/a.test.ts'], cwd)).toEqual([
        '../elsewhere/a.test.ts',
      ]);
    });
  });
});

describe('validateRequiredFiles asks for the rules index, and a real-time game\'s UI (#168)', () => {
  let dir: string;

  beforeEach(() => {
    dir = tempTree('bs-required-files-');
    mkdirSync(join(dir, 'src', 'rules'), { recursive: true });
    for (const file of ['boardsmith.json', 'package.json']) writeFileSync(join(dir, file), '{}');
    writeFileSync(join(dir, 'src', 'rules', 'index.ts'), '');
  });

  it('passes a table or world game with its rules index', async () => {
    expect(await validateRequiredFiles(dir, 'stepped', {})).toMatchObject({ passed: true, details: [] });
  });

  it('names the rules index a game is missing', async () => {
    rmSync(join(dir, 'src', 'rules', 'index.ts'));
    expect((await validateRequiredFiles(dir, 'stepped', {})).details).toEqual(['src/rules/index.ts']);
  });

  it('asks a real-time game for its UI too', async () => {
    expect((await validateRequiredFiles(dir, 'realtime', {})).details).toEqual(['src/ui/index.ts']);
    mkdirSync(join(dir, 'src', 'ui'));
    writeFileSync(join(dir, 'src', 'ui', 'index.ts'), '');
    expect((await validateRequiredFiles(dir, 'realtime', {})).passed).toBe(true);
  });

  it('reads the rules from paths.rules, as build does, and names the resolved path when missing (#843)', async () => {
    const config = { paths: { rules: 'rules' } };
    rmSync(join(dir, 'src', 'rules'), { recursive: true });
    expect((await validateRequiredFiles(dir, 'stepped', config)).details).toEqual(['rules/index.ts']);
    mkdirSync(join(dir, 'rules'));
    writeFileSync(join(dir, 'rules', 'index.ts'), '');
    expect(await validateRequiredFiles(dir, 'stepped', config)).toMatchObject({ passed: true, details: [] });
  });
});

describe('only a failed check that is not a warning blocks', () => {
  it('ignores a failed check marked as a warning', () => {
    expect(
      hasBlockingFailure([
        { name: 'Metadata', passed: true, message: '' },
        { name: 'Bundle Size', passed: false, message: 'x', severity: 'warning' },
      ]),
    ).toBe(false);
  });

  it('still blocks on an ordinary failed check', () => {
    expect(
      hasBlockingFailure([
        { name: 'Bundle Size', passed: false, message: 'x', severity: 'warning' },
        { name: 'TypeScript', passed: false, message: 'boom' },
      ]),
    ).toBe(true);
  });
});

describe("#196: what validation tells an author to do next", () => {
  // styleText may or may not colour, depending on where the suite runs.
  const plain = (backend: 'stepped' | 'realtime'): string => nextSteps(backend).join('\n').replace(/\u001B\[[0-9;]*m/g, '');

  it('a table or world game is told to play it, test it and publish it', () => {
    const text = plain('stepped');
    expect(text).toContain('npx boardsmith dev');
    expect(text).toContain('npx boardsmith test');
    expect(text).toContain('npx boardsmith publish');
  });

  it('a real-time game is told to play it in two browsers', () => {
    const text = plain('realtime');
    expect(text).toContain('two browsers');
    expect(text).toContain('npx boardsmith publish');
  });

  it('a run with warnings says so instead of claiming every check passed', () => {
    const text = passedLine(2).replace(/\u001B\[[0-9;]*m/g, '');
    expect(text).not.toContain('All validation checks passed!');
    expect(text).toContain('2 warning(s)');
  });
});

describe('remote image sources must be declared before they are used (#370)', () => {
  function project(files: Record<string, string>): string {
    const cwd = tempTree('bs-image-sources-');
    for (const [rel, contents] of Object.entries(files)) {
      const full = join(cwd, rel);
      mkdirSync(join(full, '..'), { recursive: true });
      writeFileSync(full, contents);
    }
    return cwd;
  }

  const REMOTE = 'https://raw.githubusercontent.com/owner/art/abc123/planet.png';

  async function scan(imageSources: string[] | undefined, source = REMOTE) {
    const cwd = project({
      'boardsmith.json': JSON.stringify(imageSources === undefined ? {} : { imageSources }),
      'dist/index.html': `<!doctype html><img src="${source}">`,
    });
    const result = await validateAssetPaths(cwd, diskConfig(cwd));
    return { passed: result.passed, details: (result.details ?? []).join('\n'), message: result.message };
  }

  it('FAILS a bundle that loads a remote image it never declared', async () => {
    const { passed, details, message } = await scan(undefined);
    expect(passed).toBe(false);
    expect(details).toContain(REMOTE);
    expect(details).toContain('https://raw.githubusercontent.com');
    expect(details).toContain('imageSources');
    expect(message).toContain('not declared in imageSources');
  });

  it('PASSES when a declared origin covers it', async () => {
    expect((await scan(['https://raw.githubusercontent.com'])).passed).toBe(true);
  });

  it('PASSES when a declared path prefix covers it, the way CSP matches one', async () => {
    expect((await scan(['https://raw.githubusercontent.com/owner/art/abc123/'])).passed).toBe(true);
  });

  it('FAILS when the declared prefix is for a DIFFERENT directory', async () => {
    const { passed } = await scan(['https://raw.githubusercontent.com/owner/art/999999/']);
    expect(passed).toBe(false);
  });

  it('leaves a non-image URL alone, so a documentation link is not an asset problem', async () => {
    expect((await scan(undefined, 'https://boardsmith.dev/docs/worlds')).passed).toBe(true);
  });

  it('finds one in built CSS and in built rules, not only in HTML', async () => {
    for (const [rel, contents] of [
      ['dist/assets/app.css', `.board { background: url(${REMOTE}); }`],
      ['dist/rules.js', `const sprite = "${REMOTE}";`],
      ['dist/.vite/chunk.js', `const sprite = "${REMOTE}";`],
    ] as const) {
      const cwd = project({ 'boardsmith.json': '{}', [rel]: contents });
      const result = await validateAssetPaths(cwd, diskConfig(cwd));
      expect(result.passed, `${rel} should have been scanned`).toBe(false);
      expect((result.details ?? []).join('\n')).toContain(REMOTE);
    }
  });

  it('names each distinct URL once, however many times it appears', async () => {
    const cwd = project({
      'boardsmith.json': '{}',
      'dist/index.html': `<img src="${REMOTE}"><img src="${REMOTE}"><img src="${REMOTE}">`,
    });
    const result = await validateAssetPaths(cwd, diskConfig(cwd));
    const lines = (result.details ?? []).filter((line) => line.includes(REMOTE));
    expect(lines).toHaveLength(1);
  });
});

describe('absolute asset paths are found in subfolders too (#1111)', () => {
  it.each([
    ['data/sub/x.json', '{ "image": "/cards/ace.png" }'],
    ['dist/assets/chunks/board.js', 'const src = "/cards/ace.png";'],
  ])('reports one in %s', async (rel, contents) => {
    const cwd = tempTree('bs-abs-paths-');
    mkdirSync(join(cwd, 'public', 'cards'), { recursive: true });
    mkdirSync(join(cwd, rel, '..'), { recursive: true });
    writeFileSync(join(cwd, rel), contents);
    const result = await validateAssetPaths(cwd, {});
    expect(result.passed).toBe(false);
    expect((result.details ?? []).join('\n')).toContain(`${rel}: absolute path "/cards/..." found`);
  });
});

async function validatePrinted(cwd: string): Promise<{ thrown: unknown; printed: string }> {
  const lines: string[] = [];
  const log = vi.spyOn(console, 'log').mockImplementation((line?: unknown) => void lines.push(String(line)));
  try {
    const typeCheck = { result: { name: 'TypeScript', passed: true, message: '' }, programFiles: [], compilerReport: [] };
    await validateProject(cwd, 'boardsmith validate', { typeCheck });
    return { thrown: undefined, printed: stripVTControlCharacters(lines.join('\n')) };
  } catch (thrown) {
    return { thrown, printed: stripVTControlCharacters(lines.join('\n')) };
  } finally {
    log.mockRestore();
  }
}

describe('a linked folder in dist/ or data/ fails validate and every check still prints (#1114)', () => {
  function projectWithLinkedFolder(linkAt: string): { cwd: string; link: string } {
    const cwd = tempTree('bs-validate-linked-folder-');
    writeFileSync(join(cwd, 'boardsmith.json'), JSON.stringify({ name: 'fixture', backend: 'table', playerCount: { min: 2, max: 4 } }));
    mkdirSync(join(cwd, 'dist'), { recursive: true });
    mkdirSync(join(cwd, 'data'), { recursive: true });
    writeFileSync(join(cwd, 'dist', 'boardsmith.json'), JSON.stringify({ name: 'fixture', backend: 'table', playerCount: { min: 2, max: 4 } }));
    writeFileSync(join(cwd, 'dist', 'rules.js'), 'module.exports = {};\n');
    writeFileSync(join(cwd, 'dist', 'index.html'), '<!DOCTYPE html><html></html>');
    mkdirSync(join(cwd, 'elsewhere'));
    writeFileSync(join(cwd, 'elsewhere', 'card.png'), '');
    const link = join(cwd, linkAt);
    symlinkSync(join(cwd, 'elsewhere'), link, 'dir');
    return { cwd, link };
  }

  const linkMessage = (link: string) =>
    `${link} is a link to a folder, and links are followed only to files. Replace the link with a copy of what it should point to.`;

  it('fails Bundle Size, not warns, for a linked folder at the top of dist/', async () => {
    const { cwd, link } = projectWithLinkedFolder('dist/cards');
    const { thrown, printed } = await validatePrinted(cwd);
    expect(thrown).toBeInstanceOf(Error);
    expect(printed).toContain('Bundle Size: FAIL');
    expect(printed).toContain(linkMessage(link));
    expect(printed).not.toContain('Run `boardsmith build` to measure it now');
    expect(printed).toContain('Required Files:');
  });

  it.each(['dist/cards', 'data/cards'])('fails Asset Paths for a linked folder at %s', async (linkAt) => {
    const { cwd, link } = projectWithLinkedFolder(linkAt);
    const { thrown, printed } = await validatePrinted(cwd);
    expect(thrown).toBeInstanceOf(Error);
    expect(printed).toContain('Asset Paths: FAIL');
    expect(printed).toContain(linkMessage(link));
    expect(printed).toContain('Bundle Size:');
    expect(printed).toContain('Required Files:');
  });
});

describe('typeScriptFailureDetails names the engine change a type error runs into (#423)', () => {
  const DIAGNOSTICS = [
    'tests/world.test.ts(2,11): error TS2554: Expected 4 arguments, but got 3.',
    "tests/world.test.ts(3,7): error TS2740: Type 'WorldWalkAnswers' is missing the following properties from type 'readonly DeclaredSeatActivityStamp[]': length, concat, join, slice, and 20 more.",
  ];

  function game(builtRevision: number | undefined): string {
    const cwd = tempTree('bs-validate-engine-change-');
    mkdirSync(join(cwd, 'tests'));
    writeFileSync(join(cwd, 'tests/world.test.ts'), 'const host = {\n  offers: await walkDeclaration(\n      declaredActivity,\n};\n');
    if (builtRevision !== undefined) {
      mkdirSync(join(cwd, 'dist'));
      writeFileSync(join(cwd, 'dist/boardsmith.json'), JSON.stringify({ engineRevision: builtRevision }));
    }
    return cwd;
  }

  it('puts the revision that changed walkDeclaration, and what it says, above the errors', () => {
    const details = typeScriptFailureDetails(game(107), DIAGNOSTICS);
    expect(details[0]).toContain(`engine revision 107; this BoardSmith is revision ${ENGINE_REVISION}`);
    expect(details[1]).toMatch(/^Engine revision 112 \(2026-09-26\) changed .*walkDeclaration.*, used at tests\/world\.test\.ts:2, 3: /);
    expect(details[1]).toContain('walkDeclaration takes a fourth reader and returns that object');
    expect(details.slice(2)).toEqual(DIAGNOSTICS);
  });

  it('gives the errors alone for a game never built, or built against this revision', () => {
    expect(typeScriptFailureDetails(game(undefined), DIAGNOSTICS)).toEqual(DIAGNOSTICS);
    expect(typeScriptFailureDetails(game(ENGINE_REVISION), DIAGNOSTICS)).toEqual(DIAGNOSTICS);
  });
});

describe('validateProject stops by throwing, so a command running it stops too (#532)', () => {
  it('rejects with the failure line after printing each check, instead of ending the process', async () => {
    const dir = tempTree('bs-validate-throws-');
    writeFileSync(join(dir, 'boardsmith.json'), JSON.stringify({ name: 'fixture', backend: 'table', playerCount: { min: 2, max: 4 } }));
    const printed: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((line?: unknown) => void printed.push(String(line)));
    try {
      const typeCheck = { result: { name: 'TypeScript', passed: true, message: '' }, programFiles: [], compilerReport: [] };
      await expect(validateProject(dir, 'boardsmith validate', { typeCheck })).rejects.toThrow('Validation failed. Please fix the issues above.');
    } finally {
      log.mockRestore();
    }
    expect(printed.join('\n')).toContain('playerCount');
  });
});

describe('validate reads boardsmith.json once and names a broken one (#1728)', () => {
  const typeCheck = { result: { name: 'TypeScript', passed: true, message: '' }, programFiles: [], compilerReport: [] };

  function projectWith(text: string | undefined): string {
    const dir = tempTree('bs-validate-manifest-');
    if (text !== undefined) writeFileSync(join(dir, 'boardsmith.json'), text);
    return dir;
  }

  it('refuses a boardsmith.json that is not JSON, naming the command that was run', async () => {
    await expect(validateProject(projectWith('{ "name": "fixture", }'), 'boardsmith verify', { typeCheck })).rejects.toThrow(
      /boardsmith\.json in .* is not valid JSON .*Fix it, then run boardsmith verify again\./,
    );
  });

  it('refuses a boardsmith.json that is not an object', async () => {
    await expect(validateProject(projectWith('[]'), 'boardsmith validate', { typeCheck })).rejects.toThrow(
      /boardsmith\.json in .* holds a list, not an object.*Fix it, then run boardsmith validate again\./,
    );
  });

  it('tells a directory with no boardsmith.json to run in the game, offering no flag validate lacks', async () => {
    const result = validateProject(projectWith(undefined), 'boardsmith validate', { typeCheck });
    await expect(result).rejects.toThrow("has no boardsmith.json, so it is not a BoardSmith game project. Run this in the game's directory.");
    await expect(result).rejects.not.toThrow('--project');
  });
});

describe('a project with no vitest is told to install it, never to run npx (#595)', () => {
  it('names the install command in the test-type-coverage check', async () => {
    const dir = tempTree('bs-validate-no-vitest-');
    writeFileSync(join(dir, 'boardsmith.json'), JSON.stringify({ name: 'fixture', backend: 'table' }));
    mkdirSync(join(dir, 'tests'));
    const printed: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((line?: unknown) => void printed.push(String(line)));
    try {
      const typeCheck = { result: { name: 'TypeScript', passed: true, message: '' }, programFiles: [], compilerReport: [] };
      await expect(validateProject(dir, 'boardsmith validate', { typeCheck })).rejects.toThrow('Validation failed.');
    } finally {
      log.mockRestore();
    }
    const output = printed.join('\n');
    expect(output).toContain('vitest is not installed in this project.');
    expect(output).toContain('npm install -D vitest');
    expect(output).not.toContain('npx vitest');
  });
});

describe('listVitestFiles — only real test files, whatever else vitest prints (#846)', () => {
  it("lists a game's sims beside its unit tests, though a plain run leaves the sims out (#1494)", async () => {
    const dir = tempTree('boardsmith-vitest-list-sims-');
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
    writeFileSync(join(dir, 'vite.config.ts'), GAME_VITE_CONFIG);
    mkdirSync(join(dir, 'tests'));
    for (const name of ['a.test.ts', 'b.sim.test.ts']) writeFileSync(join(dir, 'tests', name), "import { it } from 'vitest';\nit('a', () => {});\n");
    linkGameModules(dir);

    const listing = await listVitestFiles(dir);

    expect(listing.ok).toBe(true);
    expect(listing.files.map((file) => basename(file)).sort()).toEqual(['a.test.ts', 'b.sim.test.ts']);
  }, 60_000);

  it('ignores a line a config prints to stdout', async () => {
    const dir = tempTree('boardsmith-vitest-list-');
    symlinkSync(fileURLToPath(new URL('../../../node_modules', import.meta.url)), join(dir, 'node_modules'), 'dir');
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
    writeFileSync(
      join(dir, 'vitest.config.mjs'),
      "console.log('hello from the config');\nexport default { test: { include: ['tests/**/*.test.ts'] } };\n",
    );
    mkdirSync(join(dir, 'tests'));
    writeFileSync(join(dir, 'tests', 'a.test.ts'), "import { it } from 'vitest';\nit('a', () => {});\n");

    const listing = await listVitestFiles(dir);

    expect(listing.ok).toBe(true);
    expect(listing.files).toHaveLength(1);
    expect(listing.files[0]).toMatch(/tests\/a\.test\.ts$/);
  });
});
