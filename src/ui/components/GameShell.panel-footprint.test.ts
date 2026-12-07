// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import guide from '../../../docs/custom-ui-guide.md';

// Links the files this test reads by path, so `--changed` runs it when one alone changes; nothing loads (#1418).
import.meta.glob(['./GameShell.vue', './PlayShell.vue', './helpers/AnnotationLayer.vue']);

const source = [
  fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'PlayShell.vue'), 'utf-8'),
  fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'GameShell.vue'), 'utf-8'),
].join('\n');

function declarations(prop: string): string[] {
  const re = new RegExp(`(?:^|[;{]\\s*)${prop}\\s*:\\s*([^;]+);`, 'g');
  return Array.from(source.matchAll(re), (m) => m[1].trim());
}

function block(selector: string): string {
  const at = source.indexOf(`\n${selector} {`);
  expect(at, `${selector} { … } not found in PlayShell.vue or GameShell.vue`).toBeGreaterThan(-1);
  return source.slice(at, source.indexOf('\n}', at));
}

function declaration(selector: string, prop: string): string {
  const m = block(selector).match(new RegExp(`${prop}\\s*:\\s*([^;]+);`));
  expect(m, `${prop} not declared on ${selector}`).not.toBeNull();
  return m![1].trim();
}

function landscapeTokens(): string {
  const at = source.indexOf('@media (orientation: landscape) and (max-height: 600px)');
  expect(at).toBeGreaterThan(-1);
  return source.slice(at, source.indexOf('\n}\n', source.indexOf('.game-shell__game {', at)));
}

type Env = { safeArea: number };

function px(expr: string, tokens: Record<string, string>, env: Env): number {
  const known: Record<string, string> = { ...tokens, '--bsg-safe-bottom': `${env.safeArea}px` };
  let out = expr;
  for (let i = 0; i < 10 && out.includes('var('); i++) {
    out = out.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^()]+?))?\s*\)/g, (_, name: string, fallback?: string) => {
      const value = known[name] ?? fallback;
      if (value === undefined) throw new Error(`unknown token ${name} in "${expr}"`);
      return `(${value})`;
    });
  }
  out = out
    .replace(/calc\(/g, '(')
    .replace(/min\(/g, 'Math.min(')
    .replace(/max\(/g, 'Math.max(')
    .replace(/([\d.]+)px/g, '$1');
  const value = Function(`"use strict"; return (${out});`)() as number;
  expect(Number.isFinite(value), `"${expr}" did not resolve to a number`).toBe(true);
  return value;
}

function tokensFor(tier: 'base' | 'landscape-short'): Record<string, string> {
  const base: Record<string, string> = {
    '--bsg-panel-row': declaration('.game-shell__game', '--bsg-panel-row'),
    '--bsg-panel-gap': declaration('.game-shell__game', '--bsg-panel-gap'),
    '--bsg-panel-pad': declaration('.game-shell__game', '--bsg-panel-pad'),
    '--bsg-panel-max': declaration('.game-shell__game', '--bsg-panel-max'),
    '--bsg-panel-reserved': declaration('.game-shell__game', '--bsg-panel-reserved'),
    '--bsg-panel-menu-max': declaration('.game-shell__game', '--bsg-panel-menu-max'),
    '--bsg-action-bar-collapsed': declaration('.game-shell__game', '--bsg-action-bar-collapsed'),
    '--bsg-action-bar-line': declaration('.game-shell__game', '--bsg-action-bar-line'),
    '--bsg-bar-edge': declaration('.game-shell__game', '--bsg-bar-edge'),
    '--bsg-bar-edge-drop': declaration('.game-shell__game', '--bsg-bar-edge-drop'),
  };
  if (tier === 'base') return base;
  const overrides = Array.from(landscapeTokens().matchAll(/(--bsg-panel-[\w-]+)\s*:\s*([\s\S]*?);/g));
  expect(overrides.map(([, name]) => name), 'the landscape-short tier does not override the panel tokens')
    .toEqual(['--bsg-panel-pad', '--bsg-panel-max', '--bsg-panel-reserved', '--bsg-panel-menu-max']);
  for (const [, name, value] of overrides) base[name] = value.trim();
  return base;
}

const ENVIRONMENTS: Env[] = [
  { safeArea: 0 },
  { safeArea: 34 },
  { safeArea: 21 },
];

describe('#1514, #1517: the board region reserves one constant row and the rest of the panel floats', () => {
  it('reserves the constant one-row token under the board, never a measured height', () => {
    // The fit reads the region's content box; a measured term here would refit the board on every pick.
    expect(declaration('.boardregion', 'padding')).toBe('var(--bsg-s1)');
    expect(declaration('.boardregion', 'padding-bottom')).toBe('var(--bsg-panel-reserved)');
  });

  it.each(ENVIRONMENTS)('reserves exactly one control row (safe-area $safeArea)', (env) => {
    const tokens = tokensFor('base');
    const row = px('var(--bsg-panel-row)', tokens, env);
    const pad = px('var(--bsg-panel-pad)', tokens, env);
    expect(px('var(--bsg-panel-reserved)', tokens, env)).toBe(row + 2 * pad + env.safeArea);
  });

  it('reserves only the thin line while the player has the bar put down (#1518)', () => {
    // Keyed on the player's preference, not on what shows, so a question opening the bar never refits the board.
    expect(declaration('.game-shell__game.action-bar-minimized', '--bsg-panel-reserved')).toBe('var(--bsg-action-bar-collapsed)');
    expect(block('.game-shell__game.action-bar-collapsed')).not.toContain('--bsg-panel-reserved');
  });

  it.each(ENVIRONMENTS)('keeps the bar\'s cap when the reserve drops to the line (safe-area $safeArea)', (env) => {
    for (const tier of ['base', 'landscape-short'] as const) {
      const up = tokensFor(tier);
      const down = { ...up, '--bsg-panel-reserved': 'var(--bsg-action-bar-collapsed)' };
      expect(px('var(--bsg-panel-max)', down, env), `${tier}: the cap followed the reserve`).toBe(px('var(--bsg-panel-max)', up, env));
    }
  });

  it('makes the bar at least as tall as the row reserved for it, so no band shows under a short bar (#1518)', () => {
    expect(declaration('.actionbar', 'min-height')).toBe('var(--bsg-panel-reserved)');
  });

  it('lets the player scroll the board clear of the bar and any touch controls, and keeps focus out from under them', () => {
    expect(declaration('.boardregion::after', 'height')).toBe('calc(max(0px, var(--bsg-board-tail) - var(--bsg-panel-reserved)) + var(--bsg-touch-clearance))');
    expect(declaration('.boardregion::after', 'flex')).toBe('none');
    expect(declaration('.boardregion', 'scroll-padding-bottom')).toBe('calc(max(var(--bsg-panel-max), var(--bsg-bar-clearance)) + var(--bsg-touch-clearance))');
  });

  it('does not feed action-panel measurements into board fitting', () => {
    expect(source).not.toContain('actionPanelHeight');
    expect(source).not.toContain('attachActionPanelObserver');
    expect(source).not.toContain('actionPanelResizeObserver');
    expect(source).not.toContain('actionbarEl');
    expect(source).not.toContain('--action-panel-h');
  });
});

describe('#1520: --bsg-panel-overlap, how far the panel reaches above the reserved row', () => {
  const overlap = (bar: number, reserved: string, drop = declaration('.game-shell__game', '--bsg-bar-edge-drop')) =>
    px(declaration('.board-viewport', '--bsg-panel-overlap'),
      { ...tokensFor('base'), '--bsg-bar-clearance': `${bar}px`, '--bsg-panel-reserved': reserved, '--bsg-bar-edge-drop': drop }, { safeArea: 0 });

  it('is the bar\'s height above the reserve, plus how far its edge toggle rises above the bar (#1520 review F1, #1969)', () => {
    const up = declaration('.game-shell__game', '--bsg-panel-reserved');
    const down = declaration('.game-shell__game.action-bar-minimized', '--bsg-panel-reserved');
    const lineDrop = declaration('.game-shell__game.action-bar-collapsed', '--bsg-bar-edge-drop');
    expect(overlap(62, up), 'a one-row bar sits in the reserved row').toBe(17);
    expect(overlap(114, up), 'a two-row bar covers one row and its gap').toBe(69);
    expect(overlap(14, down, lineDrop), 'the line sits in the line the region reserves').toBe(13);
    expect(overlap(114, down), 'a question opening the bar over a put-down preference').toBe(117);
    expect(overlap(0, up), 'before the bar is first measured').toBe(17);
  });

  it('is documented in the custom UI guide, which the do-not-measure rule points to', () => {
    expect(guide).toContain('bottom: calc(var(--bsg-panel-overlap) + var(--bsg-s2));');
    expect(guide).toMatch(/Do \*\*not\*\* try to measure the Action Panel[^]*?\(#keep-an-overlay-above-the-action-panel\)/);
    expect(guide).toContain('### Keep an overlay above the Action Panel');
  });
});

describe('the Action Panel\'s own height cap', () => {
  it('declares the panel tokens on the shell and caps the bar with them', () => {
    expect(declaration('.game-shell__game', '--bsg-panel-gap')).toBe(declaration('.actionbar', 'gap'));
    expect(declaration('.actionbar', 'max-height')).toBe('var(--bsg-panel-max)');
    // On the border box, or the bar's padding would sit on top of the cap.
    expect(declaration('.actionbar', 'box-sizing')).toBe('border-box');
    expect(declaration('.bsg-demo-controls', 'bottom')).toBe('calc(var(--bsg-bar-clearance) + var(--bsg-panel-gap))');
  });

  it('sizes a control row from the game\'s tap floor, never under 44px (#1957)', () => {
    const row = (tapMin?: string) => px('var(--bsg-panel-row)',
      { ...tokensFor('base'), ...(tapMin && { '--bsg-tap-min': tapMin }) }, { safeArea: 0 });
    expect(row(), 'with no tap floor set').toBe(44);
    expect(row('48px'), 'a game asking for larger controls').toBe(48);
    expect(row('24px'), 'a dense board lowering its floor').toBe(44);
  });

  it.each(ENVIRONMENTS)('fits two 48px rows at the base tier and one on a short landscape screen (#1957, safe-area $safeArea)', (env) => {
    const base = { ...tokensFor('base'), '--bsg-tap-min': '48px' };
    expect(px('var(--bsg-panel-max)', base, env)).toBe(2 * 48 + px('var(--bsg-panel-gap)', base, env)
      + 2 * px('var(--bsg-panel-pad)', base, env) + env.safeArea);
    const short = { ...tokensFor('landscape-short'), '--bsg-tap-min': '48px' };
    const pad = px('var(--bsg-panel-pad)', short, env);
    expect(px('var(--bsg-panel-max)', short, env)).toBe(48 + pad + Math.max(pad, env.safeArea));
  });

  it.each(ENVIRONMENTS)('caps the bar at two control rows at the base tier (safe-area $safeArea)', (env) => {
    const tokens = tokensFor('base');
    const row = px('var(--bsg-panel-row)', tokens, env);
    const gap = px('var(--bsg-panel-gap)', tokens, env);
    const pad = px('var(--bsg-panel-pad)', tokens, env);
    expect(px('var(--bsg-panel-max)', tokens, env)).toBe(2 * row + gap + 2 * pad + env.safeArea);
  });

  it.each(ENVIRONMENTS)('caps the bar at the reserved row, the bar\'s own height, on a short landscape screen (safe-area $safeArea)', (env) => {
    const tokens = tokensFor('landscape-short');
    const row = px('var(--bsg-panel-row)', tokens, env);
    const pad = px('var(--bsg-panel-pad)', tokens, env);
    const at = source.indexOf('@media (orientation: landscape) and (max-height: 600px)');
    const bar = source.slice(at).match(/\.actionbar \{([^}]*)\}/)![1];
    expect(bar).toMatch(/padding-top:\s*var\(--bsg-panel-pad\);/);
    const padBottom = bar.match(/padding-bottom:\s*([^;]+);/)![1];
    expect(px(padBottom, tokens, env) + env.safeArea).toBe(Math.max(pad, env.safeArea));
    expect(px('var(--bsg-panel-reserved)', tokens, env)).toBe(row + pad + Math.max(pad, env.safeArea));
    expect(px('var(--bsg-panel-max)', tokens, env)).toBe(px('var(--bsg-panel-reserved)', tokens, env));
  });

  it('caps a menu level at the strip, at half the screen on a phone, and at two rows on a short landscape screen (#1627)', () => {
    expect(declaration('.actionbar:has([data-bs-menu-level])', 'max-height')).toBe('var(--bsg-panel-menu-max)');
    expect(declaration('.game-shell__game', '--bsg-panel-menu-max')).toBe('var(--bsg-panel-max)');
    const phone = source.slice(source.indexOf('@media (width < 640px) {'));
    expect(phone.match(/--bsg-panel-menu-max:\s*([^;]+);/)![1]).toBe('max(var(--bsg-panel-max), 50dvh)');
    for (const env of ENVIRONMENTS) {
      const tokens = tokensFor('landscape-short');
      const row = px('var(--bsg-panel-row)', tokens, env);
      expect(px('var(--bsg-panel-menu-max)', tokens, env), `safe-area ${env.safeArea}`)
        .toBe(row + px('var(--bsg-panel-gap)', tokens, env) + px('var(--bsg-panel-reserved)', tokens, env));
    }
  });

  it('keeps the board region inside the stage on a short landscape screen', () => {
    const at = source.indexOf('@media (orientation: landscape) and (max-height: 600px)');
    const blockEnd = source.indexOf('\n}\n', at);
    const region = source.slice(at, blockEnd).match(/\.boardregion \{([^}]*)\}/);
    expect(region, '.boardregion is not reset in the landscape-short tier').not.toBeNull();
    expect(region![1]).toMatch(/min-height:\s*0;/);
    expect(at).toBeGreaterThan(source.indexOf('min-height: 480px;'));
  });

  it('leaves no hand-written panel heights in the stylesheet', () => {
    for (const prop of ['max-height', 'padding-bottom', 'bottom']) {
      for (const value of declarations(prop)) {
        expect(value, `${prop}: ${value} — restates a panel height by hand`)
          .not.toMatch(/\d\s*\*\s*44px/);
      }
    }
  });
});

describe('#230, #1439: the bar put down is a thin line', () => {
  it.each(ENVIRONMENTS)('is thinner than #1439\'s 28px, and still holds the toggle (#1444, safe-area $safeArea)', (env) => {
    const tokens = tokensFor('base');
    const line = px('var(--bsg-action-bar-collapsed)', tokens, env) - env.safeArea;
    expect(line).toBeLessThan(28);
    expect(line).toBeGreaterThanOrEqual(px(declaration('.game-shell__game.action-bar-collapsed', '--bsg-bar-edge-drop'), tokens, env));
  });

  it('draws the controls menu as bare dots along the line, with no outline or padding (#1439, #1444)', () => {
    expect(declaration('.actionbar.collapsed :deep(.menubtn)', 'height')).toBe('var(--bsg-action-bar-line)');
    expect(declaration('.actionbar.collapsed :deep(.menubtn)', 'border')).toBe('none');
    expect(declaration('.actionbar.collapsed :deep(.menubtn)', 'padding')).toBe('0');
    expect(declaration('.actionbar.collapsed :deep(.menubtn svg)', 'width')).toBe('var(--bsg-action-bar-line)');
    expect(declaration('.actionbar.collapsed :deep(.menubtn svg)', 'height')).toBe('var(--bsg-action-bar-line)');
    expect(declaration('.actionbar.collapsed :deep(.menubtn svg)', 'transform')).toBe('rotate(90deg)');
  });

  it('draws the dots\' and the toggle\'s focus rings inside them, where the screen edge cannot cut them off (#1444)', () => {
    expect(declaration('.actionbar.collapsed :deep(.menubtn):focus-visible', 'box-shadow')).toBe('inset 0 0 0 2px var(--bsg-accent)');
    expect(declaration('.action-bar-collapsed .bar-edge:focus-visible', 'box-shadow')).toBe('inset 0 0 0 2px var(--bsg-accent)');
  });

  it('keeps 24px hit areas on the line by extending the dots invisibly upward (#1444, WCAG 2.5.8)', () => {
    expect(declaration('.actionbar.collapsed :deep(.menubtn)', 'position')).toBe('relative');
    expect(declaration('.actionbar.collapsed :deep(.menubtn)::before', 'height')).toBe('24px');
    expect(declaration('.actionbar.collapsed :deep(.menubtn)::before', 'bottom')).toBe('0');
    expect(declaration('.actionbar.collapsed', 'overflow')).toBe('visible');
    const tokens = tokensFor('base');
    expect(px(declaration('.side-edge,\n.bar-edge', 'width'), tokens, { safeArea: 0 })).toBeGreaterThanOrEqual(24);
    expect(px(declaration('.side-edge,\n.bar-edge', 'height'), tokens, { safeArea: 0 })).toBeGreaterThanOrEqual(24);
  });

  it('keeps the collapsed bar to a single un-wrapping row', () => {
    expect(declaration('.actionbar.collapsed', 'flex-wrap')).toBe('nowrap');
  });
});

describe('#1341, #1346: how the bubbles, the action bar, game modals and the demo controls stack', () => {
  const layerSource = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'helpers/AnnotationLayer.vue'), 'utf-8');
  const layerZ = (selector: string) => {
    const m = layerSource.match(new RegExp(`\\n${selector} \\{[^}]*z-index:\\s*(\\d+);`));
    expect(m, `z-index not declared on ${selector}`).not.toBeNull();
    return Number(m![1]);
  };
  const z = (selector: string) => Number(declaration(selector, 'z-index'));

  it('orders action bar < bubbles < game modal < bubbles about a target in the modal < demo controls', () => {
    const annotations = layerZ('.bsg-annotation-layer');
    const overModal = layerZ('.bsg-annotation-layer--over-modal');
    expect(annotations).toBeGreaterThan(z('.actionbar'));
    expect(z('.game-shell__game-modal-host')).toBeGreaterThan(annotations);
    expect(overModal).toBeGreaterThan(z('.game-shell__game-modal-host'));
    expect(z('.bsg-demo-controls')).toBeGreaterThan(overModal);
  });

  it('keeps the bar\'s edge toggle, which overhangs the board, above a game modal', () => {
    // Equal is enough: the toggle comes later in the page, so it wins a tie.
    expect(z('.bar-edge')).toBeGreaterThanOrEqual(z('.game-shell__game-modal-host'));
    expect(block('.actionbar-frame'), 'a z-index on the frame would trap the toggle under the modal').not.toMatch(/z-index/);
  });
});
