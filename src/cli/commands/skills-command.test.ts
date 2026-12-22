import { describe, it, expect, beforeAll, vi } from 'vitest';
import { rmSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync, cpSync, symlinkSync, lstatSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { installSkillsCommand, uninstallSkillsCommand, SKILL_NAMES, skillSourceFiles } from './skills-command.js';
import { installedSkillsTree, uninstalledSkillsTree } from './installed-skills.test-helper.js';
import { readBoardsmithVersion } from '../lib/boardsmith-version.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import type { Bot, Views } from '../../stepped/index.js';
import { escapeRegExp } from '../../utils/regexp.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, '..', '..', '..');

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...walk(full).map((p) => join(entry, p)));
    } else {
      out.push(entry);
    }
  }
  return out;
}

const GAME_PROJECT_ARTIFACTS = [
  'rulebook/',
  'chunks/',
  'SKETCH.md',
  'CHUNK.md',
  'DESIGN.md',
  'ASSETS.md',
  'INDEX.md',
  'PROJECT.md',
  'STATE.md',
  'HISTORY.md',
];

const KNOWN_NONEXISTENT_REFS = ['bs-shared/build/light.md'];

function isGameProjectArtifact(stripped: string): boolean {
  if (stripped.endsWith('/...') || stripped === '...') return true;
  if (stripped.includes('<') || stripped.includes('*')) return true;
  if (KNOWN_NONEXISTENT_REFS.includes(stripped)) return true;
  return GAME_PROJECT_ARTIFACTS.some((artifact) => stripped === artifact || stripped.startsWith(artifact));
}

function extractAnchoredRefs(body: string, root: string): string[] {
  const refs: string[] = [];
  const re = new RegExp(`\`(${escapeRegExp(root)}/|\\.\\./)([^\`]*)\``, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    refs.push(m[2]);
  }
  return refs;
}

describe('installSkillsCommand — real install to temp dir (DIST-01, DIST-02)', () => {
  const skills = installedSkillsTree('bs-install-');

  describe('DIST-01', () => {
    it('installs bs- skill family: every bs-<name>/SKILL.md + shared reference tree under bs-shared/', () => {
      for (const name of SKILL_NAMES) {
        expect(existsSync(join(skills.root, name, 'SKILL.md'))).toBe(true);
      }
      expect(existsSync(join(skills.root, 'bs-shared', 'build'))).toBe(true);
      expect(existsSync(join(skills.root, 'bs-shared', 'ingest'))).toBe(true);
      expect(existsSync(join(skills.root, 'bs-shared', 'orchestrate'))).toBe(true);
      expect(existsSync(join(skills.root, 'bs-shared', 'templates'))).toBe(true);
      expect(existsSync(join(skills.root, 'bs-shared', 'aspects'))).toBe(true);
      expect(existsSync(join(skills.root, 'bs-shared', 'verify'))).toBe(true);
      expect(existsSync(join(skills.root, 'bs-shared', 'state-machine.md'))).toBe(true);
      expect(existsSync(join(skills.root, 'bs-shared', 'reporting.md'))).toBe(true);
      expect(existsSync(join(skills.root, 'build'))).toBe(false);
      expect(existsSync(join(skills.root, 'templates'))).toBe(false);
      expect(existsSync(join(skills.root, 'state-machine.md'))).toBe(false);
    });

    it('every entry-point SKILL.md cites bs-shared/reporting.md, so the designer-facing voice is never optional', () => {
      for (const name of SKILL_NAMES) {
        const body = readFileSync(join(skills.root, name, 'SKILL.md'), 'utf-8');
        expect(body, `${name}/SKILL.md must cite bs-shared/reporting.md`).toContain(
          'bs-shared/reporting.md'
        );
      }
    });

    it('176-03: verify/ruling-recheck.md and verify/repair-dispatch.md physically ship under bs-shared/verify/', () => {
      expect(existsSync(join(skills.root, 'bs-shared', 'verify', 'ruling-recheck.md'))).toBe(true);
      expect(existsSync(join(skills.root, 'bs-shared', 'verify', 'repair-dispatch.md'))).toBe(true);
    });

    it('verify/ shared dir contains every file present in src/cli/slash-command/bs/verify/', () => {
      const sourceVerifyDir = join(REPO_ROOT, 'src', 'cli', 'slash-command', 'bs', 'verify');
      const sourceFiles = walk(sourceVerifyDir)
        .filter((f) => f.endsWith('.md'))
        .sort();
      const installedVerifyDir = join(skills.root, 'bs-shared', 'verify');
      const installedFiles = walk(installedVerifyDir).sort();
      expect(installedFiles).toEqual(sourceFiles);
    });

    it.each(['Claude Code', 'Codex and Antigravity'])('no dangling references: every %s SKILL.md path resolves inside its own skills root', (harness) => {
      // Install writes the path the process sees as its working folder, which is the real path.
      const root = realpathSync(harness === 'Claude Code' ? skills.root : skills.agentsRoot);
      let checkedAtLeastOne = false;
      for (const name of SKILL_NAMES) {
        const body = readFileSync(join(root, name, 'SKILL.md'), 'utf-8');
        for (const ref of extractAnchoredRefs(body, root)) {
          // Markdown wraps long code spans; a real path has no whitespace, so collapse wraps first.
          const stripped = ref.replace(/\s+/g, '');
          if (!stripped || isGameProjectArtifact(stripped)) continue;
          checkedAtLeastOne = true;
          const resolved = join(root, stripped);
          expect(
            existsSync(resolved),
            `${name}/SKILL.md references "${ref}" -> expected ${resolved} to exist`
          ).toBe(true);
        }
      }
      expect(checkedAtLeastOne).toBe(true);
    });

    it('installs the same files for Codex and Antigravity, with each ${CLAUDE_SKILL_DIR} written as an absolute path into its own root, which every harness can read', () => {
      expect(walk(skills.agentsRoot).sort()).toEqual(walk(skills.root).sort());
      for (const root of [skills.root, skills.agentsRoot]) {
        for (const file of walk(root)) {
          expect(readFileSync(join(root, file), 'utf-8'), file).not.toContain('${CLAUDE_SKILL_DIR}');
        }
      }
      const gameSkill = readFileSync(join(skills.agentsRoot, 'bs-build-game', 'SKILL.md'), 'utf-8');
      expect(gameSkill).toContain(`${realpathSync(skills.agentsRoot)}/bs-shared/`);
      expect(gameSkill).not.toContain(realpathSync(skills.root));
    });

    it('stamps both roots with the same source hash', () => {
      const stamp = (root: string) => readFileSync(join(root, 'bs-shared', 'SOURCE-HASH'), 'utf-8').split('\n')[0];
      expect(stamp(skills.agentsRoot)).toMatch(/^[0-9a-f]{64}$/);
      expect(stamp(skills.agentsRoot)).toBe(stamp(skills.root));
    });

    it('aspects/index.md resolves via ingest/interview-fallback.md-style ../aspects/ reference within bs-shared/', () => {
      expect(existsSync(join(skills.root, 'bs-shared', 'aspects', 'index.md'))).toBe(true);
      const ingestBody = readFileSync(
        join(skills.root, 'bs-shared', 'ingest', 'interview-fallback.md'),
        'utf-8'
      );
      expect(ingestBody).toContain('../aspects/index.md');
    });

    it('test files excluded: zero *.test.ts anywhere in the installed tree', () => {
      const files = walk(skills.root);
      const testFiles = files.filter((f) => f.endsWith('.test.ts'));
      expect(testFiles).toEqual([]);
    });

    it('no design-game residue: no design-game* file installed and installer source is clean', () => {
      const files = walk(skills.root);
      const designGameFiles = files.filter((f) => f.toLowerCase().includes('design-game'));
      expect(designGameFiles).toEqual([]);

      const installerSource = readFileSync(
        join(REPO_ROOT, 'src', 'cli', 'commands', 'skills-command.ts'),
        'utf-8'
      );
      expect(installerSource).not.toContain('design-game');
    });

    it('no npm link side-effect: install ran with skipLink:true, touching only the temp dir', () => {
      expect(skills.root.startsWith(skills.project)).toBe(true);
      const globalSkillsRoot = join(homedir(), '.claude', 'skills');
      expect(skills.root).not.toBe(globalSkillsRoot);
    });
  });

  describe('DIST-02', () => {
    it('bs-build-bot renamed and repositioned: generate-bot/ and bs-generate-bot/ absent, bs-build-bot/SKILL.md present naming both functions a bot is written as', () => {
      expect(existsSync(join(skills.root, 'generate-bot'))).toBe(false);
      expect(existsSync(join(skills.root, 'bs-generate-bot'))).toBe(false);
      const body = readFileSync(join(skills.root, 'bs-build-bot', 'SKILL.md'), 'utf-8');
      // Typed by Bot's keys, so a new member fails typecheck until listed here and in the skill.
      const members: Record<keyof Bot<unknown, Views>, true> = { fill: true, score: true, candidates: true };
      for (const member of Object.keys(members)) {
        expect(body).toContain(`\`${member}\``);
      }
      expect(body).toContain('searchMove');
      expect(body).toMatch(/late sketch chunk|terminal state|game-end/i);
    });
  });
});

describe('installSkillsCommand — bs- skill handoff contract (no Skill-tool self-dispatch)', () => {
  const skills = installedSkillsTree('bs-install-handoff-');

  it('no bs- skill carries disable-model-invocation (agents must be able to self-invoke)', () => {
    for (const name of SKILL_NAMES) {
      const body = readFileSync(join(skills.root, name, 'SKILL.md'), 'utf-8');
      expect(body, `${name}/SKILL.md must not set disable-model-invocation`).not.toMatch(
        /disable-model-invocation/
      );
    }
  });

  it('no bs- skill instructs a Skill-tool invocation of another bs- skill', () => {
    for (const name of SKILL_NAMES) {
      const body = readFileSync(join(skills.root, name, 'SKILL.md'), 'utf-8');
      const bsSkillViaSkillTool =
        /\bbs-[a-z-]+\b[^.\n]*\bSkill tool\b/i.test(body) ||
        /\bSkill tool\b[^.\n]*\bbs-[a-z-]+\b/i.test(body);
      expect(
        bsSkillViaSkillTool,
        `${name}/SKILL.md must not route to a bs- skill via the Skill tool ` +
          `(hand off by reading the sibling SKILL.md — one implementation, one context)`
      ).toBe(false);
    }
  });

  it('bs-create-game hands off by reading bs-ingest-rules SKILL.md', () => {
    const body = readFileSync(join(skills.root, 'bs-create-game', 'SKILL.md'), 'utf-8');
    expect(body).toContain('bs-ingest-rules/SKILL.md');
  });
});

describe('installSkillsCommand — retires bs-generate-bot (issue #16)', () => {
  const skills = installedSkillsTree('bs-install-retired-');

  it('a plain reinstall (no --force) deletes a leftover bs-generate-bot/ install', async () => {
    const retired = join(skills.root, 'bs-generate-bot');
    mkdirSync(retired, { recursive: true });
    writeFileSync(join(retired, 'SKILL.md'), '---\nname: bs-generate-bot\n---\nstale copy');
    expect(existsSync(join(retired, 'SKILL.md'))).toBe(true);

    await installSkillsCommand({ local: true, skipLink: true });

    expect(existsSync(retired)).toBe(false);
    expect(existsSync(join(skills.root, 'bs-build-bot', 'SKILL.md'))).toBe(true);
  });

  it('uninstall removes a leftover bs-generate-bot/ too', async () => {
    const retired = join(skills.root, 'bs-generate-bot');
    mkdirSync(retired, { recursive: true });
    writeFileSync(join(retired, 'SKILL.md'), 'stale copy');

    await uninstallSkillsCommand({ local: true });

    expect(existsSync(retired)).toBe(false);
    for (const name of SKILL_NAMES) {
      expect(existsSync(join(skills.root, name))).toBe(false);
    }
  });
});

describe('installSkillsCommand: a retired skill it cannot look at is still removed (#1174)', () => {
  const skills = installedSkillsTree('bs-install-retired-loop-');

  it('a plain reinstall removes a leftover bs-generate-bot that links to itself', async () => {
    const retired = join(skills.root, 'bs-generate-bot');
    rmSync(retired, { force: true });
    symlinkSync(retired, retired);
    await installSkillsCommand({ local: true, skipLink: true });
    expect(() => lstatSync(retired)).toThrow(/ENOENT/);
  });

  it('uninstall removes an owned path that links to itself', async () => {
    const retired = join(skills.root, 'bs-generate-bot');
    rmSync(retired, { force: true });
    symlinkSync(retired, retired);
    await uninstallSkillsCommand({ local: true });
    expect(() => lstatSync(retired)).toThrow(/ENOENT/);
  });
});

describe('installSkillsCommand — refreshes skills when their sources changed (#846)', () => {
  const skills = installedSkillsTree('bs-install-upgrade-');

  it('a plain reinstall over an install stamped with the same version but other content rewrites it', async () => {
    const stamp = join(skills.root, 'bs-shared', 'SOURCE-HASH');
    const entry = join(skills.root, 'bs-build-bot', 'SKILL.md');
    writeFileSync(stamp, `${readBoardsmithVersion()}\n`);
    writeFileSync(entry, 'stale copy from earlier sources');

    await installSkillsCommand({ local: true, skipLink: true });

    expect(readFileSync(entry, 'utf-8')).not.toBe('stale copy from earlier sources');
    expect(readFileSync(stamp, 'utf-8').split('\n')[0]).toMatch(/^[0-9a-f]{64}$/);
  });

  it('a plain reinstall over an install of the same sources leaves it alone', async () => {
    const entry = join(skills.root, 'bs-build-bot', 'SKILL.md');
    writeFileSync(entry, 'edited after install');

    await installSkillsCommand({ local: true, skipLink: true });

    expect(readFileSync(entry, 'utf-8')).toBe('edited after install');
  });
});

describe('installSkillsCommand: the absolute paths it writes', () => {
  function installIn(project: string): Promise<void> {
    const origCwd = process.cwd();
    process.chdir(project);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    return installSkillsCommand({ local: true, skipLink: true }).finally(() => {
      log.mockRestore();
      process.chdir(origCwd);
    });
  }
  const sharedPathIn = (project: string) => `${join(realpathSync(project), '.agents', 'skills')}/bs-shared/`;
  const gameSkill = (project: string) => readFileSync(join(project, '.agents', 'skills', 'bs-build-game', 'SKILL.md'), 'utf-8');

  it('a plain reinstall of a project install that moved rewrites its paths to the new place', async () => {
    const first = join(tempTree('bs-install-moved-'), 'game');
    mkdirSync(first);
    await installIn(first);
    const moved = join(tempTree('bs-install-moved-to-'), 'game');
    cpSync(first, moved, { recursive: true });

    await installIn(moved);

    expect(gameSkill(moved)).toContain(sharedPathIn(moved));
    expect(gameSkill(moved)).not.toContain(realpathSync(first));
  });

  it('writes a folder name holding $ characters as it is', async () => {
    const project = join(tempTree('bs-install-dollar-'), 'a$&b$$c');
    mkdirSync(project);
    await installIn(project);
    expect(gameSkill(project)).toContain(sharedPathIn(project));
  });
});

describe('installSkillsCommand — clean reinstall removes orphans (WR-01)', () => {
  const skills = installedSkillsTree('bs-install-orphan-');

  it('a --force reinstall deletes orphaned files left in installer-owned dirs', async () => {
    const orphanShared = join(skills.root, 'bs-shared', 'build', 'orphan-stale.md');
    const orphanSkillFile = join(skills.root, 'bs-ingest-rules', 'orphan-extra.md');
    writeFileSync(orphanShared, 'stale content that no longer exists upstream');
    writeFileSync(orphanSkillFile, 'stale content that no longer exists upstream');
    expect(existsSync(orphanShared)).toBe(true);
    expect(existsSync(orphanSkillFile)).toBe(true);

    await installSkillsCommand({ local: true, force: true, skipLink: true });

    expect(existsSync(orphanShared)).toBe(false);
    expect(existsSync(orphanSkillFile)).toBe(false);

    for (const name of SKILL_NAMES) {
      expect(existsSync(join(skills.root, name, 'SKILL.md'))).toBe(true);
    }
    for (const dir of ['build', 'ingest', 'orchestrate', 'templates', 'aspects', 'verify']) {
      expect(existsSync(join(skills.root, 'bs-shared', dir))).toBe(true);
    }
    expect(existsSync(join(skills.root, 'bs-shared', 'state-machine.md'))).toBe(true);
  });
});

describe('installSkillsCommand — reinstall never deletes an unrelated user skill (WR-01a)', () => {
  const skills = installedSkillsTree('bs-install-collision-');

  it('an unrelated ~/.claude/skills/templates/ dir is NOT deleted by a --force reinstall', async () => {
    const unrelatedSkillDir = join(skills.root, 'templates');
    const unrelatedSkillFile = join(unrelatedSkillDir, 'SKILL.md');
    mkdirSync(unrelatedSkillDir, { recursive: true });
    writeFileSync(unrelatedSkillFile, 'a user skill that has nothing to do with BoardSmith');

    for (const name of ['build', 'ingest', 'aspects']) {
      const dir = join(skills.root, name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'SKILL.md'), `unrelated ${name} skill`);
    }
    const unrelatedRootFile = join(skills.root, 'state-machine.md');
    writeFileSync(unrelatedRootFile, 'an unrelated top-level file');

    await installSkillsCommand({ local: true, force: true, skipLink: true });

    expect(existsSync(unrelatedSkillFile)).toBe(true);
    expect(readFileSync(unrelatedSkillFile, 'utf-8')).toContain('nothing to do with BoardSmith');
    for (const name of ['build', 'ingest', 'aspects']) {
      expect(existsSync(join(skills.root, name, 'SKILL.md'))).toBe(true);
    }
    expect(existsSync(unrelatedRootFile)).toBe(true);

    expect(existsSync(join(skills.root, 'bs-shared', 'templates', 'SKETCH.template.md'))).toBe(true);
    expect(existsSync(join(skills.root, 'bs-shared', 'state-machine.md'))).toBe(true);
  });
});

describe('installSkillsCommand — link detection never fetches from registry (WR-02)', () => {
  it('uses a network-free global-presence probe, not a bare `npx boardsmith` that can fetch', () => {
    const source = readFileSync(
      join(REPO_ROOT, 'src', 'cli', 'commands', 'skills-command.ts'),
      'utf-8'
    );
    // A bare npx boardsmith fetches from the registry when nothing is linked locally.
    expect(source).not.toMatch(/execSync\(\s*['"`]npx/);
    expect(source).toContain('npm ls -g --depth=0 boardsmith');
  });
});

describe('installSkillsCommand — partial install is not misreported as complete (WR-03)', () => {
  const skills = uninstalledSkillsTree('bs-install-partial-');

  beforeAll(() => {
    mkdirSync(join(skills.root, 'bs-ingest-rules'), { recursive: true });
    writeFileSync(join(skills.root, 'bs-ingest-rules', 'SKILL.md'), 'partial interrupted install');
  });

  it('a non-force install over a partial tree completes it instead of short-circuiting', async () => {
    await installSkillsCommand({ local: true, force: false, skipLink: true });

    for (const name of SKILL_NAMES) {
      expect(existsSync(join(skills.root, name, 'SKILL.md'))).toBe(true);
    }
    for (const dir of ['build', 'ingest', 'orchestrate', 'templates', 'aspects', 'verify']) {
      expect(existsSync(join(skills.root, 'bs-shared', dir))).toBe(true);
    }
    expect(existsSync(join(skills.root, 'bs-shared', 'state-machine.md'))).toBe(true);
  });
});

describe('installSkillsCommand — empty shared dir is detected as partial, not complete (WR-03a)', () => {
  const skills = uninstalledSkillsTree('bs-install-emptyshared-');

  beforeAll(() => {
    for (const name of SKILL_NAMES) {
      mkdirSync(join(skills.root, name), { recursive: true });
      writeFileSync(join(skills.root, name, 'SKILL.md'), 'placeholder from interrupted install');
    }
    for (const dir of ['build', 'ingest', 'orchestrate', 'templates', 'aspects', 'verify']) {
      mkdirSync(join(skills.root, 'bs-shared', dir), { recursive: true });
    }
  });

  it('a non-force install over empty shared dirs completes them instead of short-circuiting', async () => {
    await installSkillsCommand({ local: true, force: false, skipLink: true });

    expect(existsSync(join(skills.root, 'bs-shared', 'state-machine.md'))).toBe(true);
    expect(existsSync(join(skills.root, 'bs-shared', 'templates', 'SKETCH.template.md'))).toBe(true);
    expect(existsSync(join(skills.root, 'bs-shared', 'build', 'build.md'))).toBe(true);
    expect(existsSync(join(skills.root, 'bs-shared', 'ingest', 'transcription.md'))).toBe(true);
    expect(existsSync(join(skills.root, 'bs-shared', 'aspects', 'index.md'))).toBe(true);
    expect(existsSync(join(skills.root, 'bs-shared', 'verify', 'source-resolution.md'))).toBe(true);
    expect(existsSync(join(skills.root, 'bs-shared', 'verify', 'source-free-mode.md'))).toBe(true);
  });
});

describe('installSkillsCommand — partial verify/ shared dir is detected and repaired (WR-03a, verify)', () => {
  const skills = installedSkillsTree('bs-install-verify-partial-');

  beforeAll(() => {
    rmSync(join(skills.root, 'bs-shared', 'verify'), { recursive: true, force: true });
    mkdirSync(join(skills.root, 'bs-shared', 'verify'), { recursive: true });
  });

  it('a non-force install repopulates an emptied verify/ shared dir', async () => {
    expect(existsSync(join(skills.root, 'bs-shared', 'verify', 'source-resolution.md'))).toBe(false);
    expect(existsSync(join(skills.root, 'bs-shared', 'verify', 'source-free-mode.md'))).toBe(false);

    await installSkillsCommand({ local: true, force: false, skipLink: true });

    expect(existsSync(join(skills.root, 'bs-shared', 'verify', 'source-resolution.md'))).toBe(true);
    expect(existsSync(join(skills.root, 'bs-shared', 'verify', 'staging-dispatch.md'))).toBe(true);
    expect(existsSync(join(skills.root, 'bs-shared', 'verify', 'source-free-mode.md'))).toBe(true);
  });
});

describe('installSkillsCommand — uninstall removes bs-verify-game with no orphan', () => {
  const skills = installedSkillsTree('bs-install-uninstall-');

  it('uninstall removes bs-verify-game/ and bs-shared/verify/, leaving no orphan', async () => {
    expect(existsSync(join(skills.root, 'bs-verify-game', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(skills.root, 'bs-shared', 'verify', 'source-resolution.md'))).toBe(true);
    expect(existsSync(join(skills.root, 'bs-shared', 'verify', 'source-free-mode.md'))).toBe(true);

    await uninstallSkillsCommand({ local: true });

    expect(existsSync(join(skills.root, 'bs-verify-game'))).toBe(false);
    expect(existsSync(join(skills.root, 'bs-shared'))).toBe(false);
    const remaining = readdirSync(skills.root).filter((entry) => entry.startsWith('bs-'));
    expect(remaining).toEqual([]);
  });
});

describe('installSkillsCommand — SKILL_NAMES has one source of truth (structural drift guard)', () => {
  const SELF_PATH = fileURLToPath(import.meta.url);

  function extractSkillNameLiterals(source: string): Array<{ names: string[]; index: number }> {
    const results: Array<{ names: string[]; index: number }> = [];
    const re = /const SKILL_NAMES\s*=\s*\[\s*((?:'[^']+'\s*,?\s*)+)\]\s*;/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(source)) !== null) {
      const names = [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
      results.push({ names, index: m.index });
    }
    return results;
  }

  function nearestDescribeLabel(source: string, index: number): string {
    const before = source.slice(0, index);
    const matches = [...before.matchAll(/describe\(\s*'([^']+)'/g)];
    return matches.length ? matches[matches.length - 1][1] : '(top-level, no enclosing describe)';
  }

  it('no hardcoded SKILL_NAMES literal in this file diverges from the exported source of truth', () => {
    const source = readFileSync(SELF_PATH, 'utf-8');
    const literals = extractSkillNameLiterals(source);
    const expected = [...SKILL_NAMES].sort();

    for (const { names, index } of literals) {
      const label = nearestDescribeLabel(source, index);
      const found = [...names].sort();
      expect(
        found,
        `A hardcoded "const SKILL_NAMES = [...]" literal has reappeared in describe block ` +
          `"${label}" (file offset ${index}) and has drifted from skills-command.ts's ` +
          `exported SKILL_NAMES. Expected: [${expected.join(', ')}]. Found: [${found.join(', ')}]. ` +
          `Fix: delete the local literal and use the imported SKILL_NAMES instead — it is the ` +
          `single source of truth, derived from SKILL_ENTRY_POINTS.`
      ).toEqual(expected);
    }
  });
});

describe('skillSourceFiles — what the source hash reads (#1048)', () => {
  function sources(): string {
    const tree = tempTree('bs-skill-sources-');
    const dir = join(tree, 'slash-command');
    cpSync(join(REPO_ROOT, 'src', 'cli', 'slash-command'), dir, { recursive: true });
    return dir;
  }

  it('reads every file in the shared folders, dot files included, and leaves test files out', () => {
    const dir = sources();
    writeFileSync(join(dir, 'bs', 'build', 'notes.test.ts'), '');
    writeFileSync(join(dir, 'bs', 'build', '.keep.md'), '');
    const files = skillSourceFiles(dir);
    expect(files).toContain(join('bs', 'build', '.keep.md'));
    expect(files).not.toContain(join('bs', 'build', 'notes.test.ts'));
  });

  it('stops on a link to a folder, naming it, instead of walking into it', () => {
    const dir = sources();
    symlinkSync(join(dir, 'bs'), join(dir, 'bs', 'build', 'loop'));
    expect(() => skillSourceFiles(dir)).toThrow(`${join(dir, 'bs', 'build', 'loop')} is a link to a folder`);
  });
});
