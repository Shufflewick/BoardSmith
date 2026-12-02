// @vitest-environment jsdom
// jsdom cannot decode images, so load and error are synthetic events, never a naturalWidth check.

import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import PieceRenderer from './PieceRenderer.vue';

function makePieceElement(id = 1) {
  return {
    id,
    className: 'Piece',
    name: 'white-knight',
    attributes: { $images: 'https://example.test/white-knight.png' },
  };
}

describe('PieceRenderer asset fallback (ASSET-01)', () => {
  it('shows the drawn piece-token fallback and hides the real <img> before any load event', () => {
    const wrapper = mount(PieceRenderer, {
      props: { element: makePieceElement() },
    });

    const img = wrapper.find('img.piece-image');
    expect(img.exists()).toBe(true);
    expect(img.classes()).not.toContain('is-loaded');

    const fallback = wrapper.find('.piece-token');
    expect(fallback.exists()).toBe(true);
    expect(fallback.text()).toContain('white-knight');
  });

  it('reveals the real image once its @load event fires', async () => {
    const wrapper = mount(PieceRenderer, {
      props: { element: makePieceElement() },
    });

    const img = wrapper.find('img.piece-image');
    await img.trigger('load');

    expect(wrapper.find('img.piece-image').classes()).toContain('is-loaded');
  });

  it('reverts to the drawn piece-token fallback when the image @error fires', async () => {
    const wrapper = mount(PieceRenderer, {
      props: { element: makePieceElement() },
    });

    const img = wrapper.find('img.piece-image');
    await img.trigger('load');
    expect(wrapper.find('img.piece-image').classes()).toContain('is-loaded');

    await img.trigger('error');

    expect(wrapper.find('img.piece-image').classes()).not.toContain('is-loaded');
    expect(wrapper.find('.piece-token').exists()).toBe(true);
  });

  it('resets loaded to false when the resolved src changes (reused element re-guards)', async () => {
    const wrapper = mount(PieceRenderer, {
      props: { element: makePieceElement(1) },
    });

    await wrapper.find('img.piece-image').trigger('load');
    expect(wrapper.find('img.piece-image').classes()).toContain('is-loaded');

    await wrapper.setProps({
      element: {
        id: 2,
        className: 'Piece',
        name: 'black-bishop',
        attributes: { $images: 'https://example.test/black-bishop.png' },
      },
    });

    expect(wrapper.find('img.piece-image').classes()).not.toContain('is-loaded');
  });
});
