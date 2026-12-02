// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount } from '@vue/test-utils';
import { ref, nextTick } from 'vue';
import HeatmapOverlay from './HeatmapOverlay.vue';
import type { HeatmapEntry } from '../../../session/types.js';
import { GAME_CONTEXT_KEYS } from '../../composables/useGameContext.js';

vi.stubGlobal(
  'matchMedia',
  vi.fn(() => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })),
);

vi.stubGlobal(
  'ResizeObserver',
  vi.fn(() => ({
    observe: vi.fn(),
    unobserve: vi.fn(),
    disconnect: vi.fn(),
  })),
);

function makeGameState(entries: HeatmapEntry[], visible = true) {
  return ref({
    state: {
      heatmap: { visible, entries },
    },
  });
}

function makeEntry(id: number, normalizedValue: number, isBest = false): HeatmapEntry {
  return { cellRef: { id }, normalizedValue, isBest };
}

function mountOverlay(
  entries: HeatmapEntry[],
  visible: boolean,
  extraHtml: string,
) {
  const gameState = makeGameState(entries, visible);

  const fixture = document.createElement('div');
  fixture.className = 'boardregion';
  fixture.style.position = 'relative';
  fixture.innerHTML = extraHtml;
  document.body.appendChild(fixture);

  const wrapper = mount(HeatmapOverlay, {
    global: {
      provide: { [GAME_CONTEXT_KEYS.gameState as symbol]: gameState },
      stubs: { Teleport: true },
    },
    attachTo: fixture,
  });

  return { wrapper, fixture, gameState };
}

describe('HeatmapOverlay', () => {
  beforeEach(() => {
    document
      .querySelectorAll('.boardregion')
      .forEach((el) => el.parentNode?.removeChild(el));
  });

  describe('visible with entries', () => {
    it('renders a chip for each entry when visible:true', async () => {
      const entries = [
        makeEntry(1, 0.7, true),
        makeEntry(2, 0.3),
        makeEntry(3, 0.5),
      ];
      const { wrapper } = mountOverlay(
        entries,
        true,
        `<div data-bs-el-id="1"></div>
         <div data-bs-el-id="2"></div>
         <div data-bs-el-id="3"></div>`,
      );
      await nextTick();

      const overlay = wrapper.find('.bsg-heatmap-overlay');
      expect(overlay.exists()).toBe(true);
      const chips = overlay.findAll('div');
      expect(chips.length).toBe(3);
    });

    it('each chip text contains a "%" badge', async () => {
      const entries = [makeEntry(1, 0.73, true), makeEntry(2, 0.45)];
      const { wrapper } = mountOverlay(
        entries,
        true,
        '<div data-bs-el-id="1"></div><div data-bs-el-id="2"></div>',
      );
      await nextTick();

      const overlay = wrapper.find('.bsg-heatmap-overlay');
      const chips = overlay.findAll('div');
      for (const chip of chips) {
        expect(chip.text()).toMatch(/%/);
      }
    });

    it('chip badge text equals round(value×100) + "%"', async () => {
      const { wrapper } = mountOverlay(
        [makeEntry(10, 0.73)],
        true,
        '<div data-bs-el-id="10"></div>',
      );
      await nextTick();

      const overlay = wrapper.find('.bsg-heatmap-overlay');
      const chips = overlay.findAll('div');
      expect(chips[0].text()).toBe('73%');
    });
  });

  describe('not visible', () => {
    it('renders zero chips when visible:false', async () => {
      const { wrapper } = mountOverlay(
        [makeEntry(1, 0.7, true)],
        false,
        '<div data-bs-el-id="1"></div>',
      );
      await nextTick();

      expect(wrapper.find('.bsg-heatmap-overlay').exists()).toBe(false);
    });
  });

  describe('empty entries', () => {
    it('renders zero chips when entries array is empty', async () => {
      const { wrapper } = mountOverlay([], true, '');
      await nextTick();

      expect(wrapper.find('.bsg-heatmap-overlay').exists()).toBe(false);
    });
  });

  describe('isBest chip visual cue', () => {
    it('isBest chip inline border is "2px solid ..." (non-color shape cue)', async () => {
      const entries = [
        makeEntry(20, 0.9, true),
        makeEntry(21, 0.4, false),
      ];
      const { wrapper } = mountOverlay(
        entries,
        true,
        '<div data-bs-el-id="20"></div><div data-bs-el-id="21"></div>',
      );
      await nextTick();

      const overlay = wrapper.find('.bsg-heatmap-overlay');
      const chips = overlay.findAll('div');
      expect(chips.length).toBe(2);

      const bestChip = chips.find(c => c.text() === '90%')!;
      const nonBestChip = chips.find(c => c.text() === '40%')!;

      expect(bestChip).toBeDefined();
      expect(nonBestChip).toBeDefined();

      const bestStyle = (bestChip.element as HTMLElement).style.border;
      const nonBestStyle = (nonBestChip.element as HTMLElement).style.border;

      expect(bestStyle).toContain('2px solid');
      expect(nonBestStyle).not.toContain('2px solid');
    });
  });

  describe('accessibility', () => {
    it('all chips carry aria-hidden="true" (decorative layer)', async () => {
      const entries = [makeEntry(30, 0.6), makeEntry(31, 0.3)];
      const { wrapper } = mountOverlay(
        entries,
        true,
        '<div data-bs-el-id="30"></div><div data-bs-el-id="31"></div>',
      );
      await nextTick();

      const overlay = wrapper.find('.bsg-heatmap-overlay');
      const chips = overlay.findAll('[aria-hidden="true"]');
      expect(chips.length).toBeGreaterThanOrEqual(2);
    });
  });

  describe('parity: custom-UI-like vs AutoUI-grid-like fixture', () => {
    it('renders a chip in a custom-UI-like board element fixture', async () => {
      const gameState = makeGameState([makeEntry(50, 0.5)], true);
      const fixture = document.createElement('div');
      fixture.className = 'boardregion';
      fixture.innerHTML = `
        <div class="custom-board">
          <div class="board-square" data-bs-el-id="50">Square</div>
        </div>
      `;
      document.body.appendChild(fixture);

      const wrapper = mount(HeatmapOverlay, {
        global: { provide: { [GAME_CONTEXT_KEYS.gameState as symbol]: gameState }, stubs: { Teleport: true } },
        attachTo: fixture,
      });
      await nextTick();

      const chips = wrapper.find('.bsg-heatmap-overlay').findAll('div');
      expect(chips.length).toBe(1);
      expect(chips[0].text()).toBe('50%');
      wrapper.unmount();
    });

    it('renders a chip for the SAME data-bs-el-id in an AutoUI-grid-like fixture', async () => {
      const gameState = makeGameState([makeEntry(50, 0.5)], true);
      const fixture = document.createElement('div');
      fixture.className = 'boardregion';
      fixture.innerHTML = `
        <table class="auto-grid">
          <tbody>
            <tr><td class="auto-cell" data-bs-el-id="50">Cell</td></tr>
          </tbody>
        </table>
      `;
      document.body.appendChild(fixture);

      const wrapper = mount(HeatmapOverlay, {
        global: { provide: { [GAME_CONTEXT_KEYS.gameState as symbol]: gameState }, stubs: { Teleport: true } },
        attachTo: fixture,
      });
      await nextTick();

      const chips = wrapper.find('.bsg-heatmap-overlay').findAll('div');
      expect(chips.length).toBe(1);
      expect(chips[0].text()).toBe('50%');
      wrapper.unmount();
    });
  });
});

describe('HeatmapOverlay unmount (#749)', () => {
  it('removes the scroll listener from the region it added it to, even when that region no longer matches', async () => {
    const { wrapper, fixture } = mountOverlay([makeEntry(1, 0.5)], true, '<div data-bs-el-id="1"></div>');
    await nextTick();
    await nextTick();
    const removeSpy = vi.spyOn(fixture, 'removeEventListener');
    // The region stops matching `.boardregion` before unmount, so a re-query cannot find it.
    fixture.classList.remove('boardregion');
    wrapper.unmount();
    expect(removeSpy).toHaveBeenCalledWith('scroll', expect.any(Function));
    fixture.remove();
  });
});
