import { CONVEX_SINK_KEYS } from './config-schema.js';

export type PlatformTarget = 'dev' | 'prod';

const PLATFORM_URLS: Record<PlatformTarget, string> = {
  dev: 'http://localhost:3006',
  prod: 'https://shufflewick.pub',
};

export function getPlatformUrl(target: PlatformTarget): string {
  return PLATFORM_URLS[target];
}

interface InitiateResponse {
  versionId: string;
  gameId: string;
  // The number the platform gave a @boardsmith/engine/stepped game's version; a platform from before #2071 sends none.
  version?: string;
  uploadUrl: string;
  uploadCode: string;
  publisherId: string;
}

export interface PublishError {
  kind: 'VERSION_EXISTS' | 'NO_ACCESS' | 'SCOPE_VIOLATION' | 'NETWORK' | 'SERVER';
  message: string;
  statusCode?: number;
}

function errorMessageFrom(body: Record<string, unknown>, fallback: string): string {
  for (const field of ['message', 'error_description', 'error', 'statusMessage']) {
    const value = body[field];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return fallback;
}

async function fetchOrNetworkError(
  url: string,
  init: RequestInit | undefined,
  describe: (detail: string) => string,
): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    throw { kind: 'NETWORK', message: describe(detail) } satisfies PublishError;
  }
}

type CodedRefusals = Record<string, PublishError['kind']>;

async function throwResponseError(
  res: Response,
  fallbackMessage: string,
  coded: CodedRefusals = {},
): Promise<never> {
  const body = await res.json().catch(() => ({})) as Record<string, unknown>;
  const data = body.data as { code?: string } | undefined;
  const message = errorMessageFrom(body, fallbackMessage);

  const kind = data?.code ? coded[`${res.status}:${data.code}`] : undefined;
  throw { kind: kind ?? 'SERVER', message, statusCode: res.status } satisfies PublishError;
}

// Only these keys reach the platform: mark a key x-convex-sink in boardsmith.schema.json to forward it; derived keys go after the spread.
function buildInitiateManifest(
  manifest: Record<string, unknown>,
  gameSlug: string,
): Record<string, unknown> {
  // !== undefined, not truthiness: a declared false must reach the platform, and an absent key stays absent rather than an explicit undefined.
  const forwarded: Record<string, unknown> = {};
  for (const key of [...CONVEX_SINK_KEYS, 'playerCount', 'gameOptions', 'seatOptions', 'world', 'bot', 'carry']) {
    if (manifest[key] !== undefined) forwarded[key] = manifest[key];
  }

  return {
    ...forwarded,
    // A @boardsmith/engine/stepped game carries its rules wire and no capability set; the platform reads the one to know it is new.
    ...(manifest.rulesWire === undefined ? { capabilities: manifest.capabilities } : { rulesWire: manifest.rulesWire }),
    displayName: manifest.displayName ?? manifest.name ?? gameSlug,
  };
}

// A @boardsmith/engine/stepped game sends no version, gameId or publisherId: the platform numbers it and finds it by publisher and slug (#2071).
export interface InitiateRequest {
  gameSlug: string;
  manifest: Record<string, unknown>;
  version?: string;
  gameId?: string;
  publisherSlug?: string;
  publisherId?: string;
  // Skipped the full verify: the platform shares it by link and never makes it a public game's version.
  preview?: true;
}

export async function initiatePublish(
  platformUrl: string,
  apiKey: string,
  { manifest, ...request }: InitiateRequest,
): Promise<InitiateResponse> {
  const url = `${platformUrl}/api/publish/initiate`;
  const res = await fetchOrNetworkError(
    url,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ...request, manifest: buildInitiateManifest(manifest, request.gameSlug) }),
    },
    (detail) => `Failed to connect to ${platformUrl}: ${detail}`,
  );

  if (!res.ok) {
    await throwResponseError(res, res.statusText, {
      '409:VERSION_EXISTS': 'VERSION_EXISTS',
      '403:NO_ACCESS': 'NO_ACCESS',
      '403:SCOPE_VIOLATION': 'SCOPE_VIOLATION',
    });
  }

  return res.json() as Promise<InitiateResponse>;
}

export interface SignedIn {
  key: string;
  publisher: { slug: string; name: string };
}

// RFC 6749's token request, with RFC 7636's verifier.
export async function redeemSignInCode(
  platformUrl: string,
  { code, codeVerifier, redirectUri }: { code: string; codeVerifier: string; redirectUri: string },
): Promise<SignedIn> {
  const res = await fetchOrNetworkError(
    `${platformUrl}/api/cli/token`,
    {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: 'boardsmith',
        code,
        code_verifier: codeVerifier,
        redirect_uri: redirectUri,
      }),
    },
    (detail) => `Failed to connect to ${platformUrl}: ${detail}`,
  );
  if (!res.ok) await throwResponseError(res, `Sign-in returned HTTP ${res.status}`);

  const body = await res.json().catch(() => null) as { access_token?: unknown; publisher?: { slug?: unknown; name?: unknown } } | null;
  const { access_token: key, publisher } = body ?? {};
  if (typeof key !== 'string' || typeof publisher?.slug !== 'string' || typeof publisher.name !== 'string') {
    throw { kind: 'SERVER', message: `${platformUrl} approved the sign-in but did not send a key.` } satisfies PublishError;
  }
  return { key, publisher: { slug: publisher.slug, name: publisher.name } };
}

export async function uploadBundle(
  uploadUrl: string,
  uploadCode: string,
  zip: Uint8Array,
): Promise<void> {
  const res = await fetchOrNetworkError(
    uploadUrl,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${uploadCode}`,
        'Content-Type': 'application/zip',
      },
      body: zip as unknown as BodyInit,
    },
    (detail) => `Upload failed: ${detail}`,
  );

  if (!res.ok) await throwResponseError(res, `Upload returned HTTP ${res.status}`);
}

interface PublishedGame {
  gameUrl: string;
  // The platform's own sentence. One from before ShufflewickPub #1168 sends none.
  whoCanOpen?: string;
}

export async function completePublish(
  platformUrl: string,
  apiKey: string,
  versionId: string,
): Promise<PublishedGame> {
  const url = `${platformUrl}/api/publish/complete`;
  const res = await fetchOrNetworkError(
    url,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ versionId }),
    },
    (detail) => `Complete failed: ${detail}`,
  );

  if (!res.ok) await throwResponseError(res, `Complete returned HTTP ${res.status}`);

  return res.json() as Promise<PublishedGame>;
}

export async function checkVersionAvailable(
  platformUrl: string,
  apiKey: string,
  gameIdOrSlug: string,
  version: string,
): Promise<void> {
  const url = `${platformUrl}/api/publish/check-version`;
  const res = await fetchOrNetworkError(
    url,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ gameIdOrSlug, version }),
    },
    (detail) => detail,
  );

  if (!res.ok) await throwResponseError(res, res.statusText, { '409:VERSION_EXISTS': 'VERSION_EXISTS' });
}

export interface TaxonomyAudience {
  value: string;
  label: string;
  helperText: string;
  litmus: string;
}

export async function fetchTaxonomy(platformUrl: string): Promise<{ audiences: TaxonomyAudience[] }> {
  const url = `${platformUrl}/api/taxonomy`;
  const res = await fetchOrNetworkError(
    url,
    undefined,
    (detail) => `Failed to fetch taxonomy from ${url}: ${detail}`,
  );

  if (!res.ok) await throwResponseError(res, `Taxonomy endpoint returned HTTP ${res.status}`);

  const body = await res.json().catch(() => null) as { audiences?: unknown } | null;
  if (!body || !Array.isArray(body.audiences)) {
    throw {
      kind: 'SERVER',
      message: `Taxonomy endpoint at ${url} returned an unexpected response (no "audiences" list). The platform may be misconfigured or the URL may be wrong.`,
      statusCode: res.status,
    } satisfies PublishError;
  }
  return { audiences: body.audiences as TaxonomyAudience[] };
}

export function isPublishError(err: unknown): err is PublishError {
  return typeof err === 'object' && err !== null && 'kind' in err && 'message' in err;
}

export async function abortPublish(
  platformUrl: string,
  apiKey: string,
  versionId: string,
): Promise<void> {
  const res = await fetch(`${platformUrl}/api/publish/abort`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ versionId }),
  });
  if (!res.ok) await throwResponseError(res, `Abort returned HTTP ${res.status}`);
}
