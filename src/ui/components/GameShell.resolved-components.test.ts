// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { defineComponent, h, nextTick } from 'vue';
import GameShell from './GameShell.vue';
import { defineGameUIs, defaultUI } from '../game-uis.js';
import { enterIframe, leaveIframe } from './GameShell.platform-mount.test-helper.js';
import { countPageSingletons, unresolvedComponents } from './page-singletons.test-helper.js';

const StubBoard = defineComponent({ name: 'StubBoard', setup: () => () => h('div', 'board') });

function mountShell(warnings: string[]) {
  return mount(GameShell, {
    attachTo: document.body,
    props: {
      uis: defineGameUIs({ Stub: defaultUI(StubBoard) }),
    },
    global: {
      config: {
        warnHandler: (msg) => {
          warnings.push(msg);
        },
      },
    },
  });
}

afterEach(() => {
  leaveIframe();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('GameShell resolves every component it renders', () => {
  it('inside a host', async () => {
    enterIframe();
    const warnings: string[] = [];
    const wrapper = mountShell(warnings);
    await nextTick();

    expect(unresolvedComponents(warnings)).toEqual([]);
    wrapper.unmount();
  });
});

describe('the toast and the disabled-reason tooltip', () => {
  it('are mounted exactly once each', async () => {
    enterIframe();
    const wrapper = mountShell([]);
    await nextTick();

    expect(countPageSingletons(wrapper)).toEqual({ toast: 1, tooltip: 1 });
    wrapper.unmount();
  });
});
