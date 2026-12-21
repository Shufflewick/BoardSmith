import { describe, it, expect, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Command } from 'commander';
import { createProgram } from './cli.js';
import { createPipelineProgram } from './pipeline-cli.js';
import { SKILL_NAMES } from './commands/skills-command.js';
import { globalInstallInTempHome, installedSkillsTree } from './commands/installed-skills.test-helper.js';

function subcommandPaths(command: Command, parents: string[] = []): string[] {
  return command.commands.flatMap((sub) => {
    const path = [...parents, sub.name()];
    return [...(path.length > 1 ? [path.join(' ')] : []), ...subcommandPaths(sub, path)];
  });
}

describe('the command tree (#348)', () => {
  it('attaches every subcommand to the command it belongs to', () => {
    expect(subcommandPaths(createProgram())).toEqual(['skills install', 'skills uninstall']);
  });
});

describe('commands that are steps of another command (#534)', () => {
  it('has no ingest-relabel: ingest-gaps relabels first, so a separate command is one to forget', () => {
    expect(createPipelineProgram().commands.map((c) => c.name())).not.toContain('ingest-relabel');
  });
});

describe('the author CLI and the pipeline CLI (#2059)', () => {
  it('share no command, so each command has one home', () => {
    const author = createProgram().commands.map((c) => c.name());
    expect(createPipelineProgram().commands.map((c) => c.name()).filter((name) => author.includes(name))).toEqual([]);
  });

  it('nests no pipeline command', () => {
    expect(subcommandPaths(createPipelineProgram())).toEqual([]);
  });
});

describe('boardsmith test has no authored-test selection (#986)', () => {
  it('offers no --selection: verify runs the related tests, so nothing reads a selection', () => {
    const test = createProgram().commands.find((c) => c.name() === 'test')!;
    expect(test.options.map((o) => o.long)).not.toContain('--selection');
  });
});

describe('boardsmith test writes no verdict file (#1741)', () => {
  it('offers no --verdict-file: the merge script that read it is retired, so nothing reads the file', () => {
    const test = createProgram().commands.find((c) => c.name() === 'test')!;
    expect(test.options.map((o) => o.long)).not.toContain('--verdict-file');
  });
});

function flagsOf(name: string, program: Command = createProgram()): string[] {
  const command = program.commands.find((c) => c.name() === name);
  if (!command) throw new Error(`${program.name()} has no "${name}" command`);
  return command.options.map((o) => o.flags);
}

describe('ledger commands take exactly their own options, so none grows a bypass flag', () => {
  it.each([
    ['verify-derive-check', ['--project <dir>', '--json']],
    ['verify-derive-record', ['--project <dir>', '--slice-path <path>', '--enumerator-a <file>', '--enumerator-b <file>', '--reconciler <file>', '--json']],
    ['verify-example-replay', ['--project <dir>', '--json', '--chunk <slug>', '--recheck-unexecutable']],
    ['verify-example-record', ['--project <dir>', '--slice-path <path>', '--extraction <file>', '--translations <file>', '--chunk <slug>', '--json']],
    ['verify-example-translate', ['--project <dir>', '--slice-path <path>', '--extraction <file>', '--chunk <slug>', '--json']],
    ['verify-example-emit', ['--project <dir>', '--chunk <slug>', '--json']],
    ['verify-example-run', ['--project <dir>', '--chunk <slug>', '--json']],
    ['chunk-gate-transition', ['--project <dir>', '--by <designer>', '--json']],
    ['chunk-check', ['--project <dir>', '--json']],
    ['verify-impact-gate', ['--project <dir>', '--run-id <id>', '--json']],
    ['verify-impact-adjudicate', ['--project <dir>', '--run-id <id>', '--pair-id <id>', '--outcome <resolved|UNADJUDICATED>', '--decision <text>', '--citation <text>', '--rationale <text>', '--json']],
    ['verify-impact-apply', ['--project <dir>', '--run-id <id>', '--json']],
    ['verify-impact-status', ['--project <dir>', '--run-id <id>', '--json']],
  ])('%s', (name, flags) => {
    expect(flagsOf(name, createPipelineProgram())).toEqual(flags);
  });
});

describe('init has no template option (CLIX-05)', () => {
  it('offers no --template or -t: the flag was a silent no-op, so it was removed', () => {
    expect(flagsOf('init').filter((flags) => /--template|-t\b/.test(flags))).toEqual([]);
  });
});

describe('boardsmith skills uninstall --local (#348)', () => {
  const skills = installedSkillsTree('bs-cli-skills-uninstall-');

  // HOME is a temp tree, so an uninstall that ran globally would show there.
  const tempHome = globalInstallInTempHome('bs-cli-skills-uninstall-home-');

  it('removes the project\'s bs- skills and leaves the global ones alone', async () => {
    const globalRoot = join(tempHome.home(), '.claude', 'skills');
    for (const root of [skills.root, globalRoot]) {
      for (const name of SKILL_NAMES) expect(existsSync(join(root, name))).toBe(true);
    }

    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await createProgram().parseAsync(['skills', 'uninstall', '--local'], { from: 'user' });
    } finally {
      log.mockRestore();
    }

    for (const name of SKILL_NAMES) {
      expect(existsSync(join(skills.root, name)), `${name} was left in the project`).toBe(false);
      expect(existsSync(join(globalRoot, name)), `${name} was removed globally`).toBe(true);
    }
  });
});

describe('a word no command takes is an error (#1870)', () => {
  it('refuses boardsmith skills install now instead of installing and dropping the stray word', async () => {
    const install = createProgram().commands.find((c) => c.name() === 'skills')!.commands.find((c) => c.name() === 'install')!;
    let ran = false;
    install.action(() => { ran = true; }).exitOverride().configureOutput({ writeErr: () => {} });

    await expect(install.parseAsync(['now'], { from: 'user' })).rejects.toMatchObject({ code: 'commander.excessArguments' });
    expect(ran).toBe(false);
  });
});
