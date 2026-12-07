import { createHash } from 'node:crypto';

import formatFixtureGolden from './format-fixture.json' with { type: 'json' };

const FORMAT_FIXTURE_GOLDEN = formatFixtureGolden as unknown as FormatFixture;

// Key order is not part of the contract; sorting keeps an innocuous reorder from moving the hash.
export function canonicalize(value: unknown): string {
  return JSON.stringify(sortDeep(value));
}

function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Map || value instanceof Set) {
    throw new Error(
      `canonicalize was given a ${value.constructor.name}, which JSON renders as {} whatever it holds. ` +
        'Convert it to a plain object or array before fingerprinting it.',
    );
  }
  if (typeof (value as { toJSON?: unknown }).toJSON === 'function') {
    return sortDeep((value as { toJSON(): unknown }).toJSON());
  }

  const source = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(source).sort()) {
    sorted[key] = sortDeep(source[key]);
  }
  return sorted;
}

function sha256(input: string): string {
  return createHash('sha256').update(input).digest('hex').slice(0, 16);
}

function assertCovers(
  what: string,
  covers: readonly (readonly [string, boolean])[],
  consequence: string,
): void {
  const missing = covers.filter(([, held]) => !held).map(([label]) => label);
  if (missing.length === 0) return;

  throw new Error(
    `The engine-contract fixture is no longer exercising ${what} (missing: ${missing.join(', ')}).\n`
    + `${consequence}\n`
    + 'Fix the fixture in src/contract/fingerprint.ts rather than removing this check.',
  );
}

function throughStorage(json: unknown): unknown {
  return JSON.parse(JSON.stringify(json));
}

// A round trip over committed bytes, not a hash of output: a writer-only hash missed r46 refusing bytes r44 wrote.

interface FormatFixturePartition {
  readonly parentId: number;
  readonly json: unknown;
}

// Regenerate only for a deliberate format break: it makes every world holding the old bytes unreadable.
interface FormatFixture {
  // Recorded with the corpus because the bytes are readable only with the key that wrote them.
  readonly elementIdKey: string;
  readonly nextElementId: number;
  readonly partitions: Readonly<Record<string, FormatFixturePartition>>;
}

const FORMAT_FIXTURE_SEATS = 3;
// Fixed so a regeneration that changed nothing else writes the same bytes.
const FORMAT_FIXTURE_ELEMENT_ID_KEY = '0f0e0d0c0b0a090807060504';
const FORMAT_FIXTURE_LEDGER = 'ledger';
const FORMAT_FIXTURE_VAULT = 'vault';

// Vault first: the ledger holds a reference into it, so it has to exist.
const FORMAT_FIXTURE_ORDER: readonly string[] = [FORMAT_FIXTURE_VAULT, FORMAT_FIXTURE_LEDGER];

async function formatFixtureWorld(options: {
  elementIdKey: string;
  nextElementId: number;
  store: { read(name: string): Promise<FormatFixturePartition | undefined>; forget(): void };
}): Promise<any> {
  const engineModule = await import('../engine/index.js');
  const { BoardSmithWorldEngine } = await import('../world/index.js');
  const { Game, Player, Space, Piece } = engineModule;

  class FormatFixturePlayer extends Player<any, any> {}

  class FormatFixtureCoin extends Piece<any> {
    denomination = 0;
  }

  class FormatFixtureChest extends Space<any> {
    sealed = false;
  }

  class FormatFixtureVault extends Space<any> {
    depth = 0;
  }

  class FormatFixtureLedger extends Space<any> {
    owner: any = undefined;
    reserve: any = undefined;
    tallies: Map<string, number> = new Map();
    marks: Set<string> = new Set();
    terrain: Uint8Array = new Uint8Array();
    audit: unknown[] = [];
    header: Record<string, unknown> = {};
  }

  class FormatFixtureWorld extends Game<any, any> {
    static PlayerClass = FormatFixturePlayer;

    constructor(gameOptions: any) {
      super(gameOptions);
      // Registered in the class constructor: world mode has no handler re-bind on adoption, so a grafted element's needs must come from its own class.
      this.registerElements([
        FormatFixtureCoin,
        FormatFixtureChest,
        FormatFixtureVault,
        FormatFixtureLedger,
      ]);
    }
  }

  const game = new FormatFixtureWorld({
    playerCount: FORMAT_FIXTURE_SEATS,
    seed: 'engine-contract-format-fixture',
    worldMode: true,
    elementIdKey: options.elementIdKey,
  });

  const build = (built: any, name: string): any => {
    if (name === FORMAT_FIXTURE_VAULT) {
      const vault = built.create(FormatFixtureVault, 'vault', { depth: 2 });
      const strongbox = vault.create(FormatFixtureChest, 'strongbox', { sealed: true });
      strongbox.contentsHidden();
      const ingot = strongbox.create(FormatFixtureCoin, 'ingot', { denomination: 50 });
      ingot.showOnlyTo(1);
      const purse = vault.create(FormatFixtureChest, 'purse', { sealed: false });
      purse.contentsCountOnly();
      for (const denomination of [5, 10]) purse.create(FormatFixtureCoin, `coin-${denomination}`, { denomination });
      purse.shuffle();
      return vault;
    }
    if (name === FORMAT_FIXTURE_LEDGER) {
      const ledger = built.create(FormatFixtureLedger, 'ledger');
      ledger.owner = built.players[0];
      ledger.reserve = built.first(FormatFixtureCoin, 'ingot');
      ledger.tallies = new Map([
        ['grain', 12],
        ['timber', 7],
      ]);
      ledger.marks = new Set(['sealed', 'audited']);
      ledger.terrain = new Uint8Array([0, 1, 2, 253, 254, 255]);
      ledger.audit = [1, 'two', null, true, [3, 4], { note: 'nested' }];
      ledger.header = { season: 3, deep: { deeper: [5, { deepest: true }] } };
      const page = ledger.create(FormatFixtureChest, 'page-1', { sealed: false });
      page.create(FormatFixtureCoin, 'penny', { denomination: 1 });
      return ledger;
    }
    return undefined;
  };

  return new BoardSmithWorldEngine({
    game,
    seats: new Map<string, number>(
      Array.from({ length: FORMAT_FIXTURE_SEATS }, (_unused, index) => [
        `p${index + 1}`,
        index + 1,
      ]),
    ),
    store: options.store,
    actions: [],
    view: () => FORMAT_FIXTURE_ORDER,
    createPartition: build,
    nextElementId: options.nextElementId,
  });
}

const EMPTY_FORMAT_STORE = {
  async read(): Promise<FormatFixturePartition | undefined> {
    return undefined;
  },
  forget(): void {},
};

// Ids start at WORLD_PARTITION_ID_FLOOR so the corpus does not depend on how many seats the fixture's construction spent.
export async function buildFormatFixture(): Promise<FormatFixture> {
  const { WORLD_PARTITION_ID_FLOOR } = (await import('../engine/index.js')) as any;
  const engine = await formatFixtureWorld({
    elementIdKey: FORMAT_FIXTURE_ELEMENT_ID_KEY,
    nextElementId: WORLD_PARTITION_ID_FLOOR,
    store: EMPTY_FORMAT_STORE,
  });

  const partitions: Record<string, FormatFixturePartition> = {};
  for (const name of FORMAT_FIXTURE_ORDER) {
    const created = engine.createPartition(name) as FormatFixturePartition | undefined;
    if (created === undefined) {
      throw new Error(
        `The format fixture's builder answered nothing for partition "${name}". Every name in `
        + 'FORMAT_FIXTURE_ORDER must be built by the hook in formatFixtureWorld.',
      );
    }
    partitions[name] = { parentId: created.parentId, json: throughStorage(created.json) };
  }

  return { elementIdKey: FORMAT_FIXTURE_ELEMENT_ID_KEY, nextElementId: engine.nextElementId(), partitions };
}

async function reserializeFormatFixture(
  golden: FormatFixture,
  names: readonly string[],
): Promise<{ nextElementId: number; partitions: Record<string, unknown> }> {
  const engine = await formatFixtureWorld({
    elementIdKey: golden.elementIdKey,
    nextElementId: golden.nextElementId,
    store: {
      async read(name: string) {
        return golden.partitions[name];
      },
      forget(): void {},
    },
  });

  await engine.hydrate(names);
  const written = (await engine.serializePartitions(names)) as Record<string, string>;
  const partitions: Record<string, unknown> = {};
  for (const name of names) partitions[name] = JSON.parse(written[name] as string);
  return { nextElementId: engine.nextElementId(), partitions };
}

function assertCoversFormat(what: string, bytes: unknown): void {
  const text = JSON.stringify(bytes) ?? '';
  assertCovers(
    `${what} of a world's stored bytes`,
    [
      ['a player reference (__playerRef)', text.includes('"__playerRef"')],
      ['a cross-partition element reference (__elementId)', text.includes('"__elementId"')],
      ['a Map (__map)', text.includes('"__map"')],
      ['a Set (__set)', text.includes('"__set"')],
      ['a typed array (__typedArray)', text.includes('"__typedArray"')],
      ['explicit element visibility', text.includes('"visibility"')],
      ['explicit zone visibility', text.includes('"zoneVisibility"')],
      ['a named element', text.includes('"name"')],
      ['nested children', text.includes('"children"')],
      [
        "ids above the world's construction floor",
        /"id":\s*1\d{6}/.test(text),
      ],
    ],
    'formatHash would go on moving for other reasons while saying nothing about the encoding '
    + 'that fell out -- and two engines that disagree about it would then be declared the same '
    + "format, which is a licence to move a live world's bytes onto a bundle that misreads them.",
  );
}

export async function computeFormatHash(): Promise<string> {
  const golden = FORMAT_FIXTURE_GOLDEN;
  assertCoversFormat('the committed corpus', golden);

  const fresh = await buildFormatFixture();
  assertCoversFormat('what the engine writes today', fresh);
  // Not in the committed corpus, which predates it: an older reader drops it, so it must move this hash (#715).
  assertCovers(
    "what the engine writes today of a world's stored bytes",
    [['a placeholder token (placeholderToken)', JSON.stringify(fresh).includes('"placeholderToken"')]],
    'formatHash would not tell a runner that drops placeholder tokens from one that keeps them.',
  );

  const read = async (names: readonly string[]): Promise<unknown> => {
    try {
      return await reserializeFormatFixture(golden, names);
    } catch (error) {
      throw new Error(
        'THIS ENGINE CAN NO LONGER READ THE COMMITTED WORLD FORMAT FIXTURE '
        + `(${names.join(', ')}): ${error instanceof Error ? error.message : String(error)}\n\n`
        + 'src/contract/format-fixture.json holds partition bytes this engine once wrote, and a '
        + 'reader that refuses them refuses every live world written under them. On '
        + 'ShufflewickPub such a world cannot move onto a bundle built with this engine, because '
        + 'nothing in it can read the world.\n\n'
        + 'If the break is deliberate and that cost is accepted:\n'
        + '  boardsmith contract --regenerate-format\n'
        + '  boardsmith contract --update --summary "<what stored bytes now look like>"\n\n'
        + 'If it is not, the reader change is a bug: fix it rather than the corpus.',
      );
    }
  };

  // The ledger alone leaves its vault reference unresolved, then both resolve it; a reader that changed its mind about either moves this hash.
  const alone = await read([FORMAT_FIXTURE_LEDGER]);
  const both = await read(FORMAT_FIXTURE_ORDER);

  return sha256(canonicalize({ golden, fresh, alone, both }));
}
