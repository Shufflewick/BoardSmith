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

// Read off x-convex-sink so publish forwards exactly this set; hand-kept lists silently dropped keys.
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

const ALLOWED_PATHS_KEYS: readonly string[] = keysOf(rootSchema.properties.paths);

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

export const GAME_BACKENDS = ['table', 'world', 'realtime'] as const;

const ELEMENT_TREE_KEYS = ['gameOptions', 'defaultTimePerTurn', 'maxWatchSeconds', 'idleAction', 'roundDeadline'];

const RETIRED_KEY_MESSAGES: Readonly<Record<string, string>> = {
  ...Object.fromEntries(ELEMENT_TREE_KEYS.map((key) => [
    key,
    `Unknown key '${key}': only the deleted element-tree engine read it (docs/migration-guide.md says what replaces it). `
    + 'Remove this key from boardsmith.json.',
  ])),
  playerOptions:
    "Unknown key 'playerOptions': a table game declares the options each seat chooses as `seatOptions` in `rules.game`, "
    + 'in src/rules/index.ts. Remove this key from boardsmith.json.',
  ui:
    "Unknown key 'ui': a game's page comes from what src/ui/index.ts gives defineUi, "
    + 'not boardsmith.json. Remove this key from boardsmith.json.',
  scoreboard:
    "Unknown key 'scoreboard': nothing in BoardSmith or the platform ever read it. "
    + 'Remove this key from boardsmith.json.',
  playerCount:
    "Unknown key 'playerCount': the rules hold the player count. A table game declares `players` and a world or "
    + 'real-time game declares `seats`, in src/rules/index.ts. Remove this key from boardsmith.json.',
  world:
    "Unknown key 'world': a project says it is a persistent world with \"backend\": \"world\", and declares "
    + 'the world in src/rules/index.ts with `worldRulesFor(schema).world({ ... })`. Remove this key from boardsmith.json.',
  bot:
    "Unknown key 'bot': whether a seat may be played by a bot comes from your game's rules, so a manifest "
    + 'can never claim a bot the bundle does not ship. Remove this key from boardsmith.json.',
  persistence:
    "Unknown key 'persistence': whether state survives a sitting comes from your game's rules. "
    + 'Remove this key from boardsmith.json.',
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

export function paletteBackendProblem(config: Record<string, unknown>): string | undefined {
  if (config.backend === 'table' || config.colorPalette === undefined) return undefined;
  return 'boardsmith.json "colorPalette" is for a table game, whose lobby lets each player choose a seat colour; '
    + `a ${config.backend === 'world' ? 'world' : 'real-time game'} has no such choice. Remove it from boardsmith.json.`;
}

export function unknownKeyMessages(config: Record<string, unknown>): string[] {
  const topLevel = findUnknownKeys(config).map(({ key, suggestion }) =>
    Object.hasOwn(RETIRED_KEY_MESSAGES, key)
      ? RETIRED_KEY_MESSAGES[key]
      : suggestion
        ? `Unknown key '${key}' — did you mean '${suggestion}'?`
        : `Unknown key '${key}' — not a recognized boardsmith.json field.`,
  );
  return [...topLevel, ...unknownPathsMessages(config.paths)];
}

function unknownPathsMessages(paths: unknown): string[] {
  if (typeof paths !== 'object' || paths === null) return [];
  return blockKeyMessages(paths as Record<string, unknown>, 'paths', ALLOWED_PATHS_KEYS, {
    ui: "Unknown key 'ui' in \"paths\": a game's page comes from what src/ui/index.ts gives defineUi. Remove it from boardsmith.json.",
  });
}

export function blockKeyMessages(
  block: Record<string, unknown>,
  path: string,
  allowed: readonly string[],
  retired: Readonly<Record<string, string>> = {},
): string[] {
  return findUnknownKeysIn(block, allowed).map(({ key, suggestion }) => {
    if (Object.hasOwn(retired, key)) return retired[key];
    return suggestion
      ? `Unknown key '${key}' in "${path}" — did you mean '${suggestion}'?`
      : `Unknown key '${key}' in "${path}" — not a recognized field of "${path}".`;
  });
}
