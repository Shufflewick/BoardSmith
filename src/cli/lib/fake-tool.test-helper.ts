import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// A package, not a .bin shim, since boardsmith runs a workspace tool's package script under node (#2098).
export function writeFakeTool(project: string, tool: string, script: string, manifest: Record<string, unknown> = {}): void {
  const dir = join(project, 'node_modules', tool);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: tool, bin: { [tool]: 'fake.cjs' }, ...manifest }));
  writeFileSync(join(dir, 'fake.cjs'), script);
}
