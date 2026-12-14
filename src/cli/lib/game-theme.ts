import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { build as viteBuild, type Rollup } from 'vite';

import { floorBuildOptions } from './browser-floor.js';

// A game's theme.css as Vite builds it for the game, with the files it names carried inside it, for a page that inlines it elsewhere; none when the game has none.
export async function inlinedGameTheme(cwd: string): Promise<string | undefined> {
  const path = join(cwd, 'src', 'ui', 'theme.css');
  if (!existsSync(path)) return undefined;
  const built = (await viteBuild({
    configFile: false,
    root: cwd,
    logLevel: 'silent',
    build: { ...floorBuildOptions, write: false, assetsInlineLimit: () => true, rollupOptions: { input: path } },
  })) as Rollup.RollupOutput;
  // An empty theme.css builds to no stylesheet at all.
  const css = built.output.find((file): file is Rollup.OutputAsset => file.type === 'asset' && file.fileName.endsWith('.css'));
  return css && String(css.source);
}
