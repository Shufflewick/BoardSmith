import { describe, expect, it } from 'vitest';
import { parseSteppedManifest, type SteppedManifest } from './index.js';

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
  rulesWire: 2,
};

const world: SteppedManifest = { backend: 'world', displayName: 'The Hall', world: { maxPlayers: 40 }, engineRevision: 7, rulesWire: 2 };

const refusal = (changes: Record<string, unknown>): string => {
  try {
    parseSteppedManifest({ ...owned, ...changes });
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('parseSteppedManifest accepted the manifest');
};

describe('parseSteppedManifest reads the fields of a boardsmith/stepped manifest that BoardSmith writes (#2071)', () => {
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
