import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { getApiKey, saveApiKey } from './config.js';
import { mkdirSync, writeFileSync, readFileSync, existsSync, statSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { stubHome } from '../../testing/home.test-helper.js';

let home: string;

function configFile(): string {
  return join(home, '.boardsmith', 'config.json');
}

function writeConfigFile(contents: unknown): void {
  mkdirSync(join(home, '.boardsmith'), { recursive: true });
  writeFileSync(configFile(), JSON.stringify(contents, null, 2));
}

beforeEach(() => {
  home = tempTree('boardsmith-config-');
  stubHome(home);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('readGlobalConfig / getApiKey', () => {
  it('reads a key back for the target it was saved under', () => {
    saveApiKey('dev', 'spk_dev_key');
    expect(getApiKey('dev')).toBe('spk_dev_key');
  });

  it('never hands one target the key saved for another', () => {
    saveApiKey('dev', 'spk_dev_key');
    expect(getApiKey('prod')).toBeUndefined();
  });

  it('does not resurrect a pre-taxonomy `apiKey` field as a target key', () => {
    writeConfigFile({ apiKey: 'spk_old_key' });
    expect(getApiKey('dev')).toBeUndefined();
  });

  it('does not rewrite the user\'s config file just because it read it', () => {
    writeConfigFile({ apiKey: 'spk_old_key' });
    const before = readFileSync(configFile(), 'utf-8');
    getApiKey('dev');
    expect(readFileSync(configFile(), 'utf-8')).toBe(before);
  });

  it('treats a missing config as simply having no keys', () => {
    expect(existsSync(configFile())).toBe(false);
    expect(getApiKey('prod')).toBeUndefined();
  });

  it('refuses an unparseable config with a message naming the file and the fix', () => {
    mkdirSync(join(home, '.boardsmith'), { recursive: true });
    writeFileSync(configFile(), 'not json at all');
    expect(() => getApiKey('prod')).toThrow(
      `${configFile()} is not valid JSON. Fix the typo in it, or delete it and save your keys again with boardsmith publish --api-key.`
    );
  });

  it('never overwrites an unparseable config when saving a key', () => {
    mkdirSync(join(home, '.boardsmith'), { recursive: true });
    writeFileSync(configFile(), '{ "apiKeys": { "dev": "spk_dev_key", } }');
    expect(() => saveApiKey('prod', 'spk_prod_key')).toThrow(/is not valid JSON/);
    expect(readFileSync(configFile(), 'utf-8')).toBe('{ "apiKeys": { "dev": "spk_dev_key", } }');
  });
});

// Windows files carry no POSIX mode bits (stat reports 0o666 for any writable file); the profile folder's ACL keeps them private there.
describe.skipIf(process.platform === 'win32')('writeGlobalConfig permissions', () => {
  it('creates the config file readable only by its owner, in a folder only its owner can enter', () => {
    saveApiKey('dev', 'spk_dev_key');
    expect(statSync(configFile()).mode & 0o777).toBe(0o600);
    expect(statSync(join(home, '.boardsmith')).mode & 0o777).toBe(0o700);
  });

  it('tightens an existing world-readable config file to owner-only when saving a key', () => {
    writeConfigFile({});
    chmodSync(configFile(), 0o644);
    saveApiKey('dev', 'spk_dev_key');
    expect(statSync(configFile()).mode & 0o777).toBe(0o600);
  });
});
