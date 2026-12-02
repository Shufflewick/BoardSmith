import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { scanAssetReachability } from 'boardsmith/asset-scan';
import * as testingBarrel from 'boardsmith/testing';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WRAPPED_FIXTURE = join(
  __dirname,
  '..',
  'cli',
  'lib',
  '__fixtures__',
  'asset-scan',
  'wrapped',
);
// This test scans the fixture by its path; this links it to the fixture, loading nothing (#1416).
import.meta.glob('../cli/lib/__fixtures__/asset-scan/wrapped/**');

describe('scanAssetReachability export surface (boardsmith/asset-scan)', () => {
  it('resolves to a callable function', () => {
    expect(typeof scanAssetReachability).toBe('function');
  });

  it('scans a real fixture and returns no violations for an AssetImage-wrapped UI', () => {
    expect(scanAssetReachability(WRAPPED_FIXTURE)).toEqual([]);
  });

  it('is NOT re-exported from boardsmith/testing, which must stay Node-free', () => {
    // Re-exporting this from boardsmith/testing pulls node:fs into every game's type graph; keep it on the subpath.
    expect(testingBarrel).not.toHaveProperty('scanAssetReachability');
  });
});
