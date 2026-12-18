import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { dirname, resolve as resolvePath } from 'node:path';
import {
  paintedOver,
  parseSolidColor,
  resolve,
  ruleBody,
  styleOf,
  PALETTES,
} from './theme-contrast.test-helper.js';
import { contrastRatio } from './utils/color-contrast.js';

// Links the files this check reads, so `vitest run --changed` runs it when only one changes; nothing loads (#1504).
import.meta.glob('/src/ui/components/{PlayersPanel,DebugPanel,auto-ui/ActionPanel,debug/ActionsTab,debug/DebugButton}.vue');

const __dir = dirname(fileURLToPath(import.meta.url));

const LABELS = [
  {
    label: 'Action Panel chip for a choice filled from the board',
    file: resolvePath(__dir, 'components/auto-ui/ActionPanel.vue'),
    text: '.selected-value.from-board .value-display',
    ground: '.selected-value.from-board',
  },
  {
    label: 'Clear button inside that chip',
    file: resolvePath(__dir, 'components/auto-ui/ActionPanel.vue'),
    text: '.clear-selection-btn',
    ground: '.selected-value.from-board',
  },
  {
    label: "Players panel '(You)' badge on the current player's card",
    file: resolvePath(__dir, 'components/PlayersPanel.vue'),
    text: '.you-badge',
    ground: '.player-card.current',
  },
  {
    label: "Players panel turn status on the current player's card",
    file: resolvePath(__dir, 'components/PlayersPanel.vue'),
    text: '.turn-status',
    ground: '.player-card.current',
  },
  {
    label: 'Debug Actions tab flow context heading',
    file: resolvePath(__dir, 'components/debug/ActionsTab.vue'),
    text: '.flow-context-header',
    ground: '.flow-context-header',
  },
  {
    label: 'Debug panel tab count badge',
    file: resolvePath(__dir, 'components/DebugPanel.vue'),
    text: '.tab-badge',
    ground: '.tab-badge',
  },
  {
    label: 'Debug primary button, hovered',
    file: resolvePath(__dir, 'components/debug/DebugButton.vue'),
    text: '.debug-btn.primary',
    ground: '.debug-btn.primary:hover:not(:disabled)',
  },
  {
    label: 'Debug button, active',
    file: resolvePath(__dir, 'components/debug/DebugButton.vue'),
    text: '.debug-btn.active',
    ground: '.debug-btn.active',
  },
];

const BRIGHT_ACCENT_PALETTE = {
  name: 'bright accent on an olive surface (issue #2029)',
  palette: {
    ...PALETTES[0].palette,
    '--bsg-surface': '#4a5631',
    '--bsg-ink': '#f4f1e4',
    '--bsg-accent': '#ffde52',
  },
};

describe('Small labels on an accent tint clear 4.5:1 in any theme (#2029)', () => {
  for (const { label, file, text, ground } of LABELS) {
    describe(label, () => {
      const css = styleOf(file);
      for (const { name, palette } of [...PALETTES, BRIGHT_ACCENT_PALETTE]) {
        it(`clears 4.5:1 against the tinted ground — ${name}`, () => {
          const surface = parseSolidColor(resolve('var(--bsg-surface)', palette));
          const groundColor = paintedOver(ruleBody(css, ground).background, surface, palette);
          const ink = parseSolidColor(resolve(ruleBody(css, text).color, palette));
          const ratio = contrastRatio(groundColor, ink);
          expect(
            ratio,
            `${label} (${name}): "${text}" draws ${ratio.toFixed(2)}:1 on its ground (need >= 4.5:1). Draw it in --bsg-ink, which every theme keeps legible, not in the accent its ground is tinted with.`,
          ).toBeGreaterThanOrEqual(4.5);
        });
      }
    });
  }
});
