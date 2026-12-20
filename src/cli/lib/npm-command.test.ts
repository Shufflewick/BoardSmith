import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { npmCommand } from './npm-command.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

function onPlatform(platform: NodeJS.Platform): void {
  vi.stubGlobal('process', { ...process, platform });
}

describe('npmCommand (#2103)', () => {
  it('runs npm directly on macOS and Linux', () => {
    onPlatform('linux');
    expect(npmCommand(['pack', '--dry-run'])).toEqual({ command: 'npm', args: ['pack', '--dry-run'], shell: false });
  });

  it('runs npm.cmd through the shell on Windows, as one command line', () => {
    onPlatform('win32');
    expect(npmCommand(['pack', '--dry-run'])).toEqual({ command: 'npm pack --dry-run', args: [], shell: true });
  });

  it('refuses on Windows a word the shell would read, rather than quote it', () => {
    onPlatform('win32');
    expect(() => npmCommand(['pack', 'a&b'])).toThrow('"a&b" would need quoting for cmd.exe');
  });

  it('starts the real npm on this machine', () => {
    const npm = npmCommand(['--version']);
    expect(execFileSync(npm.command, npm.args, { encoding: 'utf8', shell: npm.shell }).trim()).toMatch(/^\d+\.\d+\.\d+/);
  });
});
