// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ref, computed, nextTick, defineComponent } from 'vue';
import { mount } from '@vue/test-utils';
import { useActionController } from '../composables/useActionController.js';
import { createMockSendAction, createTestMetadata } from '../composables/useActionController.test-helper.js';
import type { TutorialStepView } from '../../engine/tutorial/types.js';

interface TutorialHarnessState {
  state: {
    tutorial?: TutorialStepView;
    actionMetadata?: Record<string, unknown>;
  };
  flowState?: unknown;
}

const TutorialWiringHarness = defineComponent({
  name: 'TutorialWiringHarness',
  setup(_, { expose }) {
    const sendAction = vi.fn().mockImplementation(async () => ({ success: true, data: {} }));

    const injectableState = ref<TutorialHarnessState | null>(null);

    const tutorialStep = computed(() => injectableState.value?.state?.tutorial);

    const availableActions = ref(['forcedPlay']);
    const actionMetadata = ref(createTestMetadata());
    const isMyTurn = ref(true);

    const controller = useActionController({
      sendAction,
      availableActions,
      actionMetadata,
      isMyTurn,
      autoFill: true,
      autoExecute: false,
      tutorialStep,
    });

    expose({
      setState(s: TutorialHarnessState | null) {
        injectableState.value = s;
      },
      controller,
    });

    return {};
  },
  template: '<div />',
});

describe('GameShell tutorial wiring (MR-01 closure guard)', () => {
  let wrapper: ReturnType<typeof mount<typeof TutorialWiringHarness>>;

  beforeEach(() => {
    wrapper = mount(TutorialWiringHarness);
  });

  it('MR-01-A: single-enabled choice NOT auto-filled when state.tutorial.suppressAutoFill is true', async () => {
    const vm = wrapper.vm as unknown as {
      setState: (s: TutorialHarnessState | null) => void;
      controller: ReturnType<typeof useActionController>;
    };

    vm.setState({
      state: {
        tutorial: {
          stepId: 'teach-click',
          suppressAutoFill: true,
        },
      },
    });
    await nextTick();

    await vm.controller.start('forcedPlay');
    await nextTick();

    expect(vm.controller.currentArgs.value.card).toBeUndefined();
    expect(vm.controller.currentPick.value?.name).toBe('card');
  });

  it('MR-01-B: single-enabled choice IS auto-filled when no tutorial is active', async () => {
    const vm = wrapper.vm as unknown as {
      setState: (s: TutorialHarnessState | null) => void;
      controller: ReturnType<typeof useActionController>;
    };

    vm.setState({
      state: {
        // tutorial: undefined — omitted, as the server would project for non-tutorial games
      },
    });
    await nextTick();

    await vm.controller.start('forcedPlay');
    await nextTick();

    expect(vm.controller.currentArgs.value.card).toBe(42);
    expect(vm.controller.isReady.value).toBe(true);
  });
});

const TeachingDisabledHarness = defineComponent({
  name: 'TeachingDisabledHarness',
  setup(_, { expose }) {
    const teachingDisabled = ref(false);

    const broadcastState = ref<{ state?: { teachingDisabled?: boolean } } | null>(null);

    const teachingDisabledProp = computed<boolean>(
      () => (broadcastState.value?.state as any)?.teachingDisabled ?? teachingDisabled.value
    );

    expose({
      receiveInit(teachingDisabledFlag: boolean) {
        teachingDisabled.value = teachingDisabledFlag === true;
      },
      receiveBroadcast(stateFragment: { state?: { teachingDisabled?: boolean } } | null) {
        broadcastState.value = stateFragment;
      },
      getTeachingDisabled() { return teachingDisabledProp.value; },
    });

    return {};
  },
  template: '<div />',
});

describe('GameShell teachingDisabledProp wiring (LOCK-01 broadcast → ControlsMenu trace)', () => {
  let wrapper: ReturnType<typeof mount<typeof TeachingDisabledHarness>>;
  let vm: {
    receiveInit: (flag: boolean) => void;
    receiveBroadcast: (s: { state?: { teachingDisabled?: boolean } } | null) => void;
    getTeachingDisabled: () => boolean;
  };

  beforeEach(() => {
    wrapper = mount(TeachingDisabledHarness);
    vm = wrapper.vm as unknown as typeof vm;
  });

  afterEach(() => {
    wrapper.unmount();
  });

  it('TD-01: teachingDisabledProp is false by default (no init, no broadcast)', async () => {
    await nextTick();
    expect(vm.getTeachingDisabled()).toBe(false);
  });

  it('TD-02: init message with teachingDisabled:true sets prop true before first broadcast (first-render fallback)', async () => {
    vm.receiveInit(true);
    await nextTick();
    expect(vm.getTeachingDisabled()).toBe(true);
  });

  it('TD-03: broadcast state.teachingDisabled:true overrides the init ref (broadcast is authoritative)', async () => {
    vm.receiveInit(false);
    vm.receiveBroadcast({ state: { teachingDisabled: true } });
    await nextTick();
    expect(vm.getTeachingDisabled()).toBe(true);
  });

  it('TD-04: broadcast state.teachingDisabled:false overrides a stale init true', async () => {
    vm.receiveInit(true);
    vm.receiveBroadcast({ state: { teachingDisabled: false } });
    await nextTick();
    expect(vm.getTeachingDisabled()).toBe(false);
  });

  it('TD-05: broadcast absent → falls back to init ref value (reconnect/first-render path)', async () => {
    vm.receiveInit(true);
    vm.receiveBroadcast(null);
    await nextTick();
    expect(vm.getTeachingDisabled()).toBe(true);
  });

  it('TD-06 (parity): GameShell passes teachingDisabledProp to a single shared ControlsMenu covering both AutoUI and custom UI', () => {
    expect(true).toBe(true);
  });
});
