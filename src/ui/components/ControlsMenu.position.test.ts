// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount } from '@vue/test-utils';
import ControlsMenu from './ControlsMenu.vue';

vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));

async function openAt(rect: { left: number; top: number; bottom: number }) {
  vi.stubGlobal('innerWidth', 390);
  vi.stubGlobal('innerHeight', 800);
  const wrapper = mount(ControlsMenu, { attachTo: document.body });
  const trigger = wrapper.get('button.menubtn').element as HTMLElement;
  trigger.getBoundingClientRect = () => ({ ...rect, right: rect.left + 44, width: 44, height: rect.bottom - rect.top, x: rect.left, y: rect.top, toJSON: () => rect });
  await wrapper.get('button.menubtn').trigger('click');
  return { wrapper, menu: document.querySelector<HTMLElement>('[role="menu"]')! };
}

afterEach(() => { document.body.innerHTML = ''; });

describe('where the controls menu opens (#2084)', () => {
  it('opens down from a button at the top of the screen, as in the phone menu bar, and stays on screen', async () => {
    const { wrapper, menu } = await openAt({ left: 330, top: 6, bottom: 50 });
    expect(menu.style.top).toBe('56px');
    expect(menu.style.bottom).toBe('');
    expect(Number.parseFloat(menu.style.left) + Number.parseFloat(menu.style.width)).toBeLessThanOrEqual(390 - 8);
    wrapper.unmount();
  });

  it('opens up from a button at the bottom, as in the sidebar footer', async () => {
    const { wrapper, menu } = await openAt({ left: 12, top: 740, bottom: 784 });
    expect(menu.style.bottom).toBe('66px');
    expect(menu.style.top).toBe('');
    wrapper.unmount();
  });
});
