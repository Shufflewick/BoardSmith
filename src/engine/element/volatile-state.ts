import { Player } from '../player/player.js';
import { readDynamicAttribute } from './game-element.js';
import { PersistentMap } from './persistent-map.js';
import { isEngineOwnedGameField } from './engine-owned-fields.js';
import type { Game } from './game.js';

// Arrays are never proxied: that would make a property's identity and a snapshot's shape depend on NODE_ENV.

export function checkForVolatileState(game: Game): void {
  const warnings: string[] = [];

  for (const key of Object.keys(game)) {
    if (isEngineOwnedGameField(key)) continue;
    if (key.startsWith('_')) continue;

    const value = readDynamicAttribute(game, key);

    if (value instanceof Map && !(value instanceof PersistentMap)) {
      warnings.push(
        `  ⚠️  game.${key} is a Map - will be reset on HMR.\n` +
        `      Use: ${key} = this.persistentMap('${key}') for persistent state,\n` +
        `      or store data as element children.`
      );
    }

    if (value instanceof Set) {
      warnings.push(
        `  ⚠️  game.${key} is a Set - will be reset on HMR.\n` +
        `      Consider using a PersistentMap or element children instead.`
      );
    }
  }

  for (const player of game.all(Player)) {
    for (const key of Object.keys(player)) {
      if (key.startsWith('_')) continue;
      if (['seat', 'name', 'game', 'score'].includes(key)) continue;

      const value = readDynamicAttribute(player, key);

      if (value instanceof Map) {
        warnings.push(
          `  ⚠️  player.${key} is a Map - will be reset on HMR.\n` +
          `      Consider using game.persistentMap() or element children.`
        );
      }

      if (value instanceof Set) {
        warnings.push(
          `  ⚠️  player.${key} is a Set - will be reset on HMR.\n` +
          `      Consider using game.persistentMap() or element children.`
        );
      }
    }
  }

  if (warnings.length > 0) {
    console.warn(
      '\n🔥 BoardSmith HMR Warning: Detected volatile state that won\'t survive hot reload:\n\n' +
      warnings.join('\n\n') +
      '\n\n  Learn more: https://boardsmith.dev/docs/hmr-state\n'
    );
  }
}
