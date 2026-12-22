// @vitest-environment jsdom

import { describe, it, expect, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import PlayerToken from './PlayerToken.vue';
import { _clearShownWarnings } from '../../utils/dev.js';

describe('PlayerToken contrast ink', () => {
  it('renders black ink and no text-shadow for a light seat color', () => {
    const wrapper = mount(PlayerToken, {
      props: { name: 'Alice', seat: 0, color: '#ecf0f1' },
    });
    const ini = wrapper.find('.ini');
    const style = ini.attributes('style') ?? '';
    expect(style).toContain('color: rgb(0, 0, 0)');
    expect(style.toLowerCase()).not.toContain('text-shadow: 0 1px 2px rgba(0, 0, 0');
  });

  it('renders white ink and a dark-halo text-shadow for a dark seat color', () => {
    const wrapper = mount(PlayerToken, {
      props: { name: 'Bob', seat: 1, color: '#2c3e50' },
    });
    const ini = wrapper.find('.ini');
    const style = ini.attributes('style') ?? '';
    expect(style).toContain('color: rgb(255, 255, 255)');
    expect(style).toContain('text-shadow');
  });

  it('edges a light token in black and a dark one in white, so it stands off any strip (#1723)', () => {
    const light = mount(PlayerToken, { props: { name: 'Alice', seat: 0, color: '#f2c230' } });
    const dark = mount(PlayerToken, { props: { name: 'Bob', seat: 1, color: '#0b0b0d' } });
    expect(light.find('.tok').attributes('style')).toContain('--tok-edge: #000000');
    expect(dark.find('.tok').attributes('style')).toContain('--tok-edge: #ffffff');
  });

  it('draws a token given no colour in the theme accent with its own ink, which the theme holds to contrast (#2146)', () => {
    const wrapper = mount(PlayerToken, { props: { name: 'Carol', seat: 2 } });
    const style = wrapper.find('.ini').attributes('style') ?? '';
    expect(style).toContain('color: var(--bsg-accent-ink)');
    expect(style).not.toContain('text-shadow');
    expect(wrapper.find('.tok').attributes('style')).toContain('--tok-halo: var(--bsg-accent)');
  });

  it('renders without throwing for a CSS named color (colorPalette allows any CSS color, 164-CR-02)', () => {
    const wrapper = mount(PlayerToken, {
      props: { name: 'Dave', seat: 3, color: 'crimson' },
    });
    const style = wrapper.find('.ini').attributes('style') ?? '';
    expect(style).toContain('color: rgb(255, 255, 255)');
  });

  it('renders without throwing for an hsl() color (164-CR-02)', () => {
    expect(() =>
      mount(PlayerToken, { props: { name: 'Eve', seat: 4, color: 'hsl(200, 60%, 50%)' } })
    ).not.toThrow();
  });

  it('degrades to the default ink (no crash) and warns once for a genuinely unparseable color (164-CR-02)', () => {
    _clearShownWarnings();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const wrapper = mount(PlayerToken, {
        props: { name: 'Frank', seat: 5, color: 'not-a-real-color' },
      });
      expect(() => wrapper.find('.ini').attributes('style')).not.toThrow();
      const style = wrapper.find('.ini').attributes('style') ?? '';
      expect(style).toContain('color: rgb(255, 255, 255)');
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0].join(' ')).toContain('not-a-real-color');
    } finally {
      warnSpy.mockRestore();
    }
  });
});
