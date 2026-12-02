// @vitest-environment jsdom
// Its own file so the once-per-page warning has not fired yet; ZoomPreviewOverlay.test.ts mounts die previews too.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount } from '@vue/test-utils';
import ZoomPreviewOverlay from './ZoomPreviewOverlay.vue';
import { getDiePreviewComponent } from '../dice/die-preview-registry.js';
import type { PreviewState } from '../../composables/useZoomPreview.js';

const state = (dieData: PreviewState['dieData']): PreviewState => ({
  visible: true,
  x: 100,
  y: 120,
  cardData: null,
  dieData,
  clonedElement: null,
  scale: 2.5,
  originalWidth: 60,
  originalHeight: 84,
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('ZoomPreviewOverlay without dice support', () => {
  it('names the import that fixes it, once, however many die previews are requested', async () => {
    expect(getDiePreviewComponent()).toBeNull();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const wrapper = mount(ZoomPreviewOverlay, {
      props: { previewState: state({ sides: 20, value: 17 }) },
      attachTo: document.body,
    });
    const message = warn.mock.calls.flat().join(' ');
    expect(message).toContain(
      "add `import 'boardsmith/ui/dice';` to src/ui/uis.ts:",
    );
    expect(message).not.toContain('Import Die3D');

    await wrapper.setProps({ previewState: state({ sides: 6, value: 3 }) });
    wrapper.unmount();
    mount(ZoomPreviewOverlay, {
      props: { previewState: state({ sides: 8, value: 5 }) },
      attachTo: document.body,
    });

    const diceWarnings = warn.mock.calls.filter(([m]) => String(m).includes('boardsmith/ui/dice'));
    expect(diceWarnings).toHaveLength(1);
  });
});
