import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { styleText } from 'node:util';
import ora from 'ora';
import { getApiKey, saveApiKey } from '../lib/config.js';
import { createZip, formatBytes, readDistDir } from '../lib/zip.js';
import {
  getPlatformUrl,
  initiatePublish,
  uploadBundle,
  completePublish,
  checkVersionAvailable,
  abortPublish,
  fetchTaxonomy,
  isPublishError,
  type TaxonomyAudience,
  type PlatformTarget,
  type InitiateRequest,
} from '../lib/publish-api.js';
import { topLevelIdMessage } from '../lib/config-schema.js';
import {
  requireGameProjectManifests,
  requireProjectUi,
  type GameProjectConfig,
  type PlatformIds,
} from '../lib/game-project.js';
import { publishGate } from '../lib/publish-gate.js';
import { buildProject } from './build.js';
import { validateProject } from './validate.js';

// Never returns, so the caller cannot carry on with a half-published version.
function reportPublishFailure(err: unknown, nextSteps: readonly string[]): never {
  console.error(styleText('red', isPublishError(err) ? err.message : String(err)));
  for (const line of nextSteps) console.error(styleText('dim', line));
  process.exit(1);
}

// Beside the platform's own sentence, never in place of it: only the platform knows why it refused.
function refusalNextSteps(err: unknown, target: PlatformTarget, publisher: string, savedPublisher: boolean): string[] {
  if (!isPublishError(err)) return [];
  if (err.statusCode === 401) return [`Run: npx boardsmith login --${target}`];
  if (err.kind === 'VERSION_EXISTS') return ['Bump the version in package.json past it and try again.'];
  if (err.kind === 'SCOPE_VIOLATION') return [`This API key is for a different publisher than \`${publisher}\`. To publish there, run: npx boardsmith login --${target}`];
  if (err.kind !== 'NO_ACCESS') return [];
  return [
    `Publishing this game under \`${publisher}\` needs develop access there, which an owner or manager can grant.`,
    ...(savedPublisher ? [staleIdsHint(target)] : []),
  ];
}

interface PublishOptions {
  apiKey?: string;
  publisher?: string;
  dev?: boolean;
  prod?: boolean;
  dryRun?: boolean;
  preview?: boolean;
}

export class PublishTargetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PublishTargetError';
  }
}

// Deliberately no default (#36): defaulting to production once put a work-in-progress build in front of players.
export function resolveTarget(options: PublishOptions): PlatformTarget {
  const named: PlatformTarget[] = [];
  if (options.dev) named.push('dev');
  if (options.prod) named.push('prod');

  if (named.length > 1) {
    throw new PublishTargetError(
      `A publish goes to one platform, but ${named.map((t) => `--${t}`).join(' and ')} were both passed. ` +
      `Pick one.`
    );
  }
  if (named.length === 0) {
    throw new PublishTargetError(
      'Name the platform to publish to. There is no default, because the default used to be production.\n' +
      '  --dev    the local dev platform (http://localhost:3006)\n' +
      '  --prod   the LIVE platform, where players will see this build'
    );
  }
  return named[0];
}

// Dev and prod are separate deployments, so one's ids mean nothing on the other (#704); old top-level ids name neither, so are refused.
export function savedPlatformIds(config: GameProjectConfig, target: PlatformTarget): PlatformIds {
  const retired = (['gameId', 'publisherId'] as const).filter((key) => config[key] !== undefined);
  if (retired.length > 0) throw new Error(retired.map(topLevelIdMessage).join('\n'));
  return { ...config.platforms?.[target] };
}

export function recordPlatformIds(
  config: GameProjectConfig,
  target: PlatformTarget,
  ids: Required<PlatformIds>,
): boolean {
  const saved = config.platforms?.[target];
  if (saved?.gameId === ids.gameId && saved?.publisherId === ids.publisherId) return false;
  config.platforms = { ...config.platforms, [target]: ids };
  return true;
}

export function staleIdsHint(target: PlatformTarget): string {
  return (
    `If the ${target} platform was reset since your last publish to it, the ids saved ` +
    `under "platforms.${target}" in boardsmith.json no longer exist on it. Delete "platforms.${target}" and run: ` +
    `boardsmith publish --${target} --publisher <slug>`
  );
}

interface Release {
  request: InitiateRequest;
  // The package's version for a real-time game; a @boardsmith/engine/stepped game's is numbered by the platform.
  version?: string;
}

function realtimeRelease(
  displayName: string,
  publisher: string | undefined,
  saved: PlatformIds,
  gameSlug: string,
  manifest: Record<string, unknown>,
  version: string | undefined,
): Release {
  if (!version) {
    console.error(styleText('red', 'No version field in package.json.'));
    console.error(styleText('dim', 'Add a "version" field (e.g., "1.0.0") to your package.json.'));
    process.exit(1);
  }
  if (!publisher && !saved.publisherId) {
    console.error(styleText('red', `No publisher target for new game "${displayName}".`));
    console.error(styleText('dim', 'Pass --publisher <slug> to specify which publisher owns this game.'));
    process.exit(1);
  }
  const target = publisher ? { publisherSlug: publisher } : { publisherId: saved.publisherId };
  return { request: { gameSlug, version, manifest, gameId: saved.gameId, ...target }, version };
}

function steppedRelease(displayName: string, publisher: string | undefined, gameSlug: string, manifest: Record<string, unknown>): Release {
  if (!publisher) {
    console.error(styleText('red', `No publisher for "${displayName}".`));
    console.error(styleText('dim', 'Pass --publisher <slug> to name the publisher that owns this game; it is saved to boardsmith.json for the next publish.'));
    process.exit(1);
  }
  return { request: { gameSlug, publisherSlug: publisher, manifest } };
}

function forgetPlatformIds(config: GameProjectConfig): boolean {
  if (config.platforms === undefined) return false;
  delete config.platforms;
  return true;
}

function keyFor(target: PlatformTarget, given: string | undefined): string {
  if (given !== undefined) {
    if (!given.startsWith('spk_')) {
      console.error(styleText('red', 'API key must start with spk_'));
      process.exit(1);
    }
    saveApiKey(target, given);
    console.log(styleText('green', `API key saved for ${target}.`));
    return given;
  }
  const saved = getApiKey(target);
  if (!saved) {
    console.error(styleText('red', `No API key configured for the ${target} platform.`));
    console.error(styleText('dim', `Run: npx boardsmith login --${target}`));
    process.exit(1);
  }
  return saved;
}

async function verifiedBundle(cwd: string): Promise<Map<string, Uint8Array>> {
  const verified = await publishGate(cwd);
  if ('problem' in verified) {
    console.error(styleText('red', verified.problem));
    process.exit(1);
  }
  return verified.files;
}

async function previewBundle(cwd: string): Promise<Map<string, Uint8Array>> {
  await buildProject(cwd, {});
  await validateProject(cwd, 'boardsmith publish --preview');
  return readDistDir(join(cwd, 'dist'));
}

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export async function publishCommand(options: PublishOptions): Promise<void> {
  const cwd = process.cwd();
  let target: PlatformTarget;
  try {
    target = resolveTarget(options);
  } catch (error) {
    if (!(error instanceof PublishTargetError)) throw error;
    console.error(styleText('red', error.message));
    process.exit(1);
  }

  const { configPath, config, pkg } = requireGameProjectManifests(cwd);
  const saved = savedPlatformIds(config, target);
  requireProjectUi(cwd, config);
  const verified = options.preview ? undefined : await verifiedBundle(cwd);
  const apiKey = keyFor(target, options.apiKey);
  // After the key, so nobody waits for a build they cannot publish.
  const fileMap = verified ?? await previewBundle(cwd);


  const manifest = JSON.parse(new TextDecoder().decode(fileMap.get('boardsmith.json')));
  const displayName = manifest.displayName || config.name || 'Unknown';
  const platformUrl = getPlatformUrl(target);
  const gameSlug = toSlug(config.name || pkg.name || 'game');
  // The platform numbers a @boardsmith/engine/stepped game's versions and finds it by publisher and slug, so ids copied with a project cannot misdirect it (#2071).
  const stepped = manifest.rulesWire !== undefined;
  const release = stepped
    ? steppedRelease(displayName, options.publisher ?? config.publisher, gameSlug, manifest)
    : realtimeRelease(displayName, options.publisher, saved, gameSlug, manifest, pkg.version);
  const { version } = release;
  // Said whenever the full verify was skipped, which the platform then keeps from being a public game's version.
  const request: InitiateRequest = options.preview ? { ...release.request, preview: true } : release.request;
  const effectiveSlug = request.publisherSlug ?? config.publisher ?? request.publisherId ?? '(unknown)';
  const fail: (err: unknown) => never = (err) => reportPublishFailure(err, refusalNextSteps(err, target, effectiveSlug, request.publisherId !== undefined));

  console.log(styleText('cyan', `\nPublishing ${options.preview ? 'a preview of ' : ''}${displayName}${version === undefined ? '' : ` v${version}`}\n`));
  console.log(styleText('dim', `  Platform:  ${platformUrl}`));
  console.log(styleText('dim', `  API Key:   ${apiKey.slice(0, 12)}...`));
  console.log('');

  if (version !== undefined) {
    try {
      await checkVersionAvailable(platformUrl, apiKey, request.gameId ?? gameSlug, version);
    } catch (err: unknown) {
      if (isPublishError(err) && err.kind === 'VERSION_EXISTS') fail(err);
    }
  }

  const spinner = ora('Packaging build...').start();
  const zip = createZip(fileMap);
  spinner.succeed(`Packaged ${fileMap.size} files (${formatBytes(zip.length)})`);

  if (options.dryRun) {
    console.log(styleText('yellow', '\nDry run — skipping upload.\n'));
    console.log(styleText('dim', 'Would publish:'));
    console.log(styleText('dim', `  Game:    ${displayName}`));
    console.log(styleText('dim', `  Version: ${version ?? 'numbered by the platform'}`));
    console.log(styleText('dim', `  Files:   ${fileMap.size}`));
    console.log(styleText('dim', `  Size:    ${formatBytes(zip.length)}`));
    console.log('');
    return;
  }

  await preflightAudience(platformUrl, manifest.audience);

  spinner.start('Publishing...');

  let initResult;
  try {
    initResult = await initiatePublish(platformUrl, apiKey, request);
  } catch (err: unknown) {
    spinner.fail('Publish failed');
    fail(err);
  }

  const published = version ?? initResult.version;
  if (published === undefined) {
    spinner.fail('Publish failed');
    await abortInFlightPublish(platformUrl, apiKey, initResult.versionId);
    fail(`The platform at ${platformUrl} did not number this version, so it cannot publish a @boardsmith/engine/stepped game yet. Update the platform and publish again.`);
  }

  let configDirty = stepped
    ? forgetPlatformIds(config)
    : recordPlatformIds(config, target, { gameId: initResult.gameId, publisherId: initResult.publisherId });
  if (options.publisher && options.publisher !== config.publisher) {
    config.publisher = options.publisher;
    configDirty = true;
  }
  if (configDirty) {
    writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n');
  }

  spinner.text = 'Uploading bundle...';
  try {
    await uploadBundle(initResult.uploadUrl, initResult.uploadCode, zip);
  } catch (err: unknown) {
    spinner.fail('Upload failed');
    await abortInFlightPublish(platformUrl, apiKey, initResult.versionId);
    // No next steps: the upload has a one-use code of its own, so a 401 here says nothing about the key.
    reportPublishFailure(err, []);
  }

  spinner.text = 'Finalizing...';
  try {
    const result = await completePublish(platformUrl, apiKey, initResult.versionId);
    spinner.succeed('Published!');
    console.log('');
    console.log(styleText('green', `  ${displayName} v${published}`));
    console.log(styleText('green', `  ${result.gameUrl}`));
    console.log(`  ${result.whoCanOpen ?? 'The platform did not say who can open it. Check the game there before you share the link.'}`);
    console.log('');
  } catch (err: unknown) {
    spinner.fail('Finalize failed');
    await abortInFlightPublish(platformUrl, apiKey, initResult.versionId);
    fail(err);
  }
}

// The platform only deletes a still-uploading row, so this cleanup can never destroy a completed publish.
export async function abortInFlightPublish(
  platformUrl: string,
  apiKey: string,
  versionId: string,
): Promise<void> {
  try {
    await abortPublish(platformUrl, apiKey, versionId);
  } catch {
    console.error(styleText('dim', '(Could not clean up the in-flight version; it will be swept automatically.)'));
  }
}

export function describeAudienceMismatch(
  audience: unknown,
  audiences: TaxonomyAudience[],
): string[] | null {
  if (typeof audience === 'string' && audiences.some((a) => a.value === audience)) {
    return null;
  }

  const found = typeof audience === 'string' ? `"${audience}"` : 'missing';
  return [
    `Invalid "audience" in boardsmith.json: ${found}.`,
    'Valid audiences:',
    ...audiences.map((a) => `  ${a.value} — ${a.helperText}`),
  ];
}

// Network failure is fatal here: publish needs the network anyway, and skipping would only defer the server's rejection.
async function preflightAudience(platformUrl: string, audience: unknown): Promise<void> {
  let audiences: TaxonomyAudience[];
  try {
    ({ audiences } = await fetchTaxonomy(platformUrl));
  } catch (err: unknown) {
    console.error(styleText('red', isPublishError(err) ? err.message : String(err)));
    console.error(styleText('dim', 'Could not verify "audience" against the platform taxonomy. Check your connection and try again.'));
    process.exit(1);
  }

  const mismatch = describeAudienceMismatch(audience, audiences);
  if (!mismatch) return;

  console.error(styleText('red', mismatch[0]));
  for (const line of mismatch.slice(1)) {
    console.error(styleText('dim', line));
  }
  process.exit(1);
}

function toSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!SLUG_PATTERN.test(slug)) {
    console.error(styleText('red', `Cannot derive a valid slug from name "${name}".`));
    console.error(styleText('dim', 'The "name" field in boardsmith.json must produce a valid slug (lowercase alphanumeric with hyphens).'));
    process.exit(1);
  }
  return slug;
}
