import { describe, it, expect, vi, afterEach } from 'vitest';
import { uploadBundle, initiatePublish, completePublish, abortPublish, fetchTaxonomy, isPublishError } from './publish-api.js';
import type { PublishError } from './publish-api.js';
import { ALLOWED_TOP_LEVEL_KEYS, CONVEX_SINK_KEYS } from './config-schema.js';

function mockFetchResponse(status: number, body: unknown): void {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
    new Response(JSON.stringify(body), { status }),
  ));
}

async function captureError(promise: Promise<unknown>): Promise<PublishError> {
  try {
    await promise;
  } catch (err) {
    if (isPublishError(err)) return err;
    throw err;
  }
  throw new Error('expected the call to reject');
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('uploadBundle error reporting', () => {
  const upload = () => uploadBundle('https://games.example/upload', 'code', new Uint8Array([1]));

  it('surfaces the games worker { error } body verbatim', async () => {
    const workerMessage =
      'This bundle was built against engine revision 120, below the platform minimum of 129. '
      + 'Rebuild and republish with the current BoardSmith CLI.';
    mockFetchResponse(400, { error: workerMessage });

    const err = await captureError(upload());
    expect(err.kind).toBe('SERVER');
    expect(err.statusCode).toBe(400);
    expect(err.message).toBe(workerMessage);
  });

  it('surfaces h3-style { statusMessage } bodies', async () => {
    mockFetchResponse(413, { statusMessage: 'Bundle exceeds size limit' });

    const err = await captureError(upload());
    expect(err.message).toBe('Bundle exceeds size limit');
  });

  it('prefers message over error over statusMessage (statusMessage is often just the HTTP reason phrase)', async () => {
    mockFetchResponse(400, { statusMessage: 'Server Error', message: 'first', error: 'second' });

    const err = await captureError(upload());
    expect(err.message).toBe('first');
  });

  it('falls back to the HTTP status when the body has no known message field', async () => {
    mockFetchResponse(500, { detail: 'unrecognized shape' });

    const err = await captureError(upload());
    expect(err.message).toBe('Upload returned HTTP 500');
  });

  it('falls back to the HTTP status when the body is not JSON', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response('<html>Bad Gateway</html>', { status: 502 }),
    ));

    const err = await captureError(upload());
    expect(err.message).toBe('Upload returned HTTP 502');
  });

  it('ignores non-string message fields instead of throwing them as messages', async () => {
    mockFetchResponse(400, { error: { code: 'NESTED' } });

    const err = await captureError(upload());
    expect(err.message).toBe('Upload returned HTTP 400');
  });
});

describe('initiatePublish error reporting', () => {
  it('surfaces an { error } body from a non-h3 responder', async () => {
    mockFetchResponse(400, { error: 'manifest rejected' });

    const err = await captureError(
      initiatePublish('https://platform.example', 'key', { gameSlug: 'slug', version: '1.0.0', manifest: {} }),
    );
    expect(err.kind).toBe('SERVER');
    expect(err.message).toBe('manifest rejected');
  });

  it('maps a 403 NO_ACCESS body to the NO_ACCESS kind with the server message', async () => {
    mockFetchResponse(403, {
      statusMessage: 'No develop access',
      data: { code: 'NO_ACCESS' },
    });

    const err = await captureError(
      initiatePublish('https://platform.example', 'key', { gameSlug: 'slug', version: '1.0.0', manifest: {} }),
    );
    expect(err.kind).toBe('NO_ACCESS');
    expect(err.statusCode).toBe(403);
    expect(err.message).toBe('No develop access');
  });

  it('maps a 403 SCOPE_VIOLATION body to the SCOPE_VIOLATION kind', async () => {
    mockFetchResponse(403, {
      statusMessage: 'Key scoped elsewhere',
      data: { code: 'SCOPE_VIOLATION' },
    });

    const err = await captureError(
      initiatePublish('https://platform.example', 'key', { gameSlug: 'slug', version: '1.0.0', manifest: {} }),
    );
    expect(err.kind).toBe('SCOPE_VIOLATION');
    expect(err.statusCode).toBe(403);
    expect(err.message).toBe('Key scoped elsewhere');
  });

  it('#707: reports a 409 SLUG_TAKEN body as a plain SERVER error, since the platform no longer sends it', async () => {
    mockFetchResponse(409, {
      message: 'Game slug belongs to another publisher.',
      data: { code: 'SLUG_TAKEN' },
    });

    const err = await captureError(
      initiatePublish('https://platform.example', 'key', { gameSlug: 'slug', version: '1.0.0', manifest: {} }),
    );
    expect(err.kind).toBe('SERVER');
    expect(err.statusCode).toBe(409);
    expect(err.message).toBe('Game slug belongs to another publisher.');
  });

  it('gives a 401 in the platform\'s own words (#2237)', async () => {
    mockFetchResponse(401, { statusMessage: 'Unauthorized', message: 'Invalid or revoked API key' });

    const err = await captureError(
      initiatePublish('https://platform.example', 'key', { gameSlug: 'slug', version: '1.0.0', manifest: {} }),
    );
    expect(err.kind).toBe('SERVER');
    expect(err.statusCode).toBe(401);
    expect(err.message).toBe('Invalid or revoked API key');
  });

  it('threads publisherSlug and publisherId into the request body and returns resolved publisherId', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          versionId: 'v1',
          gameId: 'g1',
          uploadUrl: 'https://up',
          uploadCode: 'code',
          publisherId: 'pub-resolved',
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await initiatePublish(
      'https://platform.example', 'key',
      { gameSlug: 'slug', version: '1.0.0', manifest: {}, gameId: 'game-id', publisherSlug: 'my-publisher', publisherId: 'pub-id' },
    );

    expect(result.publisherId).toBe('pub-resolved');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body.publisherSlug).toBe('my-publisher');
    expect(body.publisherId).toBe('pub-id');
    expect(body.gameId).toBe('game-id');
  });
});

describe('initiatePublish manifest payload', () => {
  // Goes through the transport: the bug was a key present everywhere except in the bytes sent.
  async function sentManifest(manifest: Record<string, unknown>): Promise<Record<string, unknown>> {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          versionId: 'v1', gameId: 'g1', uploadUrl: 'https://up', uploadCode: 'code', publisherId: 'p1',
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await initiatePublish('https://platform.example', 'key', { gameSlug: 'slug', version: '1.0.0', manifest });

    return JSON.parse(fetchMock.mock.calls[0][1].body as string).manifest;
  }

  it('threads the taxonomy fields into the manifest body (seed/sync contract)', async () => {
    const body = { manifest: await sentManifest({
      playerCount: { min: 2, max: 4 },
      displayName: 'Fixture',
      description: 'desc',
      audience: 'casual',
      tags: ['abstract'],
      playtime: { min: 15, max: 30 },
      cooperative: false,
      complexity: 2,
    }) };

    expect(body.manifest.audience).toBe('casual');
    expect(body.manifest.tags).toEqual(['abstract']);
    expect(body.manifest.playtime).toEqual({ min: 15, max: 30 });
    expect(body.manifest.cooperative).toBe(false);
    expect(body.manifest.complexity).toBe(2);
    expect(body.manifest.playerCount).toEqual({ min: 2, max: 4 });
  });

  it('threads the resolved capability set through to the initiate body', async () => {
    const capabilities = {
      table: true,
      world: false,
      undo: true,
      spectators: true,
      bots: false,
      crossSessionState: true,
    };
    expect((await sentManifest({ displayName: 'Fixture', capabilities })).capabilities)
      .toEqual(capabilities);
  });

  it('carries every false in the set through as false', async () => {
    const capabilities = {
      table: false, world: true, undo: false, spectators: false,
      bots: false, crossSessionState: true,
    };
    const sent = await sentManifest({ displayName: 'Fixture', capabilities });
    expect(sent.capabilities).toEqual(capabilities);
  });

  it("marks a @boardsmith/engine/stepped game's version with its rules wire, and sends no capability set it does not have", async () => {
    const sent = await sentManifest({ displayName: 'Fixture', backend: 'table', rulesWire: 1 });
    expect(sent.rulesWire).toBe(1);
    expect(sent).not.toHaveProperty('capabilities');
  });

  it("sends a @boardsmith/engine/stepped game's bot, which the lobby needs to offer bot seats, and omits it for a game with none (#2077)", async () => {
    expect((await sentManifest({ displayName: 'Fixture', backend: 'table', rulesWire: 4, bot: true })).bot).toBe(true);
    expect(await sentManifest({ displayName: 'Fixture', backend: 'table', rulesWire: 4 })).not.toHaveProperty('bot');
  });

  it("sends that a @boardsmith/engine/stepped game is a campaign, which the host needs to store what each sitting carries, and omits it for one that is not (#2091)", async () => {
    expect((await sentManifest({ displayName: 'Fixture', backend: 'table', rulesWire: 8, carry: true })).carry).toBe(true);
    expect(await sentManifest({ displayName: 'Fixture', backend: 'table', rulesWire: 8 })).not.toHaveProperty('carry');
  });

  it("sends a @boardsmith/engine/stepped game's options, which the lobby offers its players, and omits them for a game with none", async () => {
    const gameOptions = [{ id: 'target', kind: 'number', label: 'Points to win', min: 5, max: 21, default: 11 }];
    expect((await sentManifest({ displayName: 'Fixture', backend: 'table', rulesWire: 9, gameOptions })).gameOptions).toEqual(gameOptions);
    expect(await sentManifest({ displayName: 'Fixture', backend: 'table', rulesWire: 9 })).not.toHaveProperty('gameOptions');
  });

  it("sends a @boardsmith/engine/stepped game's seat options, which the lobby offers each seat, and omits them for a game with none (#2190)", async () => {
    const seatOptions = [{ id: 'faction', type: 'select', label: 'Faction', exclusive: true, choices: [{ value: 'red', label: 'Red' }] }];
    expect((await sentManifest({ displayName: 'Fixture', backend: 'table', rulesWire: 13, seatOptions })).seatOptions).toEqual(seatOptions);
    expect(await sentManifest({ displayName: 'Fixture', backend: 'table', rulesWire: 13 })).not.toHaveProperty('seatOptions');
  });

  it('threads the derived backend through beside the set', async () => {
    expect((await sentManifest({ displayName: 'Fixture', backend: 'world' })).backend)
      .toBe('world');
  });

  it('threads a derived world block through, and omits it for a table', async () => {
    const world = { maxPlayers: 40, ui: true };
    expect((await sentManifest({ displayName: 'Fixture', world })).world).toEqual(world);
    expect(await sentManifest({ displayName: 'Fixture' })).not.toHaveProperty('world');
  });

  it('omits playerCount entirely for a world-only bundle', async () => {
    const sent = await sentManifest({ displayName: 'Fixture', backend: 'world' });
    expect(sent).not.toHaveProperty('playerCount');
  });

  it('forwards every key the schema marks x-convex-sink, all the way to the wire', async () => {
    const declared = Object.fromEntries(CONVEX_SINK_KEYS.map((key) => [key, { probe: key }]));

    const sent = await sentManifest(declared);

    expect(CONVEX_SINK_KEYS.filter((key) => sent[key] === undefined)).toEqual([]);
  });

  it('forwards nothing the schema does not mark', async () => {
    const unmarked = ALLOWED_TOP_LEVEL_KEYS.filter((key) => !CONVEX_SINK_KEYS.includes(key));
    const declared = Object.fromEntries(unmarked.map((key) => [key, { probe: key }]));

    const sent = await sentManifest({ ...declared, displayName: 'Fixture' });

    expect(unmarked.filter((key) => sent[key] !== undefined)).toEqual([]);
  });
});

describe('fetchTaxonomy', () => {
  it('GETs {platformUrl}/api/taxonomy and returns the audience list', async () => {
    const audiences = [
      { value: 'casual', label: 'Casual', helperText: 'h', litmus: 'l' },
    ];
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ audiences }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchTaxonomy('https://platform.example');

    expect(fetchMock.mock.calls[0][0]).toBe('https://platform.example/api/taxonomy');
    expect(result.audiences).toEqual(audiences);
  });

  it('throws a NETWORK error naming the URL when the fetch itself fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('ECONNREFUSED')));

    const err = await captureError(fetchTaxonomy('https://platform.example'));
    expect(err.kind).toBe('NETWORK');
    expect(err.message).toContain('https://platform.example/api/taxonomy');
    expect(err.message).toContain('ECONNREFUSED');
  });

  it('throws a SERVER error with the status when the endpoint responds non-OK', async () => {
    mockFetchResponse(500, { statusMessage: 'boom' });

    const err = await captureError(fetchTaxonomy('https://platform.example'));
    expect(err.kind).toBe('SERVER');
    expect(err.statusCode).toBe(500);
    expect(err.message).toBe('boom');
  });

  it('throws a SERVER error when a 200 body has no "audiences" array', async () => {
    mockFetchResponse(200, {});

    const err = await captureError(fetchTaxonomy('https://platform.example'));
    expect(err.kind).toBe('SERVER');
    expect(err.message).toContain('no "audiences" list');
    expect(err.message).toContain('https://platform.example/api/taxonomy');
  });

  it('throws a SERVER error when a 200 body is not valid JSON', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response('<html>proxy page</html>', { status: 200 }),
    ));

    const err = await captureError(fetchTaxonomy('https://platform.example'));
    expect(err.kind).toBe('SERVER');
    expect(err.message).toContain('no "audiences" list');
  });
});

describe('completePublish error reporting', () => {
  it('surfaces an { error } body from a non-h3 responder', async () => {
    mockFetchResponse(400, { error: 'version not uploaded' });

    const err = await captureError(
      completePublish('https://platform.example', 'key', 'version-id'),
    );
    expect(err.kind).toBe('SERVER');
    expect(err.message).toBe('version not uploaded');
  });
});

describe('abortPublish error reporting', () => {
  it.each([
    [401, { message: 'Invalid API key' }, 'Invalid API key'],
    [500, { error: 'database down' }, 'database down'],
  ])('rejects on HTTP %i with the server message', async (status, body, message) => {
    mockFetchResponse(status, body);

    const err = await captureError(abortPublish('https://platform.example', 'key', 'version-id'));
    expect(err.kind).toBe('SERVER');
    expect(err.statusCode).toBe(status);
    expect(err.message).toBe(message);
  });
});
