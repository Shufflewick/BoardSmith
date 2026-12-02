import { RuleTester } from 'eslint';
import tseslintParser from '@typescript-eslint/parser';
import rule from './no-element-identity-comparison.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslintParser,
    parserOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
    },
  },
});

ruleTester.run('no-element-identity-comparison', rule, {
  valid: [
    {
      code: `
        class Card extends GameElement {}
        function f(card1: Card, card2: Card) {
          return card1.id === card2.id;
        }
      `,
    },
    {
      code: `function f(count: number) { return count === 3; }`,
    },
    {
      code: `function f(name: string) { return name === 'x'; }`,
    },
    // Accepted false negative: untyped operands with no same-file evidence are not flagged.
    {
      code: `function f(a, b) { return a === b; }`,
    },
    {
      code: `
        class Card extends GameElement {}
        function usesElementCard(card: Card, other: Card) {
          return card.id === other.id;
        }
        function usesStringCard(card: string, other: string) {
          return card === other;
        }
      `,
    },
  ],
  invalid: [
    {
      code: `
        const C = class extends Card {};
        function f(a: C, b: C) { return a === b; }
      `,
      output: `
        const C = class extends Card {};
        function f(a: C, b: C) { return a.id === b.id; }
      `,
      errors: [{ messageId: 'identityComparison' }],
    },
    {
      code: `
        import { Card as BaseCard } from 'boardsmith';
        function f(a: BaseCard, b: BaseCard) { return a === b; }
      `,
      output: `
        import { Card as BaseCard } from 'boardsmith';
        function f(a: BaseCard, b: BaseCard) { return a.id === b.id; }
      `,
      errors: [{ messageId: 'identityComparison' }],
    },
    {
      code: `
        class Card extends GameElement {}
        function f(card1: Card, card2: Card) {
          return card1 === card2;
        }
      `,
      output: `
        class Card extends GameElement {}
        function f(card1: Card, card2: Card) {
          return card1.id === card2.id;
        }
      `,
      errors: [{ messageId: 'identityComparison' }],
    },
    {
      code: `function f(a: GameElement, b: GameElement) { return a !== b; }`,
      output: `function f(a: GameElement, b: GameElement) { return a.id !== b.id; }`,
      errors: [{ messageId: 'identityComparison' }],
    },
    {
      code: `
        class Card extends GameElement {}
        function f(hand: Card[], card: Card) {
          return hand.includes(card);
        }
      `,
      errors: [{ messageId: 'identityIncludes' }],
    },
    {
      code: `
        function f(board, card) {
          const hand = board.all(Card);
          return hand.includes(card);
        }
      `,
      errors: [{ messageId: 'identityIncludes' }],
    },
    ...['Piece', 'Space', 'Card'].map((base) => ({
      code: `
        class Token extends ${base}<MyGame> {}
        const same = (a: Token, b: Token) => a === b;
      `,
      output: `
        class Token extends ${base}<MyGame> {}
        const same = (a: Token, b: Token) => a.id === b.id;
      `,
      errors: [{ messageId: 'identityComparison' as const }],
    })),
    {
      code: `
        class Pawn extends Card {}
        class Card extends Piece<MyGame> {}
        const same = (a: Pawn, b: Pawn) => a === b;
      `,
      output: `
        class Pawn extends Card {}
        class Card extends Piece<MyGame> {}
        const same = (a: Pawn, b: Pawn) => a.id === b.id;
      `,
      errors: [{ messageId: 'identityComparison' as const }],
    },
    ...['Game', 'Player'].map((base) => ({
      code: `
        class Mine extends ${base} {}
        const same = (a: Mine, b: Mine) => a === b;
      `,
      output: `
        class Mine extends ${base} {}
        const same = (a: Mine, b: Mine) => a.id === b.id;
      `,
      errors: [{ messageId: 'identityComparison' as const }],
    })),
  ],
});
