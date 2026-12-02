import { vi } from 'vitest';
import { ref } from 'vue';
import { mount } from '@vue/test-utils';
import ActionPanel from './ActionPanel.vue';
import { GAME_CONTEXT_KEYS } from '../../composables/useGameContext.js';

export function stubActionController(overrides: Record<string, unknown> = {}) {
  return {
    currentAction: ref<string | null>(null),
    isExecuting: ref(false),
    stepOutstanding: ref(false),
    isLoadingChoices: ref(false),
    actionSnapshot: ref(null),
    actionStartTick: ref(0),
    heldFollowUp: ref<unknown>(undefined),
    resumeFollowUp: vi.fn(async () => {}),

    animationsPending: ref(false),
    showActionPanel: ref(true),
    currentArgs: ref<Record<string, unknown>>({}),
    currentPick: ref(null),
    currentChoices: ref([]),

    multiSelectDraft: ref(null),
    currentPickDraft: ref(null),
    setPickDraft: vi.fn(),
    actionMenuPath: ref<readonly string[]>([]),
    actionMenuAway: ref(false),
    subjects: ref({ things: [], listedUnderThings: new Set<string>(), laterVerbs: [] }),
    selection: ref(null),
    select: vi.fn(),
    actionQuote: ref<readonly string[] | null>(null),
    quotePending: ref(false),
    quoteError: ref<string | null>(null),
    awaitingConfirmation: ref(false),
    confirmDisabledReason: ref<string | null>(null),
    confirm: vi.fn(async () => ({ success: true })),

    getValidElements: vi.fn(() => [] as unknown[]),
    getCollectedPick: vi.fn(() => null),
    isMultiSelectSelected: vi.fn(() => false),
    canClear: vi.fn(() => true),

    start: vi.fn(async () => ({ success: true })),
    fill: vi.fn(async () => ({ valid: true })),
    skip: vi.fn(),
    cancel: vi.fn(),
    clear: vi.fn(),
    execute: vi.fn(async () => ({ success: true })),
    toggleMultiSelect: vi.fn(async () => {}),
    confirmMultiSelect: vi.fn(async () => {}),
    // The panel reaches for these on an orderedList pick; a missing one is invisible until a click throws.
    appendListEntry: vi.fn(async () => {}),
    removeListEntry: vi.fn(),

    ...overrides,
  };
}

export type ActionPanelProps = InstanceType<typeof ActionPanel>['$props'];

export function mountPanel(
  controller: ReturnType<typeof stubActionController>,
  props: ActionPanelProps = { availableActions: [], isMyTurn: true },
  // A detached mount has no document.activeElement, so a focus test would pass whatever the panel did.
  mountOptions: { attachTo?: HTMLElement; provide?: Record<symbol, unknown> } = {},
) {
  const { provide, ...rest } = mountOptions;
  return mount(ActionPanel, {
    global: {
      provide: { [GAME_CONTEXT_KEYS.actionController as symbol]: controller, ...provide },
      stubs: { Teleport: true },
    },
    props,
    ...rest,
  });
}
