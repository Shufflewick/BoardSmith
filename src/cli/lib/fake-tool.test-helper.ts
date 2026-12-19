import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Installs a stand-in for a workspace tool (vitest, vue-tsc, stylelint) as the package boardsmith runs it from:
 * node_modules/<tool>/package.json naming a CommonJS script, which runs under this node (#2098).
 */
export function writeFakeTool(project: string, tool: string, script: string, manifest: Record<string, unknown> = {}): void {
  const dir = join(project, 'node_modules', tool);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: tool, bin: { [tool]: 'fake.cjs' }, ...manifest }));
  writeFileSync(join(dir, 'fake.cjs'), script);
}
