import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Game, GAME_ROOT_FIELD_AUDIENCE, constructGame, type GameOptions } from './game.js';
import type { TutorialProgress } from '../tutorial/types.js';
import { Space } from './space.js';
import { ENGINE_OWNED_GAME_FIELDS, describeEngineFieldShadow } from './engine-owned-fields.js';
import { createTestGame, TestGame } from '../../testing/test-game.js';
import { Action } from '../action/index.js';
import { actionStep } from '../flow/index.js';
import { posixRelative } from '../../cli/lib/posix-path.js';

// Links the files this check reads, so `vitest run --changed` runs it when only one changes; nothing loads (#1504).
import.meta.glob(['/src/**/*.{ts,vue}', '!**/*.test.ts']);

class Zone extends Space {}

class ShadowsPileGame extends Game<ShadowsPileGame> {
  // `declare` compiles to nothing (TS2612's advice), so only the assignment below replaces the engine's value.
  declare pile: Zone;
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Zone]);
    this.pile = this.create(Zone, 'pile');
  }
}

class InitializesTutorialProgressGame extends Game<InitializesTutorialProgressGame> {
  // A field initializer: TypeScript accepts an overwrite that has one.
  tutorialProgress: Map<number, TutorialProgress> = new Map();
}

class ReplacesSettingsGame extends Game<ReplacesSettingsGame> {
  constructor(options: GameOptions) {
    super(options);
    this.settings = { variant: 'short' };
  }
}

class WellBehavedGame extends Game<WellBehavedGame> {
  discardPile!: Zone;
  scores = this.persistentMap<string, number>('scores');
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Zone]);
    this.discardPile = this.create(Zone, 'discardPile');
    this.message('Setting up');
    this.settings.variant = 'standard';
    this.registerActions(Action.create('pass').execute(() => {}));
    this.setFlow({ root: actionStep({ actions: ['pass'] }) });
  }
}

describe('ENGINE_OWNED_GAME_FIELDS (#346)', () => {
  it('names exactly the engine fields a bare Game carries, less the layout fields a game may set', () => {
    const bare = new Game({ playerCount: 2 });
    const authorSettable = Object.keys(GAME_ROOT_FIELD_AUDIENCE).filter(
      (key) => GAME_ROOT_FIELD_AUDIENCE[key] === 'public',
    );
    const engineKeys = Object.keys(bare).filter((key) => !authorSettable.includes(key));
    expect(Object.keys(ENGINE_OWNED_GAME_FIELDS).sort()).toEqual(engineKeys.sort());
  });

  it('includes every field Game declares unserializable', () => {
    for (const name of Game.unserializableAttributes) {
      expect(Object.keys(ENGINE_OWNED_GAME_FIELDS), name).toContain(name);
    }
  });
});

describe('constructGame refuses a subclass that shadows an engine field (#346)', () => {
  it('refuses a zone named `pile`, naming the class and the field and suggesting a rename', () => {
    expect(() => constructGame(ShadowsPileGame, { playerCount: 2 })).toThrow(
      describeEngineFieldShadow('ShadowsPileGame', 'pile'),
    );
  });

  it('says what goes wrong and how to fix it', () => {
    const message = describeEngineFieldShadow('ShadowsPileGame', 'pile');
    expect(message).toContain('ShadowsPileGame');
    expect(message).toContain('"pile"');
    expect(message).toContain('restore');
    expect(message).toMatch(/Rename/);
    expect(message).toContain('"myPile"');
  });

  it('refuses a field initializer for `tutorialProgress`', () => {
    expect(() => constructGame(InitializesTutorialProgressGame, { playerCount: 2 })).toThrow('"tutorialProgress"');
  });

  it('refuses an assignment to `settings`', () => {
    expect(() => constructGame(ReplacesSettingsGame, { playerCount: 2 })).toThrow('"settings"');
  });

  it('constructs a game that only uses the engine APIs a constructor calls', () => {
    const game = constructGame(WellBehavedGame, { playerCount: 2 });
    expect(game).toBeInstanceOf(WellBehavedGame);
    expect(game.discardPile.name).toBe('discardPile');
  });
});

describe('every hosted path refuses the shadow (#346)', () => {
  it('TestGame (and so GameRunner) refuses it before the game can be played', () => {
    expect(() => createTestGame(ShadowsPileGame, { playerCount: 2 })).toThrow('"pile"');
  });
});

describe('the engine builds every game through constructGame (#346)', () => {
  // The refusal runs only where the engine constructs a game, so a bare `new GameClass(...)` skips it.
  it('has exactly one `new ...GameClass(...)`, the one inside constructGame', () => {
    const srcRoot = fileURLToPath(new URL('../../', import.meta.url));
    const offenders: string[] = [];
    const visit = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== 'node_modules') visit(full);
          continue;
        }
        if (!/\.(ts|vue)$/.test(entry.name) || /\.test(-helper)?\.ts$/.test(entry.name)) continue;
        readFileSync(full, 'utf8').split('\n').forEach((line, i) => {
          if (/^\s*(\*|\/\/)/.test(line)) return;
          // Not preceded by a backtick: an error message may quote the call.
          if (/(?<!`)\bnew\s+[\w.]*\b[Gg]ameClass\s*\(/.test(line)) {
            offenders.push(`${posixRelative(srcRoot, full)}:${i + 1}`);
          }
        });
      }
    };
    visit(srcRoot);
    expect(offenders.map((site) => site.replace(/:\d+$/, ''))).toEqual(['engine/element/game.ts']);
  });
});
