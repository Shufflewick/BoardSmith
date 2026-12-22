// skipLink is fixed: npm link would reach outside the temp tree and touch the machine.
import { beforeAll, vi } from 'vitest';
import { join } from 'node:path';
import type { SkillsTarget } from './role-agent-files.js';
import { installSkillsCommand } from './skills-command.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
// The installer copies the skill Markdown from disk; importing it links these suites to it (#1370).
import '../slash-command/skill-markdown.test-helper.js';

// An install writes 145 files, which on a busy machine takes longer than the default limits.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

class SkillsTree {
  project = '';

  get target(): SkillsTarget {
    return { kind: 'project', dir: this.project };
  }

  get root(): string {
    return join(this.project, '.claude', 'skills');
  }

  get agentsRoot(): string {
    return join(this.project, '.agents', 'skills');
  }
}

export function installedSkillsTree(prefix: string): SkillsTree {
  const tree = uninstalledSkillsTree(prefix);
  beforeAll(async () => {
    await installSkillsCommand(tree.target, { skipLink: true });
  });
  return tree;
}

export function uninstalledSkillsTree(prefix: string): SkillsTree {
  const tree = new SkillsTree();
  beforeAll(() => {
    tree.project = tempTree(prefix);
  });
  return tree;
}

export function globalInstallInTempHome(prefix: string): { home: () => string } {
  let home = '';
  beforeAll(async () => {
    home = tempTree(prefix);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await installSkillsCommand({ kind: 'home', dir: home, codexHome: join(home, '.codex') }, { skipLink: true });
    } finally {
      log.mockRestore();
    }
  });
  return { home: () => home };
}
