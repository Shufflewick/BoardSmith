import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { buildProject, deriveSteppedManifest } from './build.js';
import { caravan } from '../../stepped/examples/caravan.js';
import { ENGINE_REVISION, RULES_WIRE_MEMBERS, RULES_WIRE_VERSION } from '../../contract/index.js';
import { readDistDir } from '../lib/zip.js';
import { PAGE_FORMAT } from '../../ui/host/format.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { defineSchema, parseSteppedManifest, rulesFor, value, type RulesWire } from '../../stepped/index.js';

// The builds below bundle these by path; this links the tests to them, loading nothing (#1415).
import.meta.glob(['../../stepped/*.ts', '../../stepped/examples/*.ts', '../../stepped/ui/*.{ts,vue}', '../../ui/theme.ts']);

const example = (file: string) => JSON.stringify(fileURLToPath(new URL(`../../stepped/examples/${file}`, import.meta.url)));

const repo = fileURLToPath(new URL('../../..', import.meta.url));

// No package version: the platform numbers a @boardsmith/engine/stepped game's versions (#2071).
function project(rules: string, config: Record<string, unknown> = {}, files: Record<string, string> = {}): string {
  const dir = tempTree('boardsmith-build-stepped-');
  writeFileSync(join(dir, 'boardsmith.json'), JSON.stringify({ name: 'example', backend: 'table', description: 'An example.', ...config }));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'example' }));
  mkdirSync(join(dir, 'src', 'ui'), { recursive: true });
  mkdirSync(join(dir, 'src', 'rules'), { recursive: true });
  writeFileSync(join(dir, 'src', 'rules', 'index.ts'), rules);
  for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text);
  // A game installs vue, which its table page imports.
  symlinkSync(join(repo, 'node_modules'), join(dir, 'node_modules'));
  return dir;
}

const pageScripts = (dir: string): string => {
  const assets = join(dir, 'dist', 'assets');
  return readdirSync(assets).filter((file) => file.endsWith('.js')).map((file) => readFileSync(join(assets, file), 'utf8')).join('\n');
};

const printed = new Map<string, string>();

async function built(dir: string): Promise<Error | undefined> {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    await buildProject(dir, {});
    return undefined;
  } catch (thrown) {
    return thrown as Error;
  } finally {
    printed.set(dir, log.mock.calls.flat().join('\n'));
    log.mockRestore();
  }
}

const manifestOf = (dir: string): Record<string, unknown> => JSON.parse(readFileSync(join(dir, 'dist', 'boardsmith.json'), 'utf8'));

// Loads rules.js where time and chance throw, as a sandbox that hides them does; `sent` parses there, as a host's values arrive.
function inBareSandbox(dir: string): { wire: RulesWire; sent: (value: unknown) => unknown } {
  const context = createContext({ module: { exports: {} } });
  runInContext(
    `for (const [owner, key] of [[Math, 'random'], [Date, 'now']]) owner[key] = () => { throw new Error('rules.js called ' + key); };
     globalThis.Date = new Proxy(Date, { construct: (target, args) => { if (args.length === 0) throw new Error('rules.js read the clock'); return new target(...args); } });`,
    context,
  );
  runInContext(`(function (module, exports) {\n${readFileSync(join(dir, 'dist', 'rules.js'), 'utf8')}\n})(module, module.exports);`, context);
  const parse = runInContext('JSON.parse', context) as (text: string) => unknown;
  return { wire: (context as { module: { exports: RulesWire } }).module.exports, sent: (value: unknown) => parse(JSON.stringify(value)) };
}

// Built once here, at collection, where no test timeout applies; building is the slow part (#363).
const board = `<script setup lang="ts">\nimport { useSeat } from ${JSON.stringify(join(repo, 'src/stepped/ui/index.ts'))};\nconst seat = useSeat();\n</script>\n<template><p class="tiny-board">{{ seat.moves.length }}</p></template>\n`;
const ui = `import { defineUi } from ${JSON.stringify(join(repo, 'src/ui/index.ts'))};\nimport Board from './Board.vue';\nexport default defineUi({ board: Board });\n`;
const checkers = project(`export { checkers as game } from ${example('checkers.ts')};\n`, {}, { 'src/ui/Board.vue': board, 'src/ui/index.ts': ui });
const checkersFailure = await built(checkers);
const cribbage = project(`export { cribbage as game } from ${example('cribbage.ts')};\n`, { firstTurnTip: '  Discard two cards to the crib.  ', colorPalette: [{ id: 'red', label: 'Red', hex: '#b5544e' }, { id: 'blue', label: 'Blue', hex: '#5a7fa8' }] });
const cribbageFailure = await built(cribbage);
const named = project(`export { checkers as game } from ${example('checkers.ts')};\n`, { displayName: 'Checkers' });
const namedFailure = await built(named);
const coloured = project(`export { checkers as game } from ${example('checkers.ts')};\n`, { playerOptions: { color: { type: 'color', label: 'Colour' } } });
const colouredFailure = await built(coloured);
const tutorialPaged = project(`export { checkers as game } from ${example('checkers.ts')};\n`, {}, { 'tutorial.html': '<!doctype html><title>Mine</title>' });
const tutorialPagedFailure = await built(tutorialPaged);
const soloPaged = project(`export { checkers as game } from ${example('checkers.ts')};\n`, {}, { 'solo.html': '<!doctype html><title>Mine</title>' });
const soloPagedFailure = await built(soloPaged);
const paged = project(`export { checkers as game } from ${example('checkers.ts')};\n`, {}, { 'index.html': '<!doctype html><title>Mine</title>' });
const pagedFailure = await built(paged);
const remembering = project(
  [
    `import { defineSchema, rulesFor, value } from ${JSON.stringify(fileURLToPath(new URL('../../stepped/index.ts', import.meta.url)))};`,
    'let cheers = 0;',
    'const rules = rulesFor(defineSchema({ tally: value<number>() }));',
    "const cheer = rules.move({ label: 'Cheer', who: () => 1 }).apply(({ draft }) => { cheers += 1; draft.tally = cheers; });",
    "export const game = rules.game({ name: 'Cheers', players: { min: 1, max: 1 }, setup: () => ({ tally: 0 }), moves: { cheer } });",
    '',
  ].join('\n'),
);
const rememberingFailure = await built(remembering);
// Played by one to four with no bot, so it needs nobody else to start.
const party = project(`export { caravan as game } from ${example('caravan.ts')};\n`);
const partyFailure = await built(party);
const hall = project(`export { hall as game } from ${example('hall.ts')};\n`, { backend: 'world' });
const hallFailure = await built(hall);
const hallAsTable = project(`export { hall as game } from ${example('hall.ts')};\n`);
const hallAsTableFailure = await built(hallAsTable);
const optionedHall = project(`export { hall as game } from ${example('hall.ts')};\n`, { backend: 'world', gameOptions: [] });
const optionedHallFailure = await built(optionedHall);
const pagedHall = project(`export { hall as game } from ${example('hall.ts')};\n`, { backend: 'world' }, { 'world.html': '<!doctype html><title>Mine</title>' });
const pagedHallFailure = await built(pagedHall);
const checkersAsWorld = project(`export { checkers as game } from ${example('checkers.ts')};\n`, { backend: 'world' });
const checkersAsWorldFailure = await built(checkersAsWorld);

describe('boardsmith build for a game written with @boardsmith/engine/stepped (#2052)', () => {
  it('derives the manifest from the game definition, with no version, which the platform assigns, and says whether the game has a bot', () => {
    expect(checkersFailure).toBeUndefined();
    expect(manifestOf(checkers)).toMatchObject({ name: 'example', backend: 'table' });
    expect(parseSteppedManifest(manifestOf(checkers))).toEqual({ backend: 'table', displayName: 'Checkers', playerCount: { min: 2, max: 2 }, bot: true, engineRevision: ENGINE_REVISION, rulesWire: RULES_WIRE_VERSION, pageFormat: PAGE_FORMAT });
    expect(manifestOf(checkers)).not.toHaveProperty('version');
    expect(cribbageFailure).toBeUndefined();
    expect(parseSteppedManifest(manifestOf(cribbage))).toMatchObject({
      gameOptions: [{ id: 'target', type: 'number', label: 'Points to win', default: 121, min: 61, max: 121, step: 60 }],
      firstTurnTip: 'Discard two cards to the crib.',
      colorPalette: [{ id: 'red', label: 'Red', hex: '#b5544e' }, { id: 'blue', label: 'Blue', hex: '#5a7fa8' }],
    });
    expect(manifestOf(cribbage)).not.toHaveProperty('bot');
    expect(printed.get(cribbage)).toContain('Building Cribbage...');
  });

  it("builds boardsmith.json's first-turn tip, trimmed, into the table page, so a player sees it with no host's help (#2168)", () => {
    expect(pageScripts(cribbage)).toMatch(/[`'"]Discard two cards to the crib\.[`'"]/);
    expect(pageScripts(checkers)).not.toContain('Discard two cards');
  });

  it('refuses a boardsmith.json colorPalette with fewer colours than the game has seats, so every seat a lobby fills can choose one (#2115)', () => {
    const red = { id: 'red', label: 'Red', hex: '#b5544e' };
    expect(() => deriveSteppedManifest({ name: 'example', backend: 'table', colorPalette: [red] }, caravan as never)).toThrow(
      'boardsmith.json "colorPalette" has 1 colour, but the game seats up to 4 players: give at least one colour per seat.',
    );
  });

  it('says a game that declares carry is a campaign, so the host asks what each sitting leaves the next (#2091)', () => {
    expect(deriveSteppedManifest({ name: 'example', backend: 'table' }, caravan as never)).toMatchObject({ carry: true });
    expect(manifestOf(checkers)).not.toHaveProperty('carry');
  });

  it('writes the options each seat chooses, and a seat option, which a host reads back as it was declared (#2190)', () => {
    const factions = rulesFor(defineSchema({ ruler: value<number>() })).game({
      name: 'Factions',
      players: { min: 2, max: 3 },
      options: { ruler: { type: 'seat', label: 'Ruler', default: 'first' } },
      seatOptions: { faction: { type: 'select', label: 'Faction', exclusive: true, choices: [{ value: 'red', label: 'Red' }, { value: 'blue', label: 'Blue' }, { value: 'green', label: 'Green' }] } },
      setup: ({ options }) => ({ ruler: options.ruler }),
      moves: {},
    });
    expect(parseSteppedManifest(deriveSteppedManifest({ name: 'example', backend: 'table' }, factions as never))).toMatchObject({
      gameOptions: [{ id: 'ruler', type: 'seat', label: 'Ruler', default: 'first' }],
      seatOptions: [{ id: 'faction', type: 'select', label: 'Faction', exclusive: true, choices: [{ value: 'red', label: 'Red' }, { value: 'blue', label: 'Blue' }, { value: 'green', label: 'Green' }] }],
    });
    expect(manifestOf(checkers)).not.toHaveProperty('seatOptions');
  });

  it('builds rules.js that exports the wire and plays with no clock, chance or module to load', () => {
    const { wire, sent } = inBareSandbox(checkers);
    expect(Object.keys(wire).sort()).toEqual([...RULES_WIRE_MEMBERS].sort());
    const { state, offers } = wire.setup({ seed: 'bundle', seats: 2, options: {}, seatOptions: {}, carried: null });
    expect(offers[1]!.moves.map(({ move }) => move)).toEqual(['move', 'endTurn']);
    const pieces = (state.data as { pieces: Record<string, { square: string }> }).pieces;
    const piece = Object.keys(pieces).find((id) => pieces[id]!.square === 'b6')!;
    const moved = wire.play(sent(state) as typeof state, [], { seat: 1, move: 'move', picks: { piece, path: ['a5'] }, step: 0 });
    expect(moved.ok && moved.changes).toContainEqual({ op: 'set', path: ['data', 'pieces', piece, 'square'], value: 'a5' });
  });

  it('ships the mark on checked state as a private field in the rules and the page, since lowering it brings back the weak table that stalled large worlds (#2260)', () => {
    const native = /#\w+ in /;
    expect({ rules: native.test(readFileSync(join(checkers, 'dist', 'rules.js'), 'utf8')), page: native.test(pageScripts(checkers)) }).toEqual({ rules: true, page: true });
  });

  it('builds the table page around the board, as the platform uploads it', () => {
    const files = readDistDir(join(checkers, 'dist'));
    expect(new TextDecoder().decode(files.get('index.html'))).toContain('<title>Checkers</title>');
    expect(pageScripts(checkers)).toContain('tiny-board');
    expect(pageScripts(cribbage)).not.toContain('tiny-board');
    expect(pageScripts(cribbage)).toContain('bs-stepped-panel');
  });

  it('builds tutorial.html for a game with a tutorial, loading its scripts from files as the platform’s script policy needs, and none for a game without one', () => {
    const tutorial = new TextDecoder().decode(readDistDir(join(checkers, 'dist')).get('tutorial.html'));
    expect(tutorial).toContain('<title>Checkers: tutorial</title>');
    expect(tutorial).toMatch(/<script type="module" crossorigin src="\.\/assets\/[^"]+\.js"><\/script>/);
    expect(tutorial).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/);
    expect(pageScripts(checkers)).toContain('bs-tutorial-bar');
    expect(readDistDir(join(cribbage, 'dist')).has('tutorial.html')).toBe(false);
    expect(printed.get(checkers)).toContain('tutorial.html - The tutorial, played in the browser with no server');
  });

  it('refuses an index.html of its own, which the built page would never show', () => {
    expect(pagedFailure?.message).toContain("BoardSmith builds a game's pages itself");
  });

  it('builds solo.html for a game a bot can fill or one player can play, and none for a game that needs a second player or a world', () => {
    const solo = new TextDecoder().decode(readDistDir(join(checkers, 'dist')).get('solo.html'));
    expect(solo).toContain('<title>Checkers: solo</title>');
    expect(solo).toMatch(/<script type="module" crossorigin src="\.\/assets\/[^"]+\.js"><\/script>/);
    expect(solo).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/);
    expect(printed.get(checkers)).toContain('solo.html - One player’s game against bots, played in the browser with no server');
    expect(partyFailure).toBeUndefined();
    expect(readDistDir(join(party, 'dist')).has('solo.html')).toBe(true);
    for (const without of [cribbage, hall]) expect(readDistDir(join(without, 'dist')).has('solo.html')).toBe(false);
  });

  it('runs the tutorial’s lessons and a solo run each in a worker the build ships as a file beside the page, which a script policy of self lets load', () => {
    const assets = join(checkers, 'dist', 'assets');
    const started = [...pageScripts(checkers).matchAll(/new Worker\(new URL\(`([^`]+)`,import\.meta\.url\)/g)].map(([, file]) => readFileSync(join(assets, file!), 'utf8'));
    expect(started).toHaveLength(2);
    for (const said of ['This lesson cannot go on', 'This solo run cannot go on']) expect(started.filter((script) => script.includes(said))).toHaveLength(1);
    expect(pageScripts(checkers)).not.toMatch(/createObjectURL|data:text\/javascript/);
  });

  it('refuses a solo.html of its own, which the built solo page would replace', () => {
    expect(soloPagedFailure?.message).toMatch(/BoardSmith builds a game's pages itself, so \S*[\\/]solo\.html would never be shown\. .* then delete it:/);
  });

  it('refuses a tutorial.html of its own beside a tutorial, which the built tutorial page would replace', () => {
    expect(tutorialPagedFailure?.message).toMatch(/BoardSmith builds a game's pages itself, so \S*[\\/]tutorial\.html would never be shown\. .* then delete it:/);
  });

  it('refuses a boardsmith.json that states what the game definition states', () => {
    expect(namedFailure?.message).toContain('boardsmith.json declares "displayName", which this game states in its rules as `name`. Delete it from boardsmith.json.');
  });

  it('refuses playerOptions in boardsmith.json, which a table game declares in its rules as seatOptions (#2190)', () => {
    expect(colouredFailure?.message).toContain("Unknown key 'playerOptions': a table game declares the options each seat chooses as `seatOptions` in `rules.game`");
  });

  it('refuses rules that keep state in a module variable', () => {
    expect(rememberingFailure?.message).toContain('`cheers` is declared at module level and reassigned after the bundle loads');
  });
});

describe('boardsmith build for a world written with @boardsmith/engine/stepped', () => {
  it('seats the world by world.maxPlayers, with no seat range or options, as the platform reads a world', () => {
    expect(hallFailure).toBeUndefined();
    expect(manifestOf(hall)).not.toHaveProperty('playerCount');
    expect(parseSteppedManifest(manifestOf(hall))).toEqual({ backend: 'world', displayName: 'The Hall', world: { maxPlayers: 40 }, engineRevision: ENGINE_REVISION, rulesWire: RULES_WIRE_VERSION, pageFormat: PAGE_FORMAT });
  });

  it('builds rules.js that plays a move in the world, and the page a seat plays it on as world.html, where the platform loads a world', () => {
    const { wire, sent } = inBareSandbox(hall);
    const { state } = wire.worldSetup({ seed: 'bundle', seats: 40 });
    const played = wire.worldMove(sent({ state, absent: [] }) as Parameters<RulesWire['worldMove']>[0], { seat: 1, move: 'say', picks: { line: 'Hello' }, step: 0, now: 0 });
    expect(played).toMatchObject({ ok: true });
    const files = readDistDir(join(hall, 'dist'));
    expect(new TextDecoder().decode(files.get('world.html'))).toContain('<title>The Hall</title>');
    expect(files.has('index.html')).toBe(false);
    expect(files.has('rules.js')).toBe(true);
  });

  it('refuses a world.html of its own, which the built page would never show', () => {
    expect(pagedHallFailure?.message).toMatch(/BoardSmith builds a game's pages itself, so \S*[\\/]world\.html would never be shown/);
  });

  it('refuses options in boardsmith.json, which only the deleted engine read', () => {
    expect(optionedHallFailure?.message).toContain("Unknown key 'gameOptions': only the deleted element-tree engine read it (docs/migration-guide.md says what replaces it). Remove this key from boardsmith.json.");
  });

  it('refuses a backend that disagrees with the rules, naming the one to declare', () => {
    expect(hallAsTableFailure?.message).toContain('boardsmith.json declares "backend": "table", but the rules declare a world with `worldRulesFor(schema).world`. Declare "backend": "world" in boardsmith.json.');
    expect(checkersAsWorldFailure?.message).toContain('boardsmith.json declares "backend": "world", but the rules declare a game with `rulesFor(schema).game`. Declare "backend": "table" in boardsmith.json, or declare the world with `worldRulesFor(schema).world`.');
  });
});
