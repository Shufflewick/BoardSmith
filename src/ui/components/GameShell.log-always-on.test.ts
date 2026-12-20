// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// Links the files this test reads by path, so `--changed` runs it when one alone changes; nothing loads (#1418).
import.meta.glob(['./GameShell.vue', './PlayShell.vue']);

const HERE = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(HERE, 'GameShell.vue'), 'utf8');
const shellSource = readFileSync(join(HERE, 'PlayShell.vue'), 'utf8');

describe('game log cannot be suppressed by a game', () => {
  it('exposes no showHistory prop', () => {
    expect(
      source,
      'GameShell must not offer a way to hide the game log. A game that needs a seat ' +
        'to see less uses game.messageTo() to control what enters the log.',
    ).not.toMatch(/showHistory/);
    expect(shellSource).not.toMatch(/showHistory/);
  });

  it('gates GameHistory only on a backend with no log and the player\'s own rail collapse', () => {
    expect(shellSource).toMatch(/<GameHistory\s+v-if="logShown"/);
    const gate = shellSource.match(/const logShown = computed\(\(\) => (.+)\);/);
    expect(gate, 'GameHistory must still render conditionally on layout only').not.toBeNull();
    expect(
      gate![1],
      'the only gates on the log are a backend that keeps none (messages: null) and the viewport / the player\'s own sidebar collapse',
    ).toBe('props.messages !== null && !railDrawn.value');
    expect(shellSource).toMatch(/const railDrawn = computed\(\(\) => !props\.isCompact && \(railed\.value \|\| shortLandscape\.value\)\);/);
  });

  it('still mounts the history ref the copy/clear controls depend on', () => {
    expect(shellSource).toMatch(/ref="historyPanel"/);
    expect(source).toMatch(/@copy-history/);
    expect(source).toMatch(/@clear-history/);
  });
});
