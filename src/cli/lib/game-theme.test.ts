import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { inlinedGameTheme } from './game-theme.js';

// The smallest PNG there is: a 1x1 transparent pixel.
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

function game(files: Record<string, string | Buffer>): string {
  const cwd = tempTree('bs-game-theme-');
  mkdirSync(join(cwd, 'src', 'ui'), { recursive: true });
  for (const [name, content] of Object.entries(files)) writeFileSync(join(cwd, 'src', 'ui', name), content);
  return cwd;
}

describe('a game theme.css inlined into another page (#2001)', () => {
  it('carries the stylesheets it imports and the files it names inside it, as the game build resolves them', async () => {
    const cwd = game({
      'theme.css': '@import "./more.css";\nhtml[data-theme="dark"] { --bsg-accent: #e0b04a; --game-card-back: url(./back.png); }\n',
      'more.css': ':root { --game-felt: #0b3d2e; }\n',
      'back.png': PIXEL,
    });

    const css = await inlinedGameTheme(cwd);

    expect(css).toContain('--game-felt');
    expect(css).toContain('#e0b04a');
    expect(css).toContain(`url(data:image/png;base64,${PIXEL.toString('base64')})`);
  });

  // Vite's minifier escapes it; a page that inlines the stylesheet relies on that.
  it('leaves nothing in it that could close the page\'s style element', async () => {
    const css = await inlinedGameTheme(game({ 'theme.css': ':root { --game-quote: "</style><b>"; }\n' }));

    expect(css).not.toMatch(/<\/style/i);
    expect(css).toContain('--game-quote');
  });

  it('gives no stylesheet for a game without theme.css, or with an empty one', async () => {
    expect(await inlinedGameTheme(game({}))).toBeUndefined();
    expect(await inlinedGameTheme(game({ 'theme.css': '' }))).toBeUndefined();
  });
});
