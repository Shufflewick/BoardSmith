import { ESLint, type Linter } from 'eslint';
import { tempTree } from '../testing/temp-tree.test-helper.js';

export async function enabledRules(config: Linter.Config[], file: string): Promise<string[]> {
  const eslint = new ESLint({ cwd: tempTree('bs-eslint-config-'), overrideConfigFile: true, overrideConfig: [{ files: ['**/*.ts', '**/*.vue'] }, ...config] });
  const resolved = (await eslint.calculateConfigForFile(file)) as Linter.Config;
  return Object.entries(resolved.rules ?? {})
    .filter(([name, level]) => name.startsWith('@boardsmith/engine/') && ![0, 'off'].includes(Array.isArray(level) ? level[0] : level!))
    .map(([name]) => name)
    .sort();
}
