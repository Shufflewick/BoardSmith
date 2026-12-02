import { existsSync, readFileSync, writeFileSync, mkdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import type { PlatformTarget } from './publish-api.js';

// Resolved per call, not at module load, so the config read always belongs to the home directory the process runs under.
function configDir(): string {
  return join(homedir(), '.boardsmith');
}

function configFile(): string {
  return join(configDir(), 'config.json');
}

interface GlobalConfig {
  // Keyed by target because dev, test and prod have separate key stores, so a saved key must never be sent to another target.
  apiKeys?: Partial<Record<PlatformTarget, string>>;
}

function readGlobalConfig(): GlobalConfig {
  const file = configFile();
  if (!existsSync(file)) return {};
  const text = readFileSync(file, 'utf-8');
  try {
    return JSON.parse(text) as GlobalConfig;
  } catch {
    throw new Error(
      `${file} is not valid JSON. Fix the typo in it, or delete it and save your keys again with boardsmith publish --api-key.`
    );
  }
}

function writeGlobalConfig(config: GlobalConfig): void {
  mkdirSync(configDir(), { recursive: true, mode: 0o700 });
  const file = configFile();
  // `mode` applies only on create; tighten an older file before the key goes in.
  if (existsSync(file)) chmodSync(file, 0o600);
  writeFileSync(file, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
}

export function getApiKey(target: PlatformTarget): string | undefined {
  return readGlobalConfig().apiKeys?.[target];
}

export function saveApiKey(target: PlatformTarget, apiKey: string): void {
  const config = readGlobalConfig();
  config.apiKeys = { ...config.apiKeys, [target]: apiKey };
  writeGlobalConfig(config);
}
