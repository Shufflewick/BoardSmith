import { describe, expect, it } from 'vitest';
import { parseSteppedManifest, type SteppedManifest } from './index.js';
import { FIRST_PAGE_FORMAT, PAGE_FORMAT, PAGE_FORMAT_VERSION } from '../ui/host/format.js';

const owned: Extract<SteppedManifest, { backend: 'table' }> = {
  backend: 'table',
  displayName: 'Cribbage',
  playerCount: { min: 2, max: 3 },
  gameOptions: [
    { id: 'target', type: 'number', label: 'Points to win', default: 121, min: 61, max: 121, step: 60 },
    { id: 'mode', type: 'select', label: 'Mode', default: 'calm', choices: [{ value: 'calm', label: 'Calm' }, { value: 'loud', label: 'Loud' }] },
    { id: 'fast', type: 'boolean', label: 'Fast', default: false },
  ],
  firstTurnTip: 'Discard two cards to the crib.',
  engineRevision: 7,
  rulesWire: 16,
  pageFormat: PAGE_FORMAT,
};

const world: SteppedManifest = { backend: 'world', displayName: 'The Hall', world: { maxPlayers: 40 }, engineRevision: 7, rulesWire: 16, pageFormat: PAGE_FORMAT };

const refusal = (changes: Record<string, unknown>): string => {
  try {
    parseSteppedManifest({ ...owned, ...changes });
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('parseSteppedManifest accepted the manifest');
};

describe('parseSteppedManifest reads the fields of a @boardsmith/engine/stepped manifest that BoardSmith writes (#2071)', () => {
  it('returns those fields and leaves out the rest of the manifest', () => {
    expect(parseSteppedManifest({ ...owned, audience: 'casual', buildTime: 'now' })).toEqual(owned);
  });

  it('reads a manifest with no options and no first-turn tip', () => {
    const { gameOptions: _options, firstTurnTip: _tip, ...bare } = owned;
    expect(parseSteppedManifest(bare)).toEqual(bare);
  });

  it('reads that the game has a bot, which a host needs before seating one (#2077)', () => {
    expect(parseSteppedManifest({ ...owned, bot: true })).toEqual({ ...owned, bot: true });
    expect(parseSteppedManifest({ ...world, bot: true })).toEqual({ ...world, bot: true });
  });

  it('reads that a table carries state from one sitting of a campaign to the next, which no world does (#2091)', () => {
    expect(parseSteppedManifest({ ...owned, carry: true })).toEqual({ ...owned, carry: true });
    expect(refusal({ carry: 'yes' })).toContain('The manifest\'s "carry" must be true or left out, got "yes".');
    expect(() => parseSteppedManifest({ ...world, carry: true })).toThrow('A world carries no "carry"');
  });

  it('drops keys an option does not have', () => {
    const [target] = owned.gameOptions!;
    expect(parseSteppedManifest({ ...owned, gameOptions: [{ ...target, color: 'red' }] })).toEqual({ ...owned, gameOptions: [target] });
  });

  it('refuses a manifest that is not an object', () => {
    expect(() => parseSteppedManifest([])).toThrow('The manifest must be an object');
  });

  it('refuses each field it reads in the wrong shape, naming the field and the fix', () => {
    expect(refusal({ displayName: '' })).toBe('The manifest\'s "displayName" must be the game\'s name, got "". Rebuild the game with `boardsmith build`, which writes the manifest.');
    expect(refusal({ playerCount: { min: 3, max: 2 } })).toContain('"playerCount" must be whole numbers with 1 <= min <= max');
    expect(refusal({ playerCount: { min: 0.5, max: 2 } })).toContain('"playerCount"');
    expect(refusal({ engineRevision: '7' })).toContain('"engineRevision" must be a whole number');
    expect(refusal({ rulesWire: 0 })).toContain('"rulesWire" must be a whole number of at least 1');
    expect(refusal({ rulesWire: undefined })).toContain('"rulesWire"');
    expect(refusal({ rulesWire: 15 })).toBe('The game was built by an older BoardSmith, for rules version 15; a host runs version 16 or later. Install a current BoardSmith. Rebuild the game with `boardsmith build`, which writes the manifest.');
    for (const pageFormat of [undefined, null, 1, { version: FIRST_PAGE_FORMAT - 1, oldest: 0 }, { version: '1', oldest: 1 }, { version: 1 }]) expect(refusal({ pageFormat })).toContain(`a host reads version ${FIRST_PAGE_FORMAT} or later. Rebuild the game with a current BoardSmith.`);
    const newer = { version: PAGE_FORMAT_VERSION + 1, oldest: FIRST_PAGE_FORMAT };
    expect(parseSteppedManifest({ ...owned, pageFormat: newer }).pageFormat).toEqual(newer);
    expect(refusal({ pageFormat: { version: PAGE_FORMAT_VERSION + 1, oldest: PAGE_FORMAT_VERSION + 1 } })).toContain(`reads page format ${PAGE_FORMAT_VERSION + 1} or later, and this host sends version ${PAGE_FORMAT_VERSION}. Update the host's BoardSmith.`);
    expect(refusal({ firstTurnTip: 3 })).toContain('"firstTurnTip"');
    expect(refusal({ gameOptions: {} })).toContain('"gameOptions" must be a list');
    expect(refusal({ bot: false })).toContain('The manifest\'s "bot" must be true or left out, got false.');
  });

  it('refuses an option a lobby could not show, naming it', () => {
    const [target, mode] = owned.gameOptions!;
    expect(refusal({ gameOptions: [{ ...target, id: '' }] })).toContain('option 1 has no "id"');
    expect(refusal({ gameOptions: [target, target] })).toContain('names the option target twice');
    expect(refusal({ gameOptions: [{ id: '__proto__', type: 'boolean', label: 'Odd', default: 'no' }] })).toContain('The option __proto__ has default "no", which it does not take');
    expect(refusal({ gameOptions: [{ ...target, type: 'color' }] })).toContain('The option target has type "color"');
    expect(refusal({ gameOptions: [{ ...target, step: '60' }] })).toContain('The option target has step "60"');
    expect(refusal({ gameOptions: [{ ...target, default: 7 }] })).toContain('The option target has default 7, which it does not take');
    expect(refusal({ gameOptions: [{ ...mode, choices: [{ value: 'calm' }] }] })).toContain('The option mode has a choice with no value and label');
    expect(refusal({ gameOptions: [{ ...mode, label: ' ' }] })).toContain('The option mode has no label');
  });
});

describe('parseSteppedManifest reads a world, which seats by world.maxPlayers', () => {
  const worldRefusal = (changes: Record<string, unknown>): string => {
    try {
      parseSteppedManifest({ ...world, ...changes });
    } catch (error) {
      return (error as Error).message;
    }
    throw new Error('parseSteppedManifest accepted the manifest');
  };

  it('returns its seats and leaves out the rest of the manifest', () => {
    expect(parseSteppedManifest({ ...world, audience: 'casual', world: { maxPlayers: 40, formatHash: 'x' } })).toEqual(world);
  });

  it('refuses a backend it does not build, a world with a seat range or options, and a table with a world block', () => {
    expect(refusal({ backend: 'realtime' })).toContain('The manifest\'s "backend" must be "table" or "world", got "realtime"');
    expect(refusal({ backend: undefined })).toContain('"backend"');
    expect(worldRefusal({ world: { maxPlayers: 0 } })).toContain('"world.maxPlayers" must be a whole number of at least 1, got 0');
    expect(worldRefusal({ world: undefined })).toContain('"world.maxPlayers"');
    expect(worldRefusal({ playerCount: { min: 1, max: 40 } })).toContain('A world carries no "playerCount"');
    expect(worldRefusal({ gameOptions: [] })).toContain('A world carries no "gameOptions"');
    expect(refusal({ world: { maxPlayers: 4 } })).toContain('A table carries no "world"');
  });
});

describe('parseSteppedManifest reads the colours a player may choose for their seat (#2115)', () => {
  const palette = [
    { id: 'red', label: 'Red', hex: '#b5544e' },
    { id: 'blue', label: 'Blue', hex: '#5A7FA8' },
    { id: 'green', label: 'Green', hex: '#6f9e74' },
  ];
  const [red, blue] = palette;

  it('returns each colour as its id, label and hex, and leaves out any other key', () => {
    expect(parseSteppedManifest({ ...owned, colorPalette: palette })).toEqual({ ...owned, colorPalette: palette });
    expect(parseSteppedManifest({ ...owned, colorPalette: [{ ...red, name: 'x' }, blue, palette[2]] })).toEqual({ ...owned, colorPalette: palette });
  });

  it('refuses a palette a lobby could not offer, naming the colour and the fix', () => {
    expect(refusal({ colorPalette: {} })).toContain('The manifest\'s "colorPalette" must be a list of colours, each { "id", "label", "hex" }, got {}.');
    expect(refusal({ colorPalette: [] })).toContain('"colorPalette" has 0 colours, but the game seats up to 3 players: give at least one colour per seat.');
    expect(refusal({ colorPalette: [red, blue] })).toContain('has 2 colours, but the game seats up to 3 players');
    expect(refusal({ colorPalette: [red, blue, 'green'] })).toContain('colour 3 must be an object');
    expect(refusal({ colorPalette: [red, blue, { label: 'Green', hex: '#6f9e74' }] })).toContain('colour 3 has no "id"');
    expect(refusal({ colorPalette: [red, blue, { id: 'green', label: '', hex: '#6f9e74' }] })).toContain('colour green has no "label"');
    expect(refusal({ colorPalette: [red, blue, { id: 'green', label: 'Green', hex: 'green' }] })).toContain('colour green has hex "green"; a hex is # and six hex digits, such as "#6f9e74".');
    expect(refusal({ colorPalette: [red, blue, { id: 'green', label: 'Green', hex: '#6f9' }] })).toContain('colour green has hex "#6f9"');
    expect(refusal({ colorPalette: [red, blue, { ...red, label: 'Crimson' }] })).toContain('names the colour red twice');
  });

  it('trims each id and label, so two ids that differ only by spaces are the same colour', () => {
    expect(parseSteppedManifest({ ...owned, colorPalette: [{ ...red, label: ' Red ' }, blue, palette[2]] })).toEqual({ ...owned, colorPalette: palette });
    expect(refusal({ colorPalette: [red, blue, { ...palette[2], id: ' red ' }] })).toContain('names the colour red twice');
  });

  it('refuses one colour listed twice, comparing hexes without case, since two seats would look alike', () => {
    expect(refusal({ colorPalette: [red, blue, { id: 'crimson', label: 'Crimson', hex: '#B5544E' }] })).toContain('colours red and crimson are both #B5544E; give each colour its own hex.');
  });

  it('refuses a palette on a world, which seats players as they arrive and offers no lobby to choose in', () => {
    expect(() => parseSteppedManifest({ ...world, colorPalette: palette })).toThrow('A world carries no "colorPalette"');
  });
});

describe('parseSteppedManifest reads the options each seat chooses and the seat that holds a role (#2190)', () => {
  const factions = [{ value: 'red', label: 'Red' }, { value: 'blue', label: 'Blue' }, { value: 'green', label: 'Green' }];
  const seated: Extract<SteppedManifest, { backend: 'table' }> = {
    ...owned,
    gameOptions: [{ id: 'dictator', type: 'seat', label: 'Dictator', default: 'first' }],
    seatOptions: [
      { id: 'faction', type: 'select', label: 'Faction', exclusive: true, choices: factions },
      { id: 'handicap', type: 'number', label: 'Handicap', default: 0, min: 0, max: 3 },
    ],
  };

  it('round-trips seat options and a seat option', () => {
    expect(parseSteppedManifest(JSON.parse(JSON.stringify(seated)))).toEqual(seated);
  });

  it('refuses an exclusive seat option with too few choices for the seats, naming it', () => {
    expect(() => parseSteppedManifest({ ...seated, seatOptions: [{ id: 'faction', type: 'select', label: 'Faction', exclusive: true, choices: factions.slice(0, 2) }] })).toThrow('The seat option faction is exclusive, so it needs a choice for each of the 3 seats');
  });

  it('refuses an exclusive that is not true or false, rather than read it as a select seats share (#2190 review F5)', () => {
    expect(() => parseSteppedManifest({ ...seated, seatOptions: [{ id: 'faction', type: 'select', label: 'Faction', exclusive: 'true', choices: factions }] })).toThrow('The option faction has exclusive "true", which is not true or false.');
  });

  it('refuses either on a world, which has no lobby to choose in', () => {
    expect(() => parseSteppedManifest({ ...world, seatOptions: seated.seatOptions })).toThrow('A world carries no "seatOptions"');
    expect(() => parseSteppedManifest({ ...world, gameOptions: seated.gameOptions })).toThrow('A world carries no "gameOptions"');
  });
});
