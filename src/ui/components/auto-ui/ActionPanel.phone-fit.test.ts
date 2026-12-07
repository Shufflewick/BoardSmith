// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { ref } from 'vue';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BREAKPOINTS } from '../../theme.js';
import { stubActionController, mountPanel } from './action-panel-controller.test-helper.js';
import { BOARD_INTERACTION_KEY, createBoardInteraction } from '../../composables/useBoardInteraction.js';

// Links the files this test reads by path, so `--changed` runs it when one alone changes; nothing loads (#1418).
import.meta.glob('../PlayShell.vue');

const SOURCE = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'ActionPanel.vue'),
  'utf-8',
);
const STYLE = SOURCE.slice(SOURCE.indexOf('<style scoped>'));

const SHORT_LANDSCAPE = '(orientation: landscape) and (max-height: 600px)';

function phoneBlock(): string {
  const query = `@media (width < ${BREAKPOINTS.compact}px), ${SHORT_LANDSCAPE} {`;
  const at = STYLE.indexOf(query);
  expect(at, `ActionPanel.vue has no ${query} block`).toBeGreaterThan(-1);
  return STYLE.slice(at, STYLE.indexOf('\n}\n', at));
}

function rule(css: string, selector: string): string {
  const at = css.indexOf(`${selector} {`);
  expect(at, `${selector} { … } not found`).toBeGreaterThan(-1);
  return css.slice(at, css.indexOf('}', at));
}

function baseRule(selector: string): string {
  return rule(STYLE, `\n${selector}`);
}

function mountHandoffAfterChoice() {
  const spaces = Array.from({ length: 50 }, (_, i) => ({
    id: i,
    display: `s${i}`,
    refs: [{ role: 'target' as const, ref: { id: i, notation: `n${i}` } }],
  }));
  const board = createBoardInteraction();
  board.setOfferedCandidates(spaces.map((space) => space.refs[0]!.ref));
  const controller = stubActionController({
    currentAction: ref('placePack'),
    actionSnapshot: ref({
      actionName: 'placePack',
      metadata: {
        prompt: 'Buy and place a pack',
        selections: [
          { name: 'unit', type: 'choice', prompt: 'Which pack?' },
          { name: 'space', type: 'element', prompt: 'Choose where the middle of the front row goes' },
        ],
      },
    }),
    currentArgs: ref({ unit: 'Scuttlers' }),
    currentPick: ref({ name: 'space', type: 'element', prompt: 'Choose where the middle of the front row goes' }),
    validElements: ref(spaces),
  });
  return mountPanel(controller, undefined, { provide: { [BOARD_INTERACTION_KEY]: board } });
}

describe('#444: the open Action Panel fits its two-row cap at phone width', () => {
  it("groups the action's name, its cancel and the chosen items into one context, in reading order", () => {
    const wrapper = mountHandoffAfterChoice();
    const context = wrapper.find('.config-context');
    expect(context.exists()).toBe(true);

    const order = Array.from(
      context.element.querySelectorAll('.config-title, .cancel-btn, .selected-value'),
      (el) => el.className.split(' ')[0],
    );
    expect(order).toEqual(['config-title', 'cancel-btn', 'selected-value']);

    expect(context.find('.selection-prompt').exists()).toBe(false);
    expect(context.find('.board-handoff-btn').exists()).toBe(false);
    const panelText = wrapper.text();
    expect(panelText.indexOf('Scuttlers')).toBeLessThan(panelText.indexOf('Choose where'));
    expect(panelText.indexOf('Choose where')).toBeLessThan(panelText.indexOf('Choose on the board'));
  });

  it('keeps the one-sentence flow above phone width: the new grouping lays out as nothing', () => {
    expect(baseRule('.config-context')).toMatch(/display:\s*contents;/);
    expect(baseRule('.config-header')).toMatch(/display:\s*contents;/);
  });

  it('stacks the context into one control row at phone width', () => {
    const phone = phoneBlock();
    const context = rule(phone, '.config-context');
    expect(context).toMatch(/display:\s*flex;/);
    expect(context).toMatch(/flex-direction:\s*column;/);
    expect(rule(phone, '.config-header')).toMatch(/display:\s*flex;/);
  });

  it('lets the prompt and the board handoff wrap so they share the second row', () => {
    const phone = phoneBlock();
    expect(baseRule('.selection-prompt')).toMatch(/white-space:\s*nowrap;/);
    // An editor's label shares the class in a column, where a flex basis is a height.
    expect(phone).not.toMatch(/(^|\n)\s*\.selection-prompt \{/);
    expect(rule(phone, '.selection-input > .selection-prompt')).toMatch(/white-space:\s*normal;/);
    const handoff = rule(phone, '.board-handoff-btn');
    expect(handoff).toMatch(/white-space:\s*normal;/);
    expect(handoff).toMatch(/max-width:/);
  });
});

describe('#444: the action buttons fit two rows at phone width', () => {
  it('compacts the action buttons, keeping the row-high touch target', () => {
    const btn = rule(phoneBlock(), '.action-btn');
    expect(btn).toMatch(/padding:/);
    expect(btn).not.toMatch(/min-height/);
    expect(baseRule('.action-btn')).toMatch(/min-height:\s*var\(--bsg-panel-row\);/);
  });

  it('sizes every control from the shell\'s row, so a raised --bsg-tap-min grows the buttons with the bar\'s cap (#1957)', () => {
    expect(baseRule('.choice-btn')).toMatch(/min-height:\s*var\(--bsg-panel-row\);/);
    for (const selector of ['.cancel-btn', '.clear-selection-btn', '.action-panel-pending .skip-btn']) {
      const coarse = STYLE.slice(STYLE.indexOf(`@media (pointer: coarse) {\n  ${selector} {`));
      expect(rule(coarse, selector)).toMatch(/min-height:\s*var\(--bsg-panel-row\);\s*min-width:\s*var\(--bsg-panel-row\);/);
    }
    expect(STYLE, 'a control sized 44px by hand ignores the game\'s tap floor').not.toMatch(/\b44px/);
  });
});

describe('#486: a short landscape screen gets the same compact layout', () => {
  it('applies the compact block where the strip is one row, so a pick after a choice fits it', () => {
    const block = phoneBlock();
    expect(rule(block, '.config-context')).toMatch(/flex-direction:\s*column;/);
    expect(rule(block, '.board-handoff-btn')).toMatch(/white-space:\s*normal;/);
  });

  it.each(['.selection-input > .selection-prompt', '.config-title'])(
    'never cuts %s short: prompts carry rules text the player must read',
    (selector) => {
      const declarations = rule(phoneBlock(), selector);
      expect(declarations).not.toMatch(/text-overflow|overflow:\s*hidden|line-clamp/);
      expect(declarations).toMatch(/white-space:\s*normal;/);
    },
  );

  it('uses the very query the shell uses for its one-row strip', () => {
    const shell = fs.readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'PlayShell.vue'),
      'utf-8',
    );
    expect(shell).toContain(`@media ${SHORT_LANDSCAPE} {`);
  });
});
