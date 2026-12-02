import schema from './boardsmith.schema.json';

interface ObjectSchema {
  properties: Record<string, unknown>;
}

interface SinkAnnotatedProperty {
  'x-convex-sink'?: boolean;
}

interface AssetAnnotatedProperty {
  'x-asset-path'?: boolean;
}

function keysOf(block: unknown): readonly string[] {
  return Object.freeze(Object.keys((block as ObjectSchema).properties));
}

const rootSchema = schema as unknown as ObjectSchema & {
  definitions: Record<string, unknown>;
};

export const ALLOWED_TOP_LEVEL_KEYS: readonly string[] = keysOf(rootSchema);

// Read off x-convex-sink so publish forwards exactly this set; hand-kept lists silently dropped asyncPlay and roundDeadline.
export const CONVEX_SINK_KEYS: readonly string[] = Object.freeze(
  Object.entries((schema as unknown as ObjectSchema).properties)
    .filter(([, property]) => (property as SinkAnnotatedProperty)['x-convex-sink'] === true)
    .map(([key]) => key),
);

export const ASSET_PATH_KEYS: readonly string[] = Object.freeze(
  Object.entries((schema as unknown as ObjectSchema).properties)
    .filter(([, property]) => (property as AssetAnnotatedProperty)['x-asset-path'] === true)
    .map(([key]) => key),
);

export const ALLOWED_ROUND_DEADLINE_KEYS: readonly string[] = keysOf(
  rootSchema.properties.roundDeadline,
);

export const ALLOWED_NAMED_ACTION_KEYS: readonly string[] = keysOf(
  rootSchema.definitions.namedAction,
);

export const ALLOWED_PLATFORM_KEYS: readonly string[] = keysOf(rootSchema.properties.platforms);

export const ALLOWED_PLATFORM_ID_KEYS: readonly string[] = keysOf(rootSchema.definitions.platformIds);

const SUGGESTION_THRESHOLD = 3;

// Hand-rolled rather than a dependency; key names are short, so O(m*n) is fine.
function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  const prev = new Array<number>(n + 1);
  const curr = new Array<number>(n + 1);

  for (let j = 0; j <= n; j++) prev[j] = j;

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + cost,
      );
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j];
  }

  return prev[n];
}

export function suggestKey(
  unknown: string,
  candidates: readonly string[] = ALLOWED_TOP_LEVEL_KEYS,
): string | undefined {
  let best: string | undefined;
  let bestDistance = Infinity;

  for (const key of candidates) {
    const distance = levenshtein(unknown, key);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = key;
    }
  }

  return best !== undefined && bestDistance <= SUGGESTION_THRESHOLD ? best : undefined;
}

interface UnknownKeyResult {
  key: string;
  suggestion?: string;
}

export function findUnknownKeys(config: Record<string, unknown>): UnknownKeyResult[] {
  return findUnknownKeysIn(config, ALLOWED_TOP_LEVEL_KEYS);
}

export function findUnknownKeysIn(
  block: Record<string, unknown>,
  allowed: readonly string[],
): UnknownKeyResult[] {
  const allowedSet = new Set(allowed);
  const results: UnknownKeyResult[] = [];

  for (const key of Object.keys(block)) {
    if (allowedSet.has(key)) continue;
    const suggestion = suggestKey(key, allowed);
    results.push(suggestion ? { key, suggestion } : { key });
  }

  return results;
}

export function topLevelIdMessage(key: 'gameId' | 'publisherId'): string {
  return (
    `Unknown key '${key}' — each publishing platform keeps its own ids, because dev and prod are separate ` +
    'deployments. Move it under "platforms.dev" or "platforms.prod", whichever platform gave it, e.g. ' +
    '"platforms": { "prod": { "gameId": "...", "publisherId": "..." } }. If you are not sure which platform it ' +
    'belongs to, delete it and publish again with --publisher <slug>; the platform finds the game by its slug.'
  );
}

const RETIRED_KEY_MESSAGES: Readonly<Record<string, string>> = {
  ui:
    "Unknown key 'ui' — a game's UIs are declared in src/ui/uis.ts (defineGameUIs), "
    + 'which is the single source of truth for which boards exist and which one ships. '
    + 'Remove this key from boardsmith.json.',
  scoreboard:
    "Unknown key 'scoreboard': nothing in BoardSmith or the platform ever read it. "
    + 'Remove this key from boardsmith.json.',
  playerCount:
    "Unknown key 'playerCount' — player count is now derived from your gameDefinition (compiled rules), remove this key from boardsmith.json.",
  world:
    "Unknown key 'world' — a project says it is a persistent world with \"backend\": \"world\", "
    + 'and everything else about the world is declared in your gameDefinition\'s `world` block '
    + '(compiled rules): `maxPlayers`, the number the runtime actually enforces, and '
    + '`stateVersion`, your statement about what this version makes of a live world\'s stored '
    + 'state. The manifest\'s copies of both are derived from it at build. Remove this key from '
    + 'boardsmith.json.',
  bot:
    "Unknown key 'bot' — whether a seat may be played by a bot is DERIVED from your "
    + 'gameDefinition\'s `bot` block (compiled rules) and published as `capabilities.bots`, so a '
    + 'manifest can no longer claim a bot the bundle does not ship. It is a table capability: a '
    + 'world backend has no bots. Remove this key from boardsmith.json.',
  persistence:
    "Unknown key 'persistence' — whether state survives a sitting is DERIVED from your "
    + 'gameDefinition\'s `persistence` (compiled rules), which is what `boardsmith dev` already '
    + 'read, and published as `capabilities.crossSessionState`. Remove this key from '
    + 'boardsmith.json.',
  categories:
    "Unknown key 'categories' — replaced by 'audience' (a single string: who the game is for). Genre/theme/mechanism labels belong in 'tags'.",
  estimatedDuration:
    "Unknown key 'estimatedDuration' — replaced by 'playtime': { \"min\": <minutes>, \"max\": <minutes> }.",
  asyncPlay:
    "Unknown key 'asyncPlay': every game may now be played with long gaps between moves, and "
    + 'the host sets the time each turn allows. Remove this key from boardsmith.json.',
  joinInProgress:
    "Unknown key 'joinInProgress': whether a player may join a session already underway is now "
    + "the host's decision, not the rules'. Remove this key from boardsmith.json.",
  gameId: topLevelIdMessage('gameId'),
  publisherId: topLevelIdMessage('publisherId'),
};

export function unknownKeyMessages(config: Record<string, unknown>): string[] {
  return findUnknownKeys(config).map(({ key, suggestion }) =>
    Object.hasOwn(RETIRED_KEY_MESSAGES, key)
      ? RETIRED_KEY_MESSAGES[key]
      : suggestion
        ? `Unknown key '${key}' — did you mean '${suggestion}'?`
        : `Unknown key '${key}' — not a recognized boardsmith.json field.`,
  );
}
