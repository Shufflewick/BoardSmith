import { describe, it, expect, beforeEach } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { Game, Card, Deck, Hand, Space, Player, Action, loop, eachPlayer, actionStep, type ElementJSON, type GameOptions } from '../index.js';

// Links the files this check reads, so `vitest run --changed` runs it when only one changes; nothing loads (#1504).
import.meta.glob(['/src/engine/element/*.ts', '!**/*.test.ts']);

class TestGame extends Game<TestGame, Player> {}

class TestCard extends Card<TestGame> {
  rank!: string;
  suit!: string;
}

class LayoutCard extends TestCard {
  $direction?: string;
  $coordSystem?: string;
  $secretValue?: string;
}

function findByName(children: ElementJSON[] | undefined, name: string): ElementJSON | undefined {
  return children?.find((c) => c.name === name);
}

function collectAllHiddenAttrs(json: ElementJSON): Record<string, unknown>[] {
  const result: Record<string, unknown>[] = [];
  if (json.attributes?.__hidden) {
    result.push(json.attributes);
  }
  for (const child of json.children ?? []) {
    result.push(...collectAllHiddenAttrs(child));
  }
  return result;
}

function collectHiddenIds(json: ElementJSON): number[] {
  const ids: number[] = [];
  if (json.attributes?.__hidden && typeof json.id === 'number') ids.push(json.id);
  for (const child of json.children ?? []) ids.push(...collectHiddenIds(child));
  return ids;
}

describe('SEC-01: toJSONForPlayer must redact $images.face on hidden elements (RED)', () => {
  let game: TestGame;

  beforeEach(() => {
    game = new TestGame({ playerCount: 2 });
  });

  it('hidden deck: no child placeholder is emitted at all (SPACE-03/D24 supersedes per-child redaction)', () => {
    const deck = game.create(Deck, 'draw-pile');
    deck.contentsHidden();
    deck.create(TestCard, 'AS', {
      rank: 'A',
      suit: 'S',
      $images: { face: '/cards/AS.svg', back: '/cards/back.svg' },
    });

    const view = game.toJSONForPlayer(2);
    const deckJson = findByName(view.children, 'draw-pile');
    expect(deckJson, 'draw-pile container must appear in player-2 view').toBeDefined();

    expect('childCount' in deckJson!, 'a hidden deck must not expose childCount').toBe(false);
    expect('children' in deckJson!, 'a hidden deck must not expose a children array').toBe(false);
  });

  it('owner-only hand child: non-owner must NOT receive $images.face', () => {
    const hand = game.create(Hand, 'hand-p1');
    hand.player = game.getPlayer(1)!;
    hand.contentsVisibleToOwner();
    const realCard = hand.create(TestCard, 'KH', {
      rank: 'K',
      suit: 'H',
      $images: { face: '/cards/KH.svg', back: '/cards/back.svg' },
    });

    const view = game.toJSONForPlayer(2);
    const handJson = findByName(view.children, 'hand-p1');
    expect(handJson, 'hand-p1 must appear in player-2 view').toBeDefined();

    const hiddenCard = handJson!.children![0];
    expect(hiddenCard, 'hand must have at least one child placeholder').toBeDefined();

    expect(hiddenCard.attributes.__hidden).toBe(true);

    expect(
      hiddenCard.id,
      'owner-only placeholder id must be anonymized (negative) for a non-owner'
    ).toBeLessThan(0);
    expect(
      hiddenCard.id,
      'owner-only placeholder id must not equal the real card id (CR-01)'
    ).not.toBe(realCard.id);

    expect(
      (hiddenCard.attributes.$images as Record<string, unknown> | undefined)?.face,
      '$images.face must be undefined when non-owner views an owner-only hand card'
    ).toBeUndefined();

    expect(
      (hiddenCard.attributes.$images as Record<string, unknown> | undefined)?.back,
      '$images.back must be preserved for hidden hand card rendering'
    ).toBe('/cards/back.svg');
  });

  it('owner-only hand: owner DOES see $images.face (contract sanity check)', () => {
    const hand = game.create(Hand, 'hand-p1');
    hand.player = game.getPlayer(1)!;
    hand.contentsVisibleToOwner();
    hand.create(TestCard, 'KH', {
      rank: 'K',
      suit: 'H',
      $images: { face: '/cards/KH.svg', back: '/cards/back.svg' },
    });

    const ownerView = game.toJSONForPlayer(1);
    const handJson = findByName(ownerView.children, 'hand-p1')!;
    const visibleCard = handJson.children![0];

    expect(visibleCard.attributes.__hidden).toBeUndefined();

    expect(
      (visibleCard.attributes.$images as Record<string, unknown> | undefined)?.face
    ).toBe('/cards/KH.svg');
  });

  it('count-only zone child: $images.face must be absent; $images.back must survive', () => {
    const countZone = game.create(Space, 'count-pile');
    countZone.contentsCountOnly();
    const realCard = countZone.create(TestCard, 'QD', {
      rank: 'Q',
      suit: 'D',
      $images: { face: '/cards/QD.svg', back: '/cards/back.svg' },
    });

    const view = game.toJSONForPlayer(2);
    const zoneJson = findByName(view.children, 'count-pile');
    expect(zoneJson, 'count-pile must appear in player-2 view').toBeDefined();

    const hiddenCard = zoneJson!.children![0];
    expect(hiddenCard, 'count-only zone must have at least one child placeholder').toBeDefined();

    expect(hiddenCard.attributes.__hidden).toBe(true);

    expect(
      hiddenCard.id,
      'count-only placeholder id must be anonymized (negative)'
    ).toBeLessThan(0);
    expect(
      hiddenCard.id,
      'count-only placeholder id must not equal the real card id'
    ).not.toBe(realCard.id);

    expect(
      (hiddenCard.attributes.$images as Record<string, unknown> | undefined)?.face,
      '$images.face must be undefined on a count-only zone child'
    ).toBeUndefined();

    expect(
      (hiddenCard.attributes.$images as Record<string, unknown> | undefined)?.back,
      '$images.back must be preserved for count-only zone child rendering'
    ).toBe('/cards/back.svg');
  });
});

describe('SEC-02: unknown $-keys and $image must be fail-safe dropped on hidden elements (RED)', () => {
  let game: TestGame;

  beforeEach(() => {
    game = new TestGame({ playerCount: 2 });
  });

  it('safe layout keys survive; unknown $-key and $image are dropped on hidden elements', () => {
    const deck = game.create(Deck, 'mixed-deck');
    deck.contentsCountOnly();

    deck.create(LayoutCard, 'SECRET', {
      rank: 'A',
      suit: 'S',
      $image: '/cards/AS.svg',
      $direction: 'horizontal',
      $secretValue: 'leak-me',
    });

    const view = game.toJSONForPlayer(2);
    const deckJson = findByName(view.children, 'mixed-deck')!;
    const hiddenCard = deckJson.children![0];

    expect(hiddenCard.attributes.__hidden).toBe(true);

    expect(
      hiddenCard.attributes.$type,
      '$type (safe layout key) must survive on hidden elements'
    ).toBe('card');
    expect(
      hiddenCard.attributes.$direction,
      '$direction (safe layout key) must survive on hidden elements'
    ).toBe('horizontal');

    expect(
      hiddenCard.attributes.$image,
      '$image must be absent on hidden elements (single-sided images reveal identity)'
    ).toBeUndefined();

    expect(
      (hiddenCard.attributes as any).$secretValue,
      '$secretValue (unknown $-key) must be absent on hidden elements (fail-safe)'
    ).toBeUndefined();
  });

  it('a hidden element keeps $coordSystem, so every seat refuses a non-axial hex board alike', () => {
    const deck = game.create(Deck, 'coord-deck');
    deck.contentsCountOnly();
    deck.create(LayoutCard, 'C', { rank: 'A', suit: 'S', $coordSystem: 'cube' });

    const hiddenCard = findByName(game.toJSONForPlayer(2).children, 'coord-deck')!.children![0];

    expect(hiddenCard.attributes.__hidden).toBe(true);
    expect((hiddenCard.attributes as any).$coordSystem).toBe('cube');
  });

  it('regression guard: no $images.face or $image on ANY __hidden element in the full player view', () => {
    const deck = game.create(Deck, 'guard-deck');
    deck.contentsHidden();
    deck.create(TestCard, 'AS', {
      rank: 'A',
      suit: 'S',
      $images: { face: '/cards/AS.svg', back: '/cards/back.svg' },
      $image: '/cards/AS-single.svg',
    } as any);

    const hand = game.create(Hand, 'guard-hand');
    hand.player = game.getPlayer(1)!;
    hand.contentsVisibleToOwner();
    hand.create(TestCard, 'KH', {
      rank: 'K',
      suit: 'H',
      $images: { face: '/cards/KH.svg', back: '/cards/back.svg' },
      $image: '/cards/KH-single.svg',
    } as any);

    const countZone = game.create(Space, 'guard-count');
    countZone.contentsCountOnly();
    countZone.create(TestCard, 'QD', {
      rank: 'Q',
      suit: 'D',
      $images: { face: '/cards/QD.svg', back: '/cards/back.svg' },
    });

    const view = game.toJSONForPlayer(2);
    const allHiddenAttrs = collectAllHiddenAttrs(view);

    expect(allHiddenAttrs.length).toBeGreaterThanOrEqual(2);

    for (const attrs of allHiddenAttrs) {
      const images = attrs.$images as Record<string, unknown> | undefined;

      expect(
        images?.face,
        `$images.face must be absent on every __hidden element (found on: ${JSON.stringify(attrs)})`
      ).toBeUndefined();

      expect(
        attrs.$image,
        `$image must be absent on every __hidden element (found on: ${JSON.stringify(attrs)})`
      ).toBeUndefined();
    }
  });
});

describe('WR-03: SAFE_LAYOUT_KEYS must stay in sync with engine layout $-keys', () => {
  // Value-bearing $-keys stay out of SAFE_LAYOUT_KEYS; redactHiddenElementAttrs narrows them itself.
  const VALUE_BEARING_KEYS = new Set(['$image', '$images']);

  const elementDir = fileURLToPath(new URL('.', import.meta.url));

  function discoverDeclaredDollarKeys(): Set<string> {
    const files = readdirSync(elementDir).filter(
      (f) => f.endsWith('.ts') && !f.endsWith('.test.ts')
    );
    const fieldRe = /^\s*(?:readonly\s+)?(\$[a-zA-Z][a-zA-Z0-9]*)\s*[!?]?\s*:/gm;
    const assignRe = /this\.(\$[a-zA-Z][a-zA-Z0-9]*)\s*=/g;
    const keys = new Set<string>();
    for (const f of files) {
      const src = readFileSync(join(elementDir, f), 'utf-8');
      for (const m of src.matchAll(fieldRe)) keys.add(m[1]);
      for (const m of src.matchAll(assignRe)) keys.add(m[1]);
    }
    return keys;
  }

  function parseSafeLayoutKeys(): Set<string> {
    const src = readFileSync(join(elementDir, 'game.ts'), 'utf-8');
    const block = src.match(/const SAFE_LAYOUT_KEYS = new Set\(\[([\s\S]*?)\]\)/);
    expect(block, 'SAFE_LAYOUT_KEYS Set literal must exist in game.ts').not.toBeNull();
    const keys = [...block![1].matchAll(/['"](\$[a-zA-Z][a-zA-Z0-9]*)['"]/g)].map((m) => m[1]);
    return new Set(keys);
  }

  it('every layout $-key declared in the element classes is present in SAFE_LAYOUT_KEYS', () => {
    const declared = discoverDeclaredDollarKeys();
    const allowlist = parseSafeLayoutKeys();

    // The scan must find keys, or this guard passes vacuously.
    expect(declared.size, 'expected to discover layout $-keys in element classes').toBeGreaterThan(0);

    const missing = [...declared].filter(
      (k) => !allowlist.has(k) && !VALUE_BEARING_KEYS.has(k)
    );

    expect(
      missing,
      `These layout $-keys are emitted by element classes but missing from ` +
        `SAFE_LAYOUT_KEYS (game.ts). They will be silently stripped from hidden ` +
        `placeholders. Add them to SAFE_LAYOUT_KEYS (or handle them as value-bearing): ` +
        `${missing.join(', ')}`
    ).toEqual([]);
  });
});

describe('WR-01: anonymized zone placeholders must never expose a real element id', () => {
  let game: TestGame;

  beforeEach(() => {
    game = new TestGame({ playerCount: 2 });
  });

  it('cross-surface guard: every __hidden zone-child id in the full player view is anonymized (negative)', () => {
    const deck = game.create(Deck, 'guard-deck');
    deck.contentsHidden();
    deck.create(TestCard, 'AS', {
      rank: 'A',
      suit: 'S',
      $images: { face: '/cards/AS.svg', back: '/cards/back.svg' },
    });

    const hand = game.create(Hand, 'guard-hand');
    hand.player = game.getPlayer(1)!;
    hand.contentsVisibleToOwner();
    hand.create(TestCard, 'KH', {
      rank: 'K',
      suit: 'H',
      $images: { face: '/cards/KH.svg', back: '/cards/back.svg' },
    });

    const countZone = game.create(Space, 'guard-count');
    countZone.contentsCountOnly();
    countZone.create(TestCard, 'QD', {
      rank: 'Q',
      suit: 'D',
      $images: { face: '/cards/QD.svg', back: '/cards/back.svg' },
    });

    const view = game.toJSONForPlayer(2);
    const hiddenIds = collectHiddenIds(view);

    expect(
      hiddenIds.length,
      'expected one __hidden placeholder per anonymized-zone surface'
    ).toBeGreaterThanOrEqual(2);

    for (const id of hiddenIds) {
      expect(
        id,
        `every anonymized-zone placeholder id must be negative, found ${id}`
      ).toBeLessThan(0);
    }
  });
});

describe('T-117-01 / INTRO-05: getActionSpace must not leak hidden-element IDs across seats', () => {
  class SecretCard extends Card<LeakTestGame> {
    rank!: string;
  }

  class LeakTestGame extends Game<LeakTestGame, Player> {
    constructor(options: GameOptions) {
      super(options);
      this.registerElements([SecretCard]);

      const hand = this.create(Hand, 'hand-p1');
      hand.player = this.getPlayer(1)!;
      hand.contentsVisibleToOwner();
      hand.create(SecretCard, 'secret-1', { rank: 'A' });
      hand.create(SecretCard, 'secret-2', { rank: 'K' });

      this.registerAction(
        Action.create<LeakTestGame>('play')
          .chooseElement('card', {
            prompt: 'Play a card',
            elementClass: SecretCard,
          })
          .execute(() => {}),
      );

      this.setFlow({
        root: loop({
          maxIterations: 10,
          do: eachPlayer({
            do: actionStep({ actions: ['play'] }),
          }),
        }),
      });
    }
  }

  let game: LeakTestGame;

  beforeEach(() => {
    game = new LeakTestGame({
      playerCount: 2,
      playerNames: ['Alice', 'Bob'],
      seed: 'leak-test',
    });
    game.startFlow();
  });

  it('[BLOCKING] hidden card IDs owned by seat 1 do not appear in seat 2\'s getActionSpace validElements', () => {
    const hand = game.first(Hand, 'hand-p1')!;
    const hiddenCards = hand.all(SecretCard);
    const hiddenCardIds = new Set(hiddenCards.map(c => c.id));
    expect(hiddenCardIds.size, 'expected 2 hidden cards to be present').toBe(2);

    const space = game.getActionSpace(2);

    const exposedElementIds = new Set<number>();
    for (const actionView of space.actions) {
      for (const sel of actionView.selections) {
        if (sel.validElements) {
          for (const ve of sel.validElements) {
            exposedElementIds.add(ve.id);
          }
        }
      }
    }

    for (const hiddenId of hiddenCardIds) {
      expect(
        exposedElementIds.has(hiddenId),
        `Hidden card id=${hiddenId} (from player 1's hand) must NOT appear in ` +
        `seat 2's getActionSpace validElements — this is an information leak. ` +
        `Use createPlayerView()/runner.getPlayerView() for perspective-aware state.`
      ).toBe(false);
    }
  });

  it('getActionSpace static metadata returns no validElements (choices fetched on-demand only)', () => {
    const space = game.getActionSpace(1);
    const playView = space.actions.find(a => a.name === 'play');
    expect(playView, 'play action must be in seat 1\'s action space').toBeDefined();

    const cardSel = playView!.selections.find(s => s.name === 'card');
    expect(cardSel, 'card selection must be present').toBeDefined();

    expect(cardSel!.validElements).toBeUndefined();
  });
});

describe('WR-02: standalone hidden element retains a stable id for animation', () => {
  let game: TestGame;

  beforeEach(() => {
    game = new TestGame({ playerCount: 2 });
  });

  it('a hideFromAll() card in a visible parent keeps its real id when hidden from a non-viewer', () => {
    const table = game.create(Space, 'table');
    const realCard = table.create(TestCard, 'AS', {
      rank: 'A',
      suit: 'S',
      $images: { face: '/cards/AS.svg', back: '/cards/back.svg' },
    });
    realCard.hideFromAll();

    const view = game.toJSONForPlayer(2);
    const tableJson = findByName(view.children, 'table');
    expect(tableJson, 'visible table must appear in player-2 view').toBeDefined();

    const placeholder = tableJson!.children![0];
    expect(placeholder, 'table must contain the hidden card placeholder').toBeDefined();
    expect(placeholder.attributes.__hidden).toBe(true);

    // Deliberate: a standalone hidden placeholder keeps its real id so the FLIP animation can track it.
    expect(
      placeholder.id,
      'standalone hidden element must retain its real (positive) id for animation'
    ).toBe(realCard.id);
    expect(placeholder.id).toBeGreaterThan(0);

    expect(
      (placeholder.attributes.$images as Record<string, unknown> | undefined)?.face,
      'standalone hidden element must not leak $images.face'
    ).toBeUndefined();

    expect(
      placeholder.attributes.$type,
      'standalone hidden element must retain $type for AutoUI dispatch'
    ).toBe('card');
    expect(
      (placeholder.attributes.$images as Record<string, unknown> | undefined)?.back,
      'standalone hidden element must retain $images.back for the face-down graphic'
    ).toBe('/cards/back.svg');
  });
});
