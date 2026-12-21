// skipLink is fixed: npm link would reach outside the temp tree and touch the machine.
import { afterAll, beforeAll, vi } from 'vitest';
import { join } from 'node:path';
import { installSkillsCommand } from './skills-command.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { stubHome } from '../../testing/home.test-helper.js';
// The installer copies the skill Markdown from disk; importing it links these suites to it (#1370).
import '../slash-command/skill-markdown.test-helper.js';

class SkillsTree {
  project = '';

  get root(): string {
    return join(this.project, '.claude', 'skills');
  }

  get agentsRoot(): string {
    return join(this.project, '.agents', 'skills');
  }
}

function chdirIntoTempTree(prefix: string): SkillsTree {
  const tree = new SkillsTree();
  let origCwd = '';

  beforeAll(() => {
    origCwd = process.cwd();
    tree.project = tempTree(prefix);
    process.chdir(tree.project);
  });

  afterAll(() => {
    process.chdir(origCwd);
  });

  return tree;
}

export function installedSkillsTree(prefix: string): SkillsTree {
  const tree = chdirIntoTempTree(prefix);
  beforeAll(async () => {
    await installSkillsCommand({ local: true, force: true, skipLink: true });
  });
  return tree;
}

export function uninstalledSkillsTree(prefix: string): SkillsTree {
  return chdirIntoTempTree(prefix);
}

export function globalInstallInTempHome(prefix: string): { home: () => string } {
  let home = '';
  beforeAll(async () => {
    home = tempTree(prefix);
    stubHome(home);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await installSkillsCommand({ force: true, skipLink: true });
    } finally {
      log.mockRestore();
    }
  });
  afterAll(() => {
    vi.unstubAllEnvs();
  });
  return { home: () => home };
}
