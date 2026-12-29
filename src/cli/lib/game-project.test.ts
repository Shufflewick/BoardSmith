import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, beforeEach } from 'vitest';
import {
  requireGameProject,
  requireGameProjectManifests,
  resolveRulesDir,
  requireRulesIndex,
  projectUiProblem,
  requireProjectUi,
} from './game-project.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';

describe('game-project guards', () => {
  let projectDir: string;

  beforeEach(() => {
    projectDir = tempTree('bs-game-project-');
  });

  describe('requireGameProject', () => {
    it('returns the manifest path when the project has one', () => {
      writeFileSync(join(projectDir, 'boardsmith.json'), '{"name":"x"}');
      expect(requireGameProject(projectDir)).toBe(join(projectDir, 'boardsmith.json'));
    });

    it('throws naming the directory and the missing manifest (#733)', () => {
      expect(() => requireGameProject(projectDir)).toThrow(
        `${projectDir} has no boardsmith.json, so it is not a BoardSmith game project. Run this in the game's directory.`,
      );
    });
  });

  describe('requireGameProjectManifests', () => {
    it('parses both manifests', () => {
      writeFileSync(join(projectDir, 'boardsmith.json'), '{"name":"x","displayName":"X"}');
      writeFileSync(join(projectDir, 'package.json'), '{"name":"x","version":"1.2.3"}');

      const { configPath, config, pkg } = requireGameProjectManifests(projectDir);

      expect(configPath).toBe(join(projectDir, 'boardsmith.json'));
      expect(config.displayName).toBe('X');
      expect(pkg.version).toBe('1.2.3');
    });

    it('throws when boardsmith.json is missing, before it ever looks for package.json', () => {
      writeFileSync(join(projectDir, 'package.json'), '{"version":"1.0.0"}');
      expect(() => requireGameProjectManifests(projectDir)).toThrow(/has no boardsmith\.json/);
    });

    it('throws when package.json is missing, and says where a version comes from', () => {
      writeFileSync(join(projectDir, 'boardsmith.json'), '{"name":"x"}');
      expect(() => requireGameProjectManifests(projectDir)).toThrow(/package\.json not found[\s\S]*version/);
    });
  });

  describe('resolveRulesDir', () => {
    it('defaults to src/rules', () => {
      expect(resolveRulesDir(projectDir, {})).toBe(join(projectDir, 'src', 'rules'));
    });

    it('resolves a declared paths.rules against the project directory', () => {
      expect(resolveRulesDir(projectDir, { paths: { rules: 'rules' } })).toBe(
        join(projectDir, 'rules'),
      );
    });
  });

  describe('requireRulesIndex', () => {
    it('returns the index path when the rules exist', () => {
      const rulesDir = join(projectDir, 'src', 'rules');
      mkdirSync(rulesDir, { recursive: true });
      writeFileSync(join(rulesDir, 'index.ts'), 'export const gameDefinition = {};');

      expect(requireRulesIndex(rulesDir)).toBe(join(rulesDir, 'index.ts'));
    });

    it('throws naming the path it looked at, the export it wanted and paths.rules', () => {
      const rulesDir = join(projectDir, 'custom', 'rules');
      expect(() => requireRulesIndex(rulesDir)).toThrow(join(rulesDir, 'index.ts'));
      expect(() => requireRulesIndex(rulesDir)).toThrow(/exports the game[\s\S]*"paths\.rules"/);
    });
  });

  describe('requireProjectUi (#556)', () => {
    const touch = (path: string) => {
      mkdirSync(join(projectDir, path, '..'), { recursive: true });
      writeFileSync(join(projectDir, path), '');
    };

    it('a table or world game needs no UI of its own', () => {
      expect(projectUiProblem(projectDir, { backend: 'table' })).toBeUndefined();
      expect(() => requireProjectUi(projectDir, { backend: 'world' })).not.toThrow();
    });

    it('a real-time game must define its board, controls and input', () => {
      expect(projectUiProblem(projectDir, { backend: 'realtime' })).toBe(
        `A real-time game defines its board, controls and input in ${join(projectDir, 'src/ui/index.ts')}, which does not exist. Create it with \`export default defineUi<typeof realtimeGame>({ board, controls, input });\`.`,
      );
      touch('src/ui/index.ts');
      expect(() => requireProjectUi(projectDir, { backend: 'realtime' })).not.toThrow();
    });
  });
});
