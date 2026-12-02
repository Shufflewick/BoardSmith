import { RuleTester } from 'eslint';
import tseslintParser from '@typescript-eslint/parser';
import rule from './no-engine-field-shadow.js';
import { describeEngineFieldShadow } from '../../engine/element/engine-owned-fields.js';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslintParser,
    parserOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
    },
  },
});

const shadow = (owner: string, field: string) => ({
  message: describeEngineFieldShadow(owner, field),
});

ruleTester.run('no-engine-field-shadow', rule, {
  valid: [
    {
      code: `
        class MyGame extends Game<MyGame, MyPlayer> {
          discardPile!: Pile;
          constructor(options) {
            super(options);
            this.discardPile = this.create(Pile, 'discardPile');
          }
        }
      `,
    },
    {
      code: `
        class MyGame extends Game {
          setup() {
            this.settings.variant = 'short';
            this.messages.length;
            const roll = this.random();
            this.pile.all();
          }
        }
      `,
    },
    {
      code: `
        class Tableau extends Space {
          pile!: Pile;
          phase = 'draw';
          constructor() { super(); this.random = 3; }
        }
      `,
    },
    {
      code: `
        class MyGame extends Game {
          setup() {
            const helper = { run: function () { this.pile = 1; } };
          }
        }
      `,
    },
    {
      code: `
        class MyGame extends Game {
          constructor(options) { super(options); this.$direction = 'row'; }
        }
      `,
    },
  ],

  invalid: [
    {
      code: `
        class MyGame extends Game<MyGame, MyPlayer> {
          pile!: Pile;
          constructor(options) {
            super(options);
            this.pile = this.create(Pile, 'pile');
          }
        }
      `,
      errors: [shadow('MyGame', 'pile'), shadow('MyGame', 'pile')],
    },
    {
      code: `class MyGame extends Game { phase = 'draw'; }`,
      errors: [shadow('MyGame', 'phase')],
    },
    {
      code: `class MyGame extends Game { declare settings: MySettings; }`,
      errors: [shadow('MyGame', 'settings')],
    },
    {
      code: `class MyGame extends Game { get messages() { return []; } random() { return 4; } }`,
      errors: [shadow('MyGame', 'messages'), shadow('MyGame', 'random')],
    },
    {
      code: `
        class MyGame extends Game {
          setup() { this.registerActions(() => { this.messages = []; }); }
        }
      `,
      errors: [shadow('MyGame', 'messages')],
    },
    {
      code: `
        class BaseGame extends Game {}
        class MyGame extends BaseGame { tutorialProgress = new Map(); }
      `,
      errors: [shadow('MyGame', 'tutorialProgress')],
    },
    {
      code: `
        class MyGame extends BaseGame { random = () => 4; }
        class BaseGame extends Game {}
      `,
      errors: [shadow('MyGame', 'random')],
    },
    {
      code: `const MyGame = class extends Game { 'pile' = null; };`,
      errors: [shadow('MyGame', 'pile')],
    },
    {
      code: `
        import { Game as BaseGame } from 'boardsmith';
        class MyGame extends BaseGame { pile = null; }
      `,
      errors: [shadow('MyGame', 'pile')],
    },
    {
      code: `
        const BaseGame = class extends Game {};
        export default class extends BaseGame { phase = 'draw'; }
      `,
      errors: [shadow('This Game subclass', 'phase')],
    },
  ],
});
