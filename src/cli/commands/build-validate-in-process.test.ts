// Vite sets NODE_ENV when it is unset and never restores it, so later processes would get Vue's production build.
import { symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { tempTree } from '../../testing/temp-tree.test-helper.js';
import { smokeProject } from './smoke-project.test-helper.js';
import { buildProject } from './build.js';
import { validateProject } from './validate.js';

const project = await smokeProject(false, {}, { bot: true });
const linkTree = tempTree('bs-in-process-link-');
const link = join(linkTree, 'game');
symlinkSync(project, link, 'dir');

async function runStep(step: () => Promise<void>): Promise<{ thrown: unknown; envAfter: NodeJS.ProcessEnv }> {
  try {
    await step();
    return { thrown: undefined, envAfter: { ...process.env } };
  } catch (thrown) {
    return { thrown, envAfter: { ...process.env } };
  }
}

const vitestNodeEnv = process.env.NODE_ENV;
delete process.env.NODE_ENV;
const envBefore = { ...process.env };
const printed: string[] = [];
const log = vi.spyOn(console, 'log').mockImplementation((line?: unknown) => void printed.push(String(line)));
const error = vi.spyOn(console, 'error').mockImplementation(() => {});
const build = await runStep(() => buildProject(link, {}));
const validate = await runStep(() => validateProject(link, 'boardsmith validate'));
log.mockRestore();
error.mockRestore();
process.env.NODE_ENV = vitestNodeEnv;

// styleText colours the verdict, so the line is matched without its escape codes.
const coverageLine = printed.map(stripVTControlCharacters).find((line) => line.includes('Test Type Coverage'));

describe("build and validate inside verify's process (#532)", () => {
  it('builds a project reached through a symlink', () => {
    expect(build.thrown).toBeUndefined();
  });

  it('validates a project reached through a symlink, its test-coverage check included', () => {
    expect(validate.thrown).toBeUndefined();
    expect(coverageLine).toContain('PASS');
  });

  it('leaves the environment as it found it, NODE_ENV unset included', () => {
    expect(build.envAfter.NODE_ENV).toBeUndefined();
    expect(build.envAfter).toEqual(envBefore);
    expect(validate.envAfter).toEqual(envBefore);
  });
});
