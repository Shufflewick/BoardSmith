import { describe, it, expect, beforeEach } from 'vitest';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { fallowCommandLine, runTool, runToolCapturingStdout, toolCommand } from './run-tool.js';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { writeFakeTool } from './fake-tool.test-helper.js';
import { posixRelative } from './posix-path.js';

let workspace: string;

function writeLocalBin(name: string, body: string): void {
  const binDir = join(workspace, 'node_modules', '.bin');
  mkdirSync(binDir, { recursive: true });
  const path = join(binDir, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

beforeEach(() => {
  workspace = tempTree('bs-run-tool-');
});

describe('runTool', () => {

  it("prefers the workspace's own node_modules/.bin over npx", async () => {
    // `exit 42` is a value npx could never produce, so seeing it proves the local binary ran.
    writeFakeTool(workspace, 'made-up-tool', 'process.exit(42);');

    const code = await runTool('made-up-tool', [], { cwd: workspace });

    expect(code).toBe(42);
  });

  it('returns 0 when the tool succeeds', async () => {
    writeFakeTool(workspace, 'made-up-tool', 'process.exit(0);');

    await expect(runTool('made-up-tool', [], { cwd: workspace })).resolves.toBe(0);
  });

  it('resolves — never rejects — on a non-zero exit, so callers can run every check', async () => {
    writeFakeTool(workspace, 'made-up-tool', 'process.exit(1);');

    await expect(runTool('made-up-tool', [], { cwd: workspace })).resolves.toBe(1);
  });

  it('passes arguments through verbatim, without shell glob expansion', async () => {
    writeFileSync(join(workspace, 'a.vue'), '');
    writeFakeTool(workspace, 'made-up-tool', "process.exit(process.argv[2] === '*.vue' ? 7 : 8);");

    const code = await runTool('made-up-tool', ['*.vue'], { cwd: workspace });

    expect(code).toBe(7);
  });

  it('runs the tool in the requested cwd', async () => {
    const marker = join(workspace, 'marker-file');
    writeFileSync(marker, '');
    writeFakeTool(workspace, 'made-up-tool', "process.exit(require('node:fs').existsSync('marker-file') ? 0 : 9);");

    await expect(runTool('made-up-tool', [], { cwd: workspace })).resolves.toBe(0);
  });
});

describe('runToolCapturingStdout', () => {
  it('returns the tool\'s stdout alongside its exit code', async () => {
    writeFakeTool(workspace, 'made-up-tool', 'console.log(JSON.stringify({ verdict: "pass" }));');

    const result = await runToolCapturingStdout('made-up-tool', [], { cwd: workspace });

    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ verdict: 'pass' });
  });

  it('still returns stdout when the tool exits non-zero', async () => {
    writeFakeTool(workspace, 'made-up-tool', 'console.log(JSON.stringify({ verdict: "fail" })); process.exitCode = 1;');

    const result = await runToolCapturingStdout('made-up-tool', [], { cwd: workspace });

    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout)).toEqual({ verdict: 'fail' });
  });

  // Only three-byte characters, so a 65,536-byte pipe read splits one mid-character.
  it('decodes multi-byte UTF-8 that straddles a chunk boundary', async () => {
    const payload = '\u2500'.repeat(40_000);
    const payloadPath = join(workspace, 'payload.txt');
    writeFileSync(payloadPath, payload, 'utf-8');
    writeFakeTool(workspace, 'made-up-tool', `process.stdout.write(require('node:fs').readFileSync(${JSON.stringify(payloadPath)}));`);

    const result = await runToolCapturingStdout('made-up-tool', [], { cwd: workspace });

    expect(result.stdout).not.toContain('\uFFFD');
    expect(result.stdout).toBe(payload);
  });

  it('passes arguments through verbatim', async () => {
    writeFakeTool(workspace, 'made-up-tool', 'console.log(process.argv[3]);');

    const result = await runToolCapturingStdout('made-up-tool', ['audit', '--format'], {
      cwd: workspace,
    });

    expect(result.stdout.trim()).toBe('--format');
  });
});

describe('fallow', () => {
  const boardsmithFallow = (): string => {
    const require = createRequire(import.meta.url);
    const { version } = require('fallow/package.json') as { version: string };
    return version;
  };

  it("runs boardsmith's own fallow, not the workspace's", async () => {
    writeLocalBin('fallow', 'echo "fallow 0.0.0-workspace"');

    const result = await runToolCapturingStdout('fallow', ['--version'], { cwd: workspace });

    expect(result.stdout).toContain(`fallow ${boardsmithFallow()}`);
  });

  it("runs boardsmith's own fallow, not one on PATH", async () => {
    const pathDir = join(workspace, 'path-bin');
    mkdirSync(pathDir);
    writeFileSync(join(pathDir, 'fallow'), '#!/bin/sh\necho "fallow 0.0.0-path"\n');
    chmodSync(join(pathDir, 'fallow'), 0o755);
    const original = process.env.PATH;
    process.env.PATH = `${pathDir}${delimiter}${original}`;
    try {
      const result = await runToolCapturingStdout('fallow', ['--version'], { cwd: workspace });

      expect(result.stdout).toContain(`fallow ${boardsmithFallow()}`);
    } finally {
      process.env.PATH = original;
    }
  });

  it('names the same fallow in the command it tells a developer to run', () => {
    const require = createRequire(import.meta.url);
    const script = require.resolve('fallow/bin/fallow');

    const line = fallowCommandLine(['health', '--save-baseline', 'x.json'], workspace);

    expect(line).toBe(`node ${posixRelative(workspace, script)} health --save-baseline x.json`);
  });
});

describe('jscpd', () => {
  const boardsmithRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

  it("is pinned to an exact version in boardsmith's own dependencies", () => {
    const require = createRequire(import.meta.url);
    const { dependencies } = require(join(boardsmithRoot, 'package.json')) as {
      dependencies: Record<string, string>;
    };

    expect(dependencies.jscpd).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("resolves from boardsmith's own install, never the workspace's or npx", () => {
    writeLocalBin('jscpd', 'echo "jscpd 0.0.0-workspace"');

    const { command, commandArgs } = toolCommand('jscpd', ['src/'], workspace);

    expect(command).toBe(process.execPath);
    expect(commandArgs[0]).toContain(`${sep}node_modules${sep}jscpd${sep}`);
    expect(commandArgs.slice(1)).toEqual(['src/']);
  });

  it('never falls back to npx when the workspace has no jscpd', () => {
    const { command } = toolCommand('jscpd', [], workspace);

    expect(command).not.toBe('npx');
    expect(command).toBe(process.execPath);
  });
});

describe('eslint', () => {
  const boardsmithRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

  it("is pinned to an exact version in boardsmith's own dependencies", () => {
    const require = createRequire(import.meta.url);
    const { dependencies } = require(join(boardsmithRoot, 'package.json')) as {
      dependencies: Record<string, string>;
    };

    expect(dependencies.eslint).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("runs boardsmith's own eslint, not the workspace's", async () => {
    writeLocalBin('eslint', 'echo "v0.0.0-workspace"');
    const require = createRequire(import.meta.url);
    const { version } = require('eslint/package.json') as { version: string };

    const result = await runToolCapturingStdout('eslint', ['--version'], { cwd: workspace });

    expect(result.stdout.trim()).toBe(`v${version}`);
  });
});

describe('a tool the workspace must install itself', () => {
  it.each(['vitest', 'vue-tsc', 'stylelint'])('runs the workspace\'s own %s', async (bin) => {
    writeFakeTool(workspace, bin, 'process.exit(42);');

    await expect(runTool(bin, [], { cwd: workspace })).resolves.toBe(42);
  });

  it.each(['vitest', 'vue-tsc', 'stylelint'])(
    'refuses with the install command when the workspace has no %s',
    (bin) => {
      expect(() => toolCommand(bin, [], workspace)).toThrow(
        `${bin} is not installed in this project.\nInstall it with: npm install -D ${bin}`,
      );
    },
  );

  it("runs the package's own script under this node, never a .bin shim", () => {
    writeLocalBin('vitest', 'exit 42');
    writeFileSync(join(workspace, 'node_modules', '.bin', 'vitest.cmd'), '@echo off\r\n');
    writeFakeTool(workspace, 'vitest', '');

    expect(toolCommand('vitest', ['run'], workspace)).toEqual({
      command: process.execPath,
      commandArgs: [join(workspace, 'node_modules', 'vitest', 'fake.cjs'), 'run'],
    });
  });

  it('refuses a workspace whose only copy is a .bin shim, saying how to reinstall', () => {
    writeLocalBin('vitest', 'exit 42');

    expect(() => toolCommand('vitest', [], workspace)).toThrow('vitest is not installed in this project.\nInstall it with: npm install -D vitest');
  });

  it('refuses a package that names no script for the tool, saying how to reinstall it', () => {
    writeFakeTool(workspace, 'vitest', '', { bin: { other: 'fake.cjs' } });

    expect(() => toolCommand('vitest', [], workspace)).toThrow(
      "This project's node_modules/vitest has no vitest script to run, so its install is incomplete.\nReinstall it with: npm install -D vitest",
    );
  });

  // MERC's 107 changed test files made vitest's command line longer than cmd.exe's 8,191 characters, and it never started (#2098).
  it("passes every argument of a command line longer than cmd.exe's limit, verbatim", async () => {
    const files = Array.from({ length: 200 }, (_, i) => join(workspace, 'a folder with spaces', `test-file-${String(i).padStart(3, '0')}.test.ts`));
    expect(files.join(' ').length).toBeGreaterThan(8191);
    writeFakeTool(workspace, 'vitest', 'console.log(JSON.stringify(process.argv.slice(2)));');

    const result = await runToolCapturingStdout('vitest', ['run', ...files], { cwd: workspace });

    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(['run', ...files]);
  });

  it('never runs npx, even when one is on PATH', async () => {
    const pathDir = join(workspace, 'path-bin');
    const marker = join(workspace, 'npx-ran');
    mkdirSync(pathDir);
    writeFileSync(join(pathDir, 'npx'), `#!/bin/sh\ntouch "${marker}"\n`);
    chmodSync(join(pathDir, 'npx'), 0o755);
    const original = process.env.PATH;
    process.env.PATH = `${pathDir}${delimiter}${original}`;
    try {
      await expect(runTool('vitest', ['run'], { cwd: workspace })).rejects.toThrow('npm install -D vitest');
      expect(existsSync(marker)).toBe(false);
    } finally {
      process.env.PATH = original;
    }
  });
});
