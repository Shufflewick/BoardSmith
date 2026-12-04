// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import {
  Game,
  Player,
  Hand,
  Space,
  Card,
  Piece,
  HexGrid,
  HexCell,
  Action,
  loop,
  eachPlayer,
  actionStep,
  type GameOptions,
  type ElementJSON,
} from '../engine/index.js';
import { defineComponent, h, onMounted, type PropType } from 'vue';
import { useAnnouncer } from '../ui/composables/useAnnouncer.js';
import { anchorAttrs } from '../ui/composables/useBoardInteraction.js';
import { findElementJSONById } from '../session/utils.js';
import { createTestGame, TestGame } from './test-game.js';
import {
  assertNoHiddenInfoLeak,
  preloadSeatRenderer,
  renderAsSeat,
} from './dom-leak.js';

// Loads the renderer's module graph at collection, outside the first test's timeout (#354).
await preloadSeatRenderer();

class FixtureCard extends Card<CardLeakGame> {
  rank!: string;
  suit!: string;
}

class CardLeakGame extends Game<CardLeakGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([FixtureCard]);

    for (const player of this.all(Player)) {
      const hand = this.create(Hand, `hand-${player.seat}`);
      hand.player = player;
      const card = hand.create(FixtureCard, `${player.seat}-secret-card`, {
        rank: player.seat === 1 ? 'A' : 'K',
        suit: 'spades',
      });
      // $images is a base GameElement key that create()'s typed attributes exclude, so it is assigned directly.
      card.$images = {
        face: `assets/face-${player.seat}-secret.png`,
        back: 'assets/generic-back.png',
      };
    }

    this.registerAction(
      Action.create<CardLeakGame>('pass').execute(() => ({ success: true })),
    );

    this.setFlow({
      root: loop({
        while: () => false,
        maxIterations: 10,
        do: eachPlayer({ do: actionStep({ actions: ['pass'] }) }),
      }),
    });
  }
}

function makeCardLeakGame(): TestGame<CardLeakGame> {
  return createTestGame(CardLeakGame, { playerCount: 2, seed: 'dom-leak-01' });
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

describe('assertNoHiddenInfoLeak — negative case (redacted view)', () => {
  it('does NOT throw when rendering the correctly-redacted per-seat view', async () => {
    const tg = makeCardLeakGame();
    await expect(assertNoHiddenInfoLeak(tg, 1)).resolves.not.toThrow();
    await expect(assertNoHiddenInfoLeak(tg, 2)).resolves.not.toThrow();
  });
});

describe('assertNoHiddenInfoLeak — positive control (proves the matcher is not a no-op)', () => {
  it('THROWS when rendering the fully unfiltered state (hidden identity leaks)', async () => {
    const tg = makeCardLeakGame();
    const unfilteredView = tg.game.toJSON();

    await expect(
      assertNoHiddenInfoLeak(tg, 1, { gameViewOverride: unfilteredView }),
    ).rejects.toThrow(/hidden-info leak/i);
  });

  it('the thrown message names the leaked marker, owning element, and seat', async () => {
    const tg = makeCardLeakGame();
    const unfilteredView = tg.game.toJSON();

    let thrown: Error | undefined;
    try {
      await assertNoHiddenInfoLeak(tg, 1, { gameViewOverride: unfilteredView });
    } catch (e) {
      thrown = e as Error;
    }

    expect(thrown).toBeDefined();
    expect(thrown!.message).toContain('FixtureCard');
    expect(thrown!.message).toContain('seat 1');
  });
});

class AttrStripCard extends Card<PlayerViewStripGame> {
  rank!: string;
}

class PlayerViewStripGame extends Game<PlayerViewStripGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([AttrStripCard]);

    const display = this.create(Space, 'display');
    display.contentsVisible();
    const card = display.create(AttrStripCard, 'attr-strip-card', { rank: 'Q' });
    card.$images = { face: 'assets/face-attr-strip.png', back: 'assets/generic-back.png' };

    this.registerAction(
      Action.create<PlayerViewStripGame>('pass').execute(() => ({ success: true })),
    );

    this.setFlow({
      root: loop({
        while: () => false,
        maxIterations: 10,
        do: eachPlayer({ do: actionStep({ actions: ['pass'] }) }),
      }),
    });
  }

  static override playerView = (
    state: ElementJSON,
    _playerSeat: number | null,
    game: PlayerViewStripGame,
  ): ElementJSON => {
    const card = game.first(AttrStripCard, { name: 'attr-strip-card' });
    if (!card) return state;
    const clone = cloneJson(state);
    const node = findElementJSONById(clone, card.id);
    if (node?.attributes) {
      delete node.attributes.$images;
    }
    return clone;
  };
}

function makePlayerViewStripGame(): TestGame<PlayerViewStripGame> {
  return createTestGame(PlayerViewStripGame, { playerCount: 2, seed: 'dom-leak-02' });
}

describe('assertNoHiddenInfoLeak — static playerView blind spot honored', () => {
  it('does NOT throw on the correctly-transformed (stripped) view', async () => {
    const tg = makePlayerViewStripGame();
    await expect(assertNoHiddenInfoLeak(tg, 1)).resolves.not.toThrow();
  });

  it('THROWS if the playerView-stripped face image is injected back into the render', async () => {
    const tg = makePlayerViewStripGame();
    const card = tg.game.first(AttrStripCard, { name: 'attr-strip-card' })!;

    const leaky = cloneJson(tg.getPlayerView(1).state);
    const node = findElementJSONById(leaky, card.id);
    expect(node).toBeDefined();
    node!.attributes = {
      ...node!.attributes,
      $images: { face: 'assets/face-attr-strip.png', back: 'assets/generic-back.png' },
    };

    await expect(
      assertNoHiddenInfoLeak(tg, 1, {
        gameViewOverride: leaky,
      }),
    ).rejects.toThrow(/hidden-info leak/i);
  });
});

describe('assertNoHiddenInfoLeak — allowlist suppresses a known false positive without masking real leaks', () => {
  it('a coincidental collision between a hidden rank and a visible element id false-positives WITHOUT an allowlist', async () => {
    const tg = makeCardLeakGame();

    const p1Card = tg.game.first(FixtureCard, { name: '1-secret-card' })!;
    const p2Hand = tg.game.first(Hand, { name: 'hand-2' })!;
    p1Card.rank = String(p2Hand.id);

    await expect(assertNoHiddenInfoLeak(tg, 2)).rejects.toThrow(/hidden-info leak/i);
  });

  it('the allowlist predicate suppresses that exact false positive', async () => {
    const tg = makeCardLeakGame();
    const p1Card = tg.game.first(FixtureCard, { name: '1-secret-card' })!;
    const p2Hand = tg.game.first(Hand, { name: 'hand-2' })!;
    const collidingValue = String(p2Hand.id);
    p1Card.rank = collidingValue;

    await expect(
      assertNoHiddenInfoLeak(tg, 2, {
        allow: (marker, ctx) => marker === collidingValue && ctx.attribute === 'rank',
      }),
    ).resolves.not.toThrow();
  });

  it('the same allowlist predicate does NOT mask a real leak (unfiltered override still throws)', async () => {
    const tg = makeCardLeakGame();
    const p1Card = tg.game.first(FixtureCard, { name: '1-secret-card' })!;
    const p2Hand = tg.game.first(Hand, { name: 'hand-2' })!;
    const collidingValue = String(p2Hand.id);
    p1Card.rank = collidingValue;

    const unfilteredView = tg.game.toJSON();

    await expect(
      assertNoHiddenInfoLeak(tg, 2, {
        allow: (marker, ctx) => marker === collidingValue && ctx.attribute === 'rank',
        gameViewOverride: unfilteredView,
      }),
    ).rejects.toThrow(/hidden-info leak/i);
  });
});

class HiddenCard extends Card<AriaLeakGame> {
  rank!: string;
}

class AriaLeakGame extends Game<AriaLeakGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([HiddenCard]);

    // showOnlyTo keeps the card's stable placeholder id, which the injected leak below needs.
    const table = this.create(Space, 'aria-table');
    table.contentsVisible();
    const card = table.create(HiddenCard, 'aria-secret-card', { rank: 'A' });
    card.showOnlyTo(1);

    this.registerAction(
      Action.create<AriaLeakGame>('pass').execute(() => ({ success: true })),
    );

    this.setFlow({
      root: loop({
        while: () => false,
        maxIterations: 10,
        do: eachPlayer({ do: actionStep({ actions: ['pass'] }) }),
      }),
    });
  }
}

function makeAriaLeakGame(): TestGame<AriaLeakGame> {
  return createTestGame(AriaLeakGame, { playerCount: 2, seed: 'dom-leak-aria-01' });
}

describe('assertNoHiddenInfoLeak — CR-01 regression: aria-label/alt/title surfaces are scanned', () => {
  it('does NOT throw on the correctly-redacted view (name absent from the hidden placeholder)', async () => {
    const tg = makeAriaLeakGame();
    await expect(assertNoHiddenInfoLeak(tg, 2)).resolves.not.toThrow();
  });

  it('THROWS when a hidden element leaks its identity ONLY via aria-label/alt/title (not data-*/img-src/style)', async () => {
    const tg = makeAriaLeakGame();
    const card = tg.game.first(HiddenCard, { name: 'aria-secret-card' })!;

    const leaky = cloneJson(tg.getPlayerView(2).state);
    const node = findElementJSONById(leaky, card.id);
    expect(node).toBeDefined();
    expect(node!.attributes?.__hidden).toBe(true);
    node!.name = card.name;

    await expect(
      assertNoHiddenInfoLeak(tg, 2, { gameViewOverride: leaky }),
    ).rejects.toThrow(/hidden-info leak/i);
  });
});

// This file itself runs under jsdom (`// @vitest-environment jsdom`, line 1)

describe('renderAsSeat / assertNoHiddenInfoLeak — WR-03: actionable error outside jsdom', () => {
  it('renderAsSeat throws an actionable error (not "document is not defined") when document is undefined', async () => {
    const tg = makeCardLeakGame();
    const originalDocument = globalThis.document;
    // @ts-expect-error -- deliberately simulating a non-DOM environment
    delete globalThis.document;
    try {
      await expect(renderAsSeat(tg, 1)).rejects.toThrow(/@vitest-environment jsdom/);
    } finally {
      globalThis.document = originalDocument;
    }
  });

  it('assertNoHiddenInfoLeak throws the same actionable error when document is undefined', async () => {
    const tg = makeCardLeakGame();
    const unfilteredView = tg.game.toJSON();
    const originalDocument = globalThis.document;
    // @ts-expect-error -- deliberately simulating a non-DOM environment
    delete globalThis.document;
    try {
      await expect(
        assertNoHiddenInfoLeak(tg, 1, { gameViewOverride: unfilteredView }),
      ).rejects.toThrow(/@vitest-environment jsdom/);
    } finally {
      globalThis.document = originalDocument;
    }
  });
});

describe('preloadSeatRenderer (#354)', () => {
  it('loads the renderer once: every call returns the same promise', () => {
    expect(preloadSeatRenderer()).toBe(preloadSeatRenderer());
  });

  it('throws the same actionable error as a render when document is undefined', () => {
    const originalDocument = globalThis.document;
    // @ts-expect-error -- deliberately simulating a non-DOM environment
    delete globalThis.document;
    try {
      expect(() => preloadSeatRenderer()).toThrow(/@vitest-environment jsdom/);
    } finally {
      globalThis.document = originalDocument;
    }
  });
});

describe('assertNoHiddenInfoLeak — IN-01: over-broad allowlist that masks every marker fails loud', () => {
  it('throws an actionable error when the allow predicate filters out all forbidden markers', async () => {
    const tg = makeCardLeakGame();

    await expect(
      assertNoHiddenInfoLeak(tg, 2, {
        allow: () => true,
      }),
    ).rejects.toThrow(/allowlist masked every marker/i);
  });
});

class SymmetricCard extends Card<SymmetricDeckGame> {}

class SymmetricDeckGame extends Game<SymmetricDeckGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([SymmetricCard]);

    const table = this.create(Space, 'table');
    table.contentsVisible();
    table.create(SymmetricCard, 'Ace');

    const player2 = this.all(Player).find((p) => p.seat === 2)!;
    const hand2 = this.create(Hand, 'hand-2');
    hand2.player = player2;
    hand2.create(SymmetricCard, 'Ace');

    this.registerAction(
      Action.create<SymmetricDeckGame>('pass').execute(() => ({ success: true })),
    );

    this.setFlow({
      root: loop({
        while: () => false,
        maxIterations: 10,
        do: eachPlayer({ do: actionStep({ actions: ['pass'] }) }),
      }),
    });
  }
}

function makeSymmetricDeckGame(): TestGame<SymmetricDeckGame> {
  return createTestGame(SymmetricDeckGame, { playerCount: 2, seed: 'dom-leak-symmetric-01' });
}

describe('assertNoHiddenInfoLeak — TOOL-04 (D20): symmetric-deck (identical-named) siblings', () => {
  it('does NOT false-positive on the visible sibling when only its own "Ace" is on screen', async () => {
    const tg = makeSymmetricDeckGame();
    await expect(assertNoHiddenInfoLeak(tg, 1)).resolves.not.toThrow();
  });

  it('still reports a leak when the hidden "Ace" itself is actually rendered', async () => {
    const tg = makeSymmetricDeckGame();
    const unfilteredView = tg.game.toJSON();

    await expect(
      assertNoHiddenInfoLeak(tg, 1, { gameViewOverride: unfilteredView }),
    ).rejects.toThrow(/hidden-info leak/i);
  });
});

class PrefixCard extends Card<PrefixNameGame> {
  tier?: string;
  motto?: string;
}

class PrefixNameGame extends Game<PrefixNameGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([PrefixCard]);

    const table = this.create(Space, 'table');
    table.contentsVisible();
    // Its short own value "47" sits inside the hidden name and must not cut it apart.
    table.create(PrefixCard, 'AK-47 with Burst Fire', { tier: '47', motto: 'Burst Fire AK-47' });

    const deck = this.create(Space, 'deck');
    deck.contentsHidden();
    deck.create(PrefixCard, 'AK-47');

    this.registerAction(Action.create<PrefixNameGame>('pass').execute(() => ({ success: true })));
    this.setFlow({
      root: loop({ while: () => false, maxIterations: 10, do: eachPlayer({ do: actionStep({ actions: ['pass'] }) }) }),
    });
  }
}

interface PrefixViewNode {
  id?: number;
  name?: string;
  children?: PrefixViewNode[];
}

function prefixBoard(suffix: string, ...announcements: string[]) {
  return defineComponent({
    props: { gameView: { type: Object as PropType<PrefixViewNode | null>, default: null } },
    setup(props) {
      const { announce } = useAnnouncer();
      onMounted(() => announcements.forEach((text) => announce(text)));
      return () => {
        const table = props.gameView?.children?.find((child) => child.name === 'table');
        return h(
          'div',
          (table?.children ?? []).map((card) =>
            h('div', { 'data-element-id': String(card.id), 'data-card': `${card.name}${suffix}` }),
          ),
        );
      };
    },
  });
}

describe('assertNoHiddenInfoLeak — #1720: a visible card whose own name contains a hidden name', () => {
  const makeGame = () => createTestGame(PrefixNameGame, { playerCount: 2, seed: 'dom-leak-prefix-01' });

  it('does not report the visible card drawing its own name', async () => {
    await expect(assertNoHiddenInfoLeak(makeGame(), 2, { component: prefixBoard('') })).resolves.not.toThrow();
  });

  it('does not report a surface made only of the owner\'s own values, where two of them overlap', async () => {
    await expect(assertNoHiddenInfoLeak(makeGame(), 2, { component: prefixBoard(' AK-47') })).resolves.not.toThrow();
  });

  it('still reports the hidden name when that surface shows it beyond the owner\'s own name', async () => {
    await expect(
      assertNoHiddenInfoLeak(makeGame(), 2, { component: prefixBoard(' / next: AK-47') }),
    ).rejects.toThrow(/Hidden-info leak: "AK-47"/);
  });

  it('does not report an announcement of the visible card\'s name', async () => {
    await expect(
      assertNoHiddenInfoLeak(makeGame(), 2, { component: prefixBoard('', 'Player 1 plays AK-47 with Burst Fire') }),
    ).resolves.not.toThrow();
  });

  it('still reports an announcement that names the hidden card beyond the visible name', async () => {
    await expect(
      assertNoHiddenInfoLeak(makeGame(), 2, {
        component: prefixBoard('', 'Player 1 plays AK-47 with Burst Fire, then draws AK-47'),
      }),
    ).rejects.toThrow(/Hidden-info leak: "AK-47".*announced/);
  });
});

class AdversarialCard extends Card<AdversarialSymmetricGame> {}

class AdversarialSymmetricGame extends Game<AdversarialSymmetricGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([AdversarialCard]);

    // showOnlyTo keeps the hidden card's stable placeholder id, which the injected leak below needs.
    const table = this.create(Space, 'adversarial-table');
    table.contentsVisible();
    table.create(AdversarialCard, 'Ace');
    const secret = table.create(AdversarialCard, 'Ace');
    secret.showOnlyTo(2);

    this.registerAction(
      Action.create<AdversarialSymmetricGame>('pass').execute(() => ({ success: true })),
    );

    this.setFlow({
      root: loop({
        while: () => false,
        maxIterations: 10,
        do: eachPlayer({ do: actionStep({ actions: ['pass'] }) }),
      }),
    });
  }
}

function makeAdversarialSymmetricGame(): TestGame<AdversarialSymmetricGame> {
  return createTestGame(AdversarialSymmetricGame, {
    playerCount: 2,
    seed: 'dom-leak-adversarial-01',
  });
}

describe('assertNoHiddenInfoLeak — Task 3 adversarial: elementId-keying cannot be defeated', () => {
  it('a real leak forced into a surface owned by the HIDDEN card\'s own element id STILL throws', async () => {
    const tg = makeAdversarialSymmetricGame();
    const cards = tg.game.all(AdversarialCard);
    const secret = cards.find((c) => !c.isVisibleTo(1))!;
    expect(secret).toBeDefined();

    const leaky = cloneJson(tg.getPlayerView(1).state);
    const node = findElementJSONById(leaky, secret.id);
    expect(node).toBeDefined();
    expect(node!.attributes?.__hidden).toBe(true);
    node!.name = secret.name;

    await expect(
      assertNoHiddenInfoLeak(tg, 1, { gameViewOverride: leaky }),
    ).rejects.toThrow(/hidden-info leak/i);
  });

  it('a leak surface that cannot be attributed to any element (no data-element-id ancestor) STILL throws via the conservative fallback', async () => {
    const tg = makeCardLeakGame();
    const p1Card = tg.game.first(FixtureCard, { name: '1-secret-card' })!;
    const p2Hand = tg.game.first(Hand, { name: 'hand-2' })!;

    // A Hand renders no data-element-id and has no ancestor with one, so this surface is un-attributed.
    p1Card.rank = String(p2Hand.id);

    await expect(assertNoHiddenInfoLeak(tg, 2)).rejects.toThrow(/hidden-info leak/i);
  });
});

class AggregationPiece extends Piece<HexAggregationGame> {}

class AggregationHexCell extends HexCell<HexAggregationGame> {
  q!: number;
  r!: number;
}

class HexAggregationGame extends Game<HexAggregationGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([AggregationPiece, AggregationHexCell]);

    const boardSpace = this.create(Space, 'board-space');
    boardSpace.contentsVisible();

    const hexGrid = boardSpace.create(HexGrid, 'hex-grid');
    hexGrid.contentsVisible();

    const cell = hexGrid.create(AggregationHexCell, 'cell-0-0', { q: 0, r: 0 });
    cell.contentsVisible();

    const piece = cell.create(AggregationPiece, 'SecretScout');
    piece.showOnlyTo(1);

    this.registerAction(
      Action.create<HexAggregationGame>('pass').execute(() => ({ success: true })),
    );

    this.setFlow({
      root: loop({
        while: () => false,
        maxIterations: 10,
        do: eachPlayer({ do: actionStep({ actions: ['pass'] }) }),
      }),
    });
  }
}

function makeHexAggregationGame(): TestGame<HexAggregationGame> {
  return createTestGame(HexAggregationGame, { playerCount: 2, seed: 'dom-leak-hex-agg-01' });
}

describe('assertNoHiddenInfoLeak — CR-01 regression: aggregation leak (hidden piece name folded into an ancestor cell/Space surface)', () => {
  it('does NOT throw on the correctly-redacted view (piece name absent from the hidden placeholder)', async () => {
    const tg = makeHexAggregationGame();
    await expect(assertNoHiddenInfoLeak(tg, 2)).resolves.not.toThrow();
  });

  it('THROWS when the hidden piece leaks its name ONLY via the aggregating cell/Space surface (aria-label/title), not via its own owned surface', async () => {
    const tg = makeHexAggregationGame();
    const piece = tg.game.first(AggregationPiece, { name: 'SecretScout' })!;

    const leaky = cloneJson(tg.getPlayerView(2).state);
    const node = findElementJSONById(leaky, piece.id);
    expect(node).toBeDefined();
    expect(node!.attributes?.__hidden).toBe(true);
    node!.name = piece.name;

    await expect(
      assertNoHiddenInfoLeak(tg, 2, { gameViewOverride: leaky }),
    ).rejects.toThrow(/hidden-info leak/i);
  });
});

class AttackCard extends Card<AnchorIdGame> {
  attack!: number;
}

class AnchorIdGame extends Game<AnchorIdGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([AttackCard]);

    const table = this.create(Space, 'table');
    table.contentsVisible();
    const shown = table.create(AttackCard, 'shown', { attack: 0 });

    const deck = this.create(Space, 'deck');
    deck.contentsHidden();
    // The hidden attack is a digit of the visible card's id, the collision #1925 reported.
    deck.create(AttackCard, 'secret', { attack: Number(String(shown.id)[0]) });

    this.registerAction(Action.create<AnchorIdGame>('pass').execute(() => ({ success: true })));
    this.setFlow({
      root: loop({ while: () => false, maxIterations: 10, do: eachPlayer({ do: actionStep({ actions: ['pass'] }) }) }),
    });
  }
}

function anchoredTableBoard(extraAttrs: (card: PrefixViewNode) => Record<string, string> = () => ({})) {
  return defineComponent({
    props: { gameView: { type: Object as PropType<PrefixViewNode | null>, default: null } },
    setup(props) {
      return () => {
        const table = props.gameView?.children?.find((child) => child.name === 'table');
        return h(
          'div',
          (table?.children ?? []).map((card) => h('div', { ...anchorAttrs({ id: card.id }, 'card'), ...extraAttrs(card) })),
        );
      };
    },
  });
}

describe('assertNoHiddenInfoLeak — #1925: a hidden digit inside a visible card\'s anchor id', () => {
  const makeGame = () => createTestGame(AnchorIdGame, { playerCount: 2, seed: 'dom-leak-anchor-id-01' });

  it('does not report a board that anchors each visible card with anchorAttrs', async () => {
    await expect(assertNoHiddenInfoLeak(makeGame(), 1, { component: anchoredTableBoard() })).resolves.not.toThrow();
  });

  it('still reports the hidden value in an anchor attribute that is not a visible element\'s id', async () => {
    const tg = makeGame();
    const secret = tg.game.first(AttackCard, { name: 'secret' })!;
    const board = anchoredTableBoard(() => ({ 'data-element-id': String(secret.attack) }));
    await expect(assertNoHiddenInfoLeak(tg, 1, { component: board })).rejects.toThrow(/Hidden-info leak: "\d" \(attribute "attack"\)/);
  });

  it('still reports the hidden value in any other data attribute', async () => {
    const tg = makeGame();
    const secret = tg.game.first(AttackCard, { name: 'secret' })!;
    const board = anchoredTableBoard(() => ({ 'data-next-attack': String(secret.attack) }));
    await expect(assertNoHiddenInfoLeak(tg, 1, { component: board })).rejects.toThrow(/Hidden-info leak: "\d" \(attribute "attack"\)/);
  });
});
