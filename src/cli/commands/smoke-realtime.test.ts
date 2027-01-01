import { describe, expect, it, vi } from 'vitest';

import { smokeProject } from './smoke-project.test-helper.js';
import { smokeIn } from './smoke-walk.test-helper.js';
import { realtimeScaffoldFiles } from '../lib/realtime-scaffold.js';

vi.setConfig({ testTimeout: 300_000 });

// The walk loads these in Chromium by path; this links the smoke tests to them, loading nothing.
import.meta.glob(['../../testing/browser-realtime-smoke.ts', '../../testing/realtime-smoke-log.ts']);

function scaffoldWith(path: string, ...edits: readonly (readonly [from: string, to: string])[]): Promise<string> {
  let content = realtimeScaffoldFiles().find((file) => file.path === path)!.content;
  for (const [from, to] of edits) {
    if (!content.includes(from)) throw new Error(`smoke-realtime.test could not edit ${path}: the scaffold no longer has ${from}.`);
    content = content.replace(from, to);
  }
  return smokeProject({ [path]: content }, { realtime: true });
}

const onceEachPageOpens = (run: string, settings = ''): (readonly [from: string, to: string])[] => [
  ['defineRealtimeSmokeTest({', `${settings}
test.beforeEach(({ browser }) => {
  const Browser = Object.getPrototypeOf(browser);
  const { newContext } = Browser;
  Browser.newContext = async function (...options) {
    const context = await newContext.apply(this, options);
    const newPage = context.newPage.bind(context);
    context.newPage = async () => {
      const page = await newPage();
      const goto = page.goto.bind(page);
      page.goto = async (...to) => {
        const response = await goto(...to);
        ${run}
        return response;
      };
      return page;
    };
    return context;
  };
});

defineRealtimeSmokeTest({`],
  ['import ', "import { expect, test } from '@playwright/test';\nimport "],
];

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
  });

  it('keeps the phone a touch screen when Chromium sets its preferences again, as a change to this machine\'s captions makes it do (#1955)', async () => {
    // A screenshot past the edge of the screen sets them too, and changes nothing on this machine.
    const dir = await scaffoldWith('tests/browser/smoke.spec.ts', ...onceEachPageOpens("await (await page.context().newCDPSession(page)).send('Page.captureScreenshot', { captureBeyondViewport: true, clip: { x: 0, y: 0, width: 10, height: 2000, scale: 1 } });"));
    const { outcome } = await smokeIn(dir);
    expect(outcome.summary).toContain('changed the state both pages held');
    expect(outcome.passed).toBe(true);
  });

  it("opens both pages with the launch options a project's own Playwright settings give (#1955)", async () => {
    const dir = await scaffoldWith('tests/browser/smoke.spec.ts', ...onceEachPageOpens("expect(await page.evaluate(() => navigator.userAgent)).toBe('ours');", "test.use({ launchOptions: { args: ['--user-agent=ours'] } });"));
    const { outcome } = await smokeIn(dir);
    expect(outcome.summary).toContain('changed the state both pages held');
    expect(outcome.passed).toBe(true);
  });

  it('fails naming a control that changes nothing where it is pressed', async () => {
    const dir = await scaffoldWith('tests/browser/smoke.spec.ts', ["{ touch: '.bs-touch-action-button' },", "{ touch: '.bs-touch-action-button' },\n    { key: 'Space' },"]);
    const { outcome } = await smokeIn(dir);
    expect(outcome.passed).toBe(false);
    expect(outcome.summary).toMatch(/Pressing the Space key on the phone page sent seat 1's input, but the state is the same as without it, each of \d+ times/);
  });

  it('presses a control again while the game is not taking input, such as during an opening briefing (#2232)', async () => {
    const dir = await scaffoldWith(
      'src/rules/index.ts',
      ['  readonly cells: readonly number[];\n}', '  readonly cells: readonly number[];\n  readonly briefing?: number;\n}'],
      ['  step: (state, { inputs }) => {', '  step: (state, { inputs }) => {\n    const briefing = state.briefing ?? 60;\n    if (briefing > 0) return { ...state, briefing: briefing - 1 };'],
      ['return { pawns, cells };\n  },\n\n  // The match ends', 'return { pawns, cells, briefing };\n  },\n\n  // The match ends'],
    );
    const { outcome } = await smokeIn(dir);
    expect(outcome.summary).toContain('changed the state both pages held');
    expect(outcome.passed).toBe(true);
  });

  it("presses a new game's controls in an order where each changes the state however many steps a press lasts, as on a busy machine (#1955)", async () => {
    const dir = await scaffoldWith('src/rules/index.ts', [
      'if (free) pawns[index] = target;',
      `for (let next = target; move !== null && onBoard(next) && !pawns.some((other, seat) => seat !== index && other.x === next.x && other.y === next.y); next = { x: next.x + move.x, y: next.y + move.y }) pawns[index] = next;`,
    ]);
    const { outcome } = await smokeIn(dir);
    expect(outcome.summary).toContain('changed the state both pages held');
    expect(outcome.passed).toBe(true);
  });

  it('gives an error the page reports while a touch control is looked for as the reason, not a control not shown (#1955)', async () => {
    const dir = await scaffoldWith(
      'src/ui/TouchControls.vue',
      ['onMounted(() => touch.value?.append(dpad.element, paintButton.element));', "onMounted(() => window.addEventListener('click', () => console.error('the touch controls broke')));"],
    );
    const { outcome } = await smokeIn(dir);
    expect(outcome.passed).toBe(false);
    expect(outcome.summary).toContain('the phone page: a console error: the touch controls broke');
  });

  it.each([
    ['the phone page', '<'],
    ['the desktop page, framed by a host', '>'],
  ])("gives the rules' own error when a step throws on %s, not only that the page lost the relay (#1955)", async (page, width) => {
    const dir = await scaffoldWith('src/rules/index.ts', ['    return { pawns, cells };\n  },\n\n  // The match ends', `    if (pawns[0].x > 0 && innerWidth ${width} 1000) throw new Error('the rules broke');\n    return { pawns, cells };\n  },\n\n  // The match ends`]);
    const { outcome } = await smokeIn(dir);
    expect(outcome.passed).toBe(false);
    expect(outcome.summary).toContain(`${page}: it lost the relay, and says: The game stopped: the rules broke`);
  });

  it('presses the shown touch control when a hidden one matching it comes first on the page', async () => {
    const dir = await scaffoldWith(
      'src/ui/TouchControls.vue',
      ['<div ref="touch" class="touch"', '<div class="bs-touch-action-button" hidden></div>\n  <div ref="touch" class="touch"'],
    );
    const { outcome } = await smokeIn(dir);
    expect(outcome.summary).toContain('changed the state both pages held');
    expect(outcome.passed).toBe(true);
  });
});
