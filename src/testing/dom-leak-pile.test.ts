// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { defineComponent, h } from 'vue';
import { Game, Player, Card, Space, Action, actionStep, type GameOptions } from '../engine/index.js';
import { createTestGame } from './test-game.js';
import { assertNoHiddenInfoLeak, preloadSeatRenderer } from './dom-leak.js';

// Loads the renderer's module graph at collection, outside the first test's timeout (#354).
await preloadSeatRenderer();

class PileGame extends Game<PileGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.create(Card, 'BURIEDCARDXYZ').remove();
    const box = this.create(Space, 'box');
    box.create(Card, 'NESTEDCARDXYZ');
    box.remove();
    this.registerAction(Action.create<PileGame>('pass').execute(() => ({ success: true })));
    this.setFlow({ root: actionStep({ actions: ['pass'] }) });
  }
}

const board = (painted: string) =>
  defineComponent({ name: 'PileBoard', setup: () => () => h('div', { class: 'board', 'data-card': painted }) });

const makeGame = () => createTestGame(PileGame, { playerCount: 2, seed: 'pile-leak' });

describe('assertNoHiddenInfoLeak — elements in the pile (#1063)', () => {
  it('catches a piled card the seat cannot see, rendered anyway', async () => {
    const tg = makeGame();
    expect(tg.game.pile.all(Card).map((c) => c.name)).toEqual(['BURIEDCARDXYZ', 'NESTEDCARDXYZ']);
    expect(JSON.stringify(tg.getPlayerView(1).state)).not.toContain('BURIEDCARDXYZ');

    await expect(assertNoHiddenInfoLeak(tg, 1, { component: board('BURIEDCARDXYZ') })).rejects.toThrow(
      /BURIEDCARDXYZ/,
    );
  });

  it('catches a card inside a piled space, not only the pile\'s direct children', async () => {
    const tg = makeGame();
    expect(tg.game.pile._t.children.map((c) => c.name)).not.toContain('NESTEDCARDXYZ');
    expect(JSON.stringify(tg.getPlayerView(1).state)).not.toContain('NESTEDCARDXYZ');

    await expect(assertNoHiddenInfoLeak(tg, 1, { component: board('NESTEDCARDXYZ') })).rejects.toThrow(
      /NESTEDCARDXYZ/,
    );
  });

  it('accepts a board that paints nothing from the pile', async () => {
    await expect(assertNoHiddenInfoLeak(makeGame(), 1, { component: board('OPENVALUE') })).resolves.toBeUndefined();
  });
});
