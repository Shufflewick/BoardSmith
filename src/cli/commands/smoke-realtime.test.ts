import { describe, expect, it, vi } from 'vitest';

import { smokeProject } from './smoke-project.test-helper.js';
import { smokeIn } from './smoke-walk.test-helper.js';
import { spawnCli } from '../spawn-cli.test-helper.js';
import { realtimeScaffoldFiles } from '../lib/realtime-scaffold.js';

vi.setConfig({ testTimeout: 300_000 });

// The walk loads these in Chromium by path; this links the smoke tests to them, loading nothing.
import.meta.glob(['../../testing/browser-realtime-smoke.ts', '../../testing/realtime-smoke-log.ts']);

function scaffoldWith(path: string, ...edits: readonly (readonly [from: string, to: string])[]): Promise<string> {
  let content = realtimeScaffoldFiles('Dev Game').find((file) => file.path === path)!.content;
  for (const [from, to] of edits) {
    if (!content.includes(from)) throw new Error(`smoke-realtime.test could not edit ${path}: the scaffold no longer has ${from}.`);
    content = content.replace(from, to);
  }
  return smokeProject(false, { [path]: content }, { realtime: true });
}

describe('boardsmith smoke on a real-time game (#1922)', () => {
  it('fails naming a touch control whose press the page never reads', async () => {
    const dir = await scaffoldWith('src/ui/TouchControls.vue', ["createTouchDpad({ onChange: (direction) => props.hold('touch-dpad', direction) })", 'createTouchDpad()']);
    const { outcome } = await smokeIn(dir);
    expect(outcome.passed).toBe(false);
    expect(outcome.summary).toContain('the phone page to send an input while the touch control .bs-touch-dpad was held');
  });

  it('reports a touch control it could not look for in the words of why, not as a control not shown (#1955)', async () => {
    const dir = await scaffoldWith('tests/browser/smoke.spec.ts', ["{ touch: '.bs-touch-action-button' },", "{ touch: '.bs-touch-action-button[' },"]);
    const { outcome } = await smokeIn(dir);
    expect(outcome.passed).toBe(false);
    expect(outcome.summary).toContain("the touch control .bs-touch-action-button[ could not be looked for on seat 1's page");
    expect(outcome.summary).not.toContain('is not shown');
  });

  it('fails naming a control that changes nothing where it is pressed', async () => {
    const dir = await scaffoldWith('tests/browser/smoke.spec.ts', ["{ touch: '.bs-touch-action-button' },", "{ touch: '.bs-touch-action-button' },\n    { key: 'Space' },"]);
    const { outcome } = await smokeIn(dir);
    expect(outcome.passed).toBe(false);
    expect(outcome.summary).toMatch(/Pressing the Space key on the phone page sent seat 1's input, but the state after step \d+ is the same as without it/);
  });

  it('presses the shown touch control when a hidden one matching it comes first on the page', async () => {
    const dir = await scaffoldWith(
      'src/ui/TouchControls.vue',
      ['<div ref="touch" class="touch"', '<div class="bs-touch-action-button" hidden></div>\n  <div ref="touch" class="touch"'],
    );
    const { outcome } = await smokeIn(dir);
    expect(outcome.summary).not.toContain('is not shown');
    expect(outcome.passed).toBe(true);
  });

  it('opens an action bar that starts closed to press its Action Panel controls (#1981)', async () => {
    const dir = await scaffoldWith(
      'src/ui/main.ts',
      ['import { RealtimeShell,', 'import { RealtimeShell, definePlayerPreferences,'],
      ['board: PaintBoard }', "board: PaintBoard, actionBarStartsCollapsed: true, preferences: definePlayerPreferences('dev-game', {}) }"],
    );
    const { outcome } = await smokeIn(dir);
    expect(outcome.summary).not.toContain('is not shown');
    expect(outcome.passed).toBe(true);
  });

  it('refuses the table deal flags', async () => {
    const dir = await smokeProject(false, {}, { realtime: true });
    const refused = await spawnCli(['smoke', '--players', '3'], dir);
    expect(refused.stderr).toContain('this is a real-time game, which `boardsmith dev` seeds itself');
    expect(refused.code).not.toBe(0);
  });
});
