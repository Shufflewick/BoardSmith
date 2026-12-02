// @vitest-environment jsdom

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { mount } from '@vue/test-utils';
import CardRenderer from './CardRenderer.vue';
import type { GameElement } from '../auto-ui-helpers.js';

// Links the files this check reads, so `vitest run --changed` runs it when only one changes; nothing loads (#1504).
import.meta.glob('/src/ui/components/auto-ui/renderers/{DeckRenderer,HandRenderer}.vue');

const DIR = resolve(import.meta.dirname ?? __dirname);

function styleBlock(filename: string): string {
  const source = readFileSync(resolve(DIR, filename), 'utf-8');
  const parts = source.split('<style scoped>');
  return parts[1] ?? '';
}

function buildCardElement(overrides: Partial<GameElement> = {}): GameElement {
  return { id: 1, className: 'Card', name: 'ace-of-spades', attributes: {}, ...overrides };
}

describe('CardRenderer.vue — fluid card-w token (IA-05)', () => {
  const style = styleBlock('CardRenderer.vue');

  it('defines --card-w in the scoped style block', () => {
    expect(style).toContain('--card-w');
  });

  it('defines --card-h in the scoped style block', () => {
    expect(style).toContain('--card-h');
  });

  it('does NOT use the hardcoded 60px card width in the scoped style block', () => {
    expect(style).not.toContain('width: 60px');
  });

  it('does NOT use the hardcoded 84px card height in the scoped style block', () => {
    expect(style).not.toMatch(/height\s*:\s*84px/);
  });

  it('sizes --card-w from the board region\'s width, between the tap floor and the natural --bsg-card-w (issue 1608)', () => {
    expect(style).toContain('--card-w: clamp(max(24px, var(--bsg-tap-min)), 20cqw, var(--bsg-card-w))');
  });
});

describe('HandRenderer.vue — fluid card-w token (IA-05)', () => {
  const style = styleBlock('HandRenderer.vue');

  it('defines --card-w in the scoped style block', () => {
    expect(style).toContain('--card-w');
  });

  it('does NOT use the hardcoded 60px card width in the scoped style block', () => {
    expect(style).not.toContain('width: 60px');
  });

  it('does NOT use the hardcoded 84px card height in the scoped style block', () => {
    expect(style).not.toMatch(/height\s*:\s*84px/);
  });
});

describe('DeckRenderer.vue — fluid card-w token (IA-05)', () => {
  const style = styleBlock('DeckRenderer.vue');

  it('defines --card-w in the scoped style block', () => {
    expect(style).toContain('--card-w');
  });

  it('does NOT use the hardcoded 60px width on .deck-stack', () => {
    expect(style).not.toContain('width: 60px');
  });

  it('does NOT use the hardcoded 84px height on .deck-stack', () => {
    expect(style).not.toMatch(/height\s*:\s*84px/);
  });
});

describe('CardRenderer mount', () => {
  it('renders a visible card without error', () => {
    const wrapper = mount(CardRenderer, {
      props: { element: buildCardElement() },
      global: { provide: {} },
    });
    expect(wrapper.exists()).toBe(true);
    expect(wrapper.find('.card-container').exists()).toBe(true);
  });

  it('renders a hidden card (card-back) without error', () => {
    const wrapper = mount(CardRenderer, {
      props: { element: buildCardElement({ attributes: { __hidden: true } }) },
      global: { provide: {} },
    });
    expect(wrapper.exists()).toBe(true);
  });
});
