import { describe, it, expect } from 'vitest';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Command } from 'commander';
import { createProgram } from './cli.js';
import { createPipelineProgram } from './pipeline-cli.js';
import { spawnCli } from './spawn-cli.test-helper.js';
import { fixtureSandbox, VITEST_PERMISSIONS, withEnv } from '../testing/fixture-sandbox.test-helper.js';
// The installer copies the skill Markdown from disk; importing it links this suite to it (#1370).
import './slash-command/skill-markdown.test-helper.js';

function subcommandPaths(command: Command, parents: string[] = []): string[] {
  return command.commands.flatMap((sub) => {
    const path = [...parents, sub.name()];
    return [...(path.length > 1 ? [path.join(' ')] : []), ...subcommandPaths(sub, path)];
  });
}

describe('the command tree (#348)', () => {
  it('attaches every subcommand to the command it belongs to', () => {
    expect(subcommandPaths(createProgram())).toEqual(['site serve', 'site deploy', 'skills install', 'skills uninstall']);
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

// The command line picks its folders from the process, so it runs as a child with folders of its own; npm is a stub, so install links nothing.
describe('boardsmith skills install and uninstall, from the command line', () => {
  const sandbox = fixtureSandbox('bs-cli-skills-');
  const project = join(sandbox.root, 'project');
  const codexHome = join(sandbox.root, 'codex');
  mkdirSync(project);
  writeFileSync(join(sandbox.root, 'bin', 'npm'), '#!/bin/sh\n', { mode: 0o755 });
  writeFileSync(join(sandbox.root, 'bin', 'npm.cmd'), '@exit /b 0\r\n');
  const env = withEnv(sandbox.env, { CODEX_HOME: codexHome, NODE_OPTIONS: sandbox.env.NODE_OPTIONS + VITEST_PERMISSIONS });

  const inProject = [join(project, '.claude', 'skills'), join(project, '.agents', 'skills'), join(project, '.codex', 'agents')];
  const inHome = [join(sandbox.env.HOME!, '.claude', 'skills'), join(sandbox.env.HOME!, '.agents', 'skills'), join(codexHome, 'agents')];
  const skills = async (...args: string[]) => {
    const { code, stderr } = await spawnCli(['skills', ...args], project, env);
    expect(stderr).toBe('');
    expect(code).toBe(0);
    const filled = (folders: string[]) => folders.map((folder) => existsSync(folder) && readdirSync(folder).length > 0);
    return { project: filled(inProject), home: filled(inHome) };
  };
  const all = [true, true, true];
  const none = [false, false, false];

  it('--local acts on the project it runs in, and without it on the home folder and $CODEX_HOME (#348, #2132)', async () => {
    expect(await skills('install', '--local')).toEqual({ project: all, home: none });
    expect(await skills('install')).toEqual({ project: all, home: all });
    expect(await skills('uninstall', '--local')).toEqual({ project: none, home: all });
    expect(await skills('uninstall')).toEqual({ project: none, home: none });
  }, 120_000);

  it('install keeps an installed file edited since, and --force replaces it (#2132)', async () => {
    const entry = join(project, '.claude', 'skills', 'bs-create-game', 'SKILL.md');
    await skills('install', '--local');
    const installed = readFileSync(entry, 'utf-8');
    writeFileSync(entry, 'edited after install');

    await skills('install', '--local');
    expect(readFileSync(entry, 'utf-8')).toBe('edited after install');

    await skills('install', '--local', '--force');
    expect(readFileSync(entry, 'utf-8')).toBe(installed);
  }, 120_000);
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
