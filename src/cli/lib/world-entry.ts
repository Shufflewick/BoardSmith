// The entry is always written, so a missing world.html on the platform means a broken publish, never a game without a UI (#170).
import { existsSync } from 'fs';
import { mkdir, writeFile } from 'fs/promises';
import { dirname, join } from 'path';
import { escapeHtml, type GeneratedFile } from './project-scaffold.js';

export const WORLD_ENTRY_HTML = 'world.html';

export const WORLD_ENTRY_MAIN = join('src', 'world-main.ts');

function generateWorldHtml(displayName: string): string {
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <title>${escapeHtml(displayName)}</title>
    <style>
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body { height: 100%; }
    </style>
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="/src/world-main.ts"></script>
  </body>
</html>
`;
}

function generateWorldMainTs(displayName: string): string {
  return `import { createApp, h } from 'vue';
import { WorldShell } from 'boardsmith/ui';
import uis from './ui/uis.js';

createApp({
  render: () => h(WorldShell, { uis, displayName: ${JSON.stringify(displayName)} }),
}).mount('#app');
`;
}

export function worldEntryFiles(displayName: string): GeneratedFile[] {
  return [
    { path: WORLD_ENTRY_HTML, content: generateWorldHtml(displayName) },
    { path: WORLD_ENTRY_MAIN, content: generateWorldMainTs(displayName) },
  ];
}

export async function ensureWorldEntry(
  cwd: string,
  displayName: string,
): Promise<{ created: string[] }> {
  const created: string[] = [];
  for (const file of worldEntryFiles(displayName)) {
    const full = join(cwd, file.path);
    if (existsSync(full)) continue;
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, file.content);
    created.push(file.path);
  }
  return { created };
}
