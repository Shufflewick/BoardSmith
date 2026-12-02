import { RuleTester } from 'eslint';
import tseslintParser from '@typescript-eslint/parser';
import rule from './no-element-array-state.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslintParser,
    parserOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
    },
  },
});

ruleTester.run('no-element-array-state', rule, {
  valid: [
    {
      code: `
        class Scorer {
          computeNearby(game) {
            const nearby = game.all(Tile);
            return nearby.filter((t) => t.active);
          }
        }
      `,
    },
    // Accepted false negative: with no same-file type evidence, a syntactic rule cannot tell.
    {
      code: `
        class GameState {
          hand;
          setup(source) {
            this.hand = source.getSomething();
          }
        }
      `,
    },
    {
      code: `
        import { Card as BaseCard } from './cards';
        class Equipment extends BaseCard {}
        class Tracker { gear: Equipment[] = []; }
      `,
    },
  ],
  invalid: [
    {
      code: `
        const C = class extends Card {};
        const Hand2 = class extends Space { cards: C[] = []; picked = this.all(Card); };
      `,
      errors: [{ messageId: 'elementArrayField' }, { messageId: 'elementArrayAssignment' }],
    },
    {
      code: `
        class Piece extends GameElement {}
        class Board extends GameElement {
          items: Piece[] = [];
        }
        class Inventory {
          items: string[] = [];
        }
      `,
      errors: [{ messageId: 'elementArrayField', line: 4 }],
    },
    {
      code: `
        class Card extends GameElement {}
        class GameState {
          hand: Card[] = [];
        }
      `,
      errors: [{ messageId: 'elementArrayField' }],
    },
    {
      code: `
        class GameState {
          setup(game) {
            this.captured = game.all(Piece);
          }
        }
      `,
      errors: [{ messageId: 'elementArrayAssignment' }],
    },
    {
      code: `
        class GameState {
          draw(deck) {
            this.top = deck.first(Card);
          }
        }
      `,
      errors: [{ messageId: 'elementArrayAssignment' }],
    },
    ...['Piece', 'Space', 'Card'].map((base) => ({
      code: `
        class Token extends ${base}<MyGame> {}
        class Tracker { discard: Token[] = []; }
      `,
      errors: [{ messageId: 'elementArrayField' as const }],
    })),
    {
      code: `
        class Pawn extends Card {}
        class Card extends Piece<MyGame> {}
        class Tracker { discard: Pawn[] = []; }
      `,
      errors: [{ messageId: 'elementArrayField' as const }],
    },
    ...['Game', 'Player'].flatMap((base) => [
      {
        code: `
          class Mine extends ${base} {}
          class Tracker { seen: Mine[] = []; }
        `,
        errors: [{ messageId: 'elementArrayField' as const }],
      },
      {
        code: `
          class Mine extends ${base} {
            captured = this.all(Card);
          }
        `,
        errors: [{ messageId: 'elementArrayAssignment' as const }],
      },
    ]),
    {
      code: `
        class Card extends Piece<MyGame> {}
        class MyGame extends Game { discard: Card[] = []; }
      `,
      errors: [{ messageId: 'elementArrayField' as const }],
    },
    {
      code: `class MyGame extends Game { pool: GameElement[] = []; }`,
      errors: [{ messageId: 'elementArrayField' as const }],
    },
    ...['GameElement', 'Piece'].map((base) => ({
      code: `
        class Crew extends ${base} {}
        class MyPlayer extends Player { crewRefs: Crew[] = []; }
      `,
      errors: [{ messageId: 'elementArrayField' as const }],
    })),
    {
      code: `
        class BaseGame extends Game {}
        class MyGame extends BaseGame { discard: Card[] = []; }
        class Card extends Piece {}
      `,
      errors: [{ messageId: 'elementArrayField' as const }],
    },
    ...['boardsmith', 'boardsmith/world'].map((source) => ({
      code: `
        import { Card as BaseCard } from '${source}';
        class Equipment extends BaseCard {}
        class Tracker { gear: Equipment[] = []; }
      `,
      errors: [{ messageId: 'elementArrayField' as const }],
    })),
    {
      code: `
        import { Piece as BasePiece } from 'boardsmith';
        class Tracker { guards: BasePiece[] = []; }
      `,
      errors: [{ messageId: 'elementArrayField' as const }],
    },
    ...['Space', 'Piece', 'GameElement'].map((base) => ({
      code: `
        class Equipment extends Piece {}
        class Room extends ${base} { stash: Equipment[] = []; }
      `,
      errors: [{ messageId: 'elementArrayField' as const }],
    })),
    {
      code: `class Board extends GameElement { captured = this.all(Card); }`,
      errors: [{ messageId: 'elementArrayAssignment' as const }],
    },
  ],
});
