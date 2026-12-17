import { computed, nextTick, onUnmounted, ref, watch, type ComputedRef, type Ref } from 'vue';
import type { BoardInteraction, BoardTarget } from './useBoardInteraction.js';
import { CANDIDATE_ATTRIBUTE } from './useBoardInteraction.js';
import type { ResolvedAction } from './useActionControllerTypes.js';
import { buildSelector } from '../components/helpers/overlay-utils.js';

const FIRST_TURN_PULSE_ATTRIBUTE = 'data-bs-first-turn-pulse';
const MAX_PULSED_BOARD_TARGETS = 6;

const STORAGE_PREFIX = 'boardsmith-first-turn-tip:';
const STORAGE_SUFFIX = ':dismissed';

const ACTION_MENU_SELECTOR =
  '.action-buttons :is([data-bs-action]:not([data-bs-unavailable]), [data-bs-action-group], [data-bs-thing]):not(:disabled):not([aria-disabled="true"])';
const ACTION_CHOICE_SELECTOR =
  '.selection-input :is(.choice-btn:not(.board-handoff-btn), .multi-select-choice):not(:disabled):not([aria-disabled="true"])';
const ACTION_HANDOFF_SELECTOR =
  '.selection-input .board-handoff-btn:not(:disabled):not([aria-disabled="true"])';

function normalizeTip(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseUrl(input: string, base?: string): URL | null {
  try {
    return base ? new URL(input, base) : new URL(input);
  } catch {
    return null;
  }
}

const RELATIVE_URL_BASE = 'https://boardsmith.invalid';
const HTTP_PROTOCOLS = new Set(['https:', 'http:']);

function isSafeRelativeHelpPath(trimmed: string): boolean {
  return parseUrl(trimmed, RELATIVE_URL_BASE)?.origin === RELATIVE_URL_BASE;
}

/** Accept only http(s) URLs or same-origin relative paths; reject javascript:, data:, protocol-relative //, backslashes, and control characters. */
export function safeHelpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || /[\\\u0000-\u001F\u007F]/.test(trimmed)) return null;
  if (trimmed.startsWith('/')) return isSafeRelativeHelpPath(trimmed) ? trimmed : null;
  const parsed = parseUrl(trimmed);
  return parsed !== null && HTTP_PROTOCOLS.has(parsed.protocol) ? trimmed : null;
}

const storageKeyFor = (gameKey: string) => `${STORAGE_PREFIX}${gameKey}${STORAGE_SUFFIX}`;

function readDismissed(gameKey: string): boolean {
  try {
    return localStorage.getItem(storageKeyFor(gameKey)) === '1';
  } catch {
    return false;
  }
}

function writeDismissed(gameKey: string): void {
  try {
    localStorage.setItem(storageKeyFor(gameKey), '1');
  } catch {
    // Blocked storage: dismissal still holds in memory for this visit.
  }
}

function resolveEnabledBoardElement(boardRoot: HTMLElement, target: BoardTarget): Element | null {
  if (target.disabled) return null;
  const selector = buildSelector({ kind: 'element', ref: target.ref });
  if (!selector) return null;
  const el = boardRoot.querySelector(selector);
  return el && el.getAttribute('aria-disabled') !== 'true' ? el : null;
}

function uniqueElements(elements: Iterable<Element>): Element[] {
  return [...new Set(elements)];
}

function collectBoardPulseTargets(boardRoot: HTMLElement | null, boardInteraction: BoardInteraction): Element[] {
  if (!boardRoot) return [];
  const resolved = boardInteraction.validElements
    .map((target) => resolveEnabledBoardElement(boardRoot, target))
    .filter((el): el is Element => el !== null);
  const matched = uniqueElements(
    resolved.length > 0
      ? resolved
      : boardRoot.querySelectorAll(`[${CANDIDATE_ATTRIBUTE}]:not([aria-disabled="true"])`),
  );
  return matched.length <= MAX_PULSED_BOARD_TARGETS ? matched : [matched[0]!];
}

function collectActionPanelPulseTarget(actionBarRoot: HTMLElement | null, hasBoardTargets: boolean): Element | null {
  if (!actionBarRoot) return null;
  const direct = actionBarRoot.querySelector(ACTION_MENU_SELECTOR)
    ?? actionBarRoot.querySelector(ACTION_CHOICE_SELECTOR);
  if (direct) return direct;
  return hasBoardTargets ? null : actionBarRoot.querySelector(ACTION_HANDOFF_SELECTOR);
}

function applyPulseSet(stamped: Set<Element>, nextTargets: Set<Element>): void {
  for (const el of stamped) {
    if (!nextTargets.has(el)) {
      el.removeAttribute(FIRST_TURN_PULSE_ATTRIBUTE);
      stamped.delete(el);
    }
  }
  for (const el of nextTargets) {
    if (!stamped.has(el)) {
      el.setAttribute(FIRST_TURN_PULSE_ATTRIBUTE, 'true');
      stamped.add(el);
    }
  }
}

function isSelfPulseMutation(records: MutationRecord[]): boolean {
  return records.every(
    (record) => record.type === 'attributes' && record.attributeName === FIRST_TURN_PULSE_ATTRIBUTE,
  );
}

const PULSE_OBSERVE_OPTIONS: MutationObserverInit = {
  subtree: true,
  childList: true,
  attributes: true,
  attributeFilter: ['disabled', 'aria-disabled', CANDIDATE_ATTRIBUTE, 'data-bs-action', 'data-bs-el-id'],
};

export interface UseFirstTurnTipOptions {
  tip: ComputedRef<string | null> | Ref<string | null | undefined>;
  gameKey: ComputedRef<string | null>;
  isMyTurn: ComputedRef<boolean>;
  completed: ComputedRef<boolean>;
  availableActions: ComputedRef<string[]>;
  actionsThisTurn: ComputedRef<number>;
  gameOver: ComputedRef<boolean>;
  inTutorial: ComputedRef<boolean>;
  isDemoRunning: ComputedRef<boolean>;
  isViewingHistory: ComputedRef<boolean>;
  playerSeat: Ref<number>;
  lastActionResult: ComputedRef<ResolvedAction | null>;
  bridgeAutoExecutingCount: Ref<number>;
  currentAction: Ref<string | null> | ComputedRef<string | null>;
  currentPickName: ComputedRef<string | null>;
  boardInteraction: BoardInteraction;
  boardRoot: ComputedRef<HTMLElement | null>;
  actionBarRoot: ComputedRef<HTMLElement | null>;
  helpUrl: ComputedRef<string | null>;
  hasHelpAction: ComputedRef<boolean>;
  triggerHelp: () => void;
}

export function useFirstTurnTip(options: UseFirstTurnTipOptions) {
  const tip = computed(() => normalizeTip(options.tip.value));
  const dismissedLocally = ref(false);
  // Bumped on dismiss so storedDismissed re-evaluates synchronously in the same tab.
  const storageTick = ref(0);

  const storedDismissed = computed(() => {
    void storageTick.value;
    const key = options.gameKey.value;
    return key ? readDismissed(key) : false;
  });

  const dismissed = computed(() => dismissedLocally.value || storedDismissed.value);
  const bridgeAutoExecutedThisTurn = ref(0);

  const suppressedByMode = computed(() =>
    options.gameOver.value
    || options.inTutorial.value
    || options.isDemoRunning.value
    || options.isViewingHistory.value,
  );

  const playerMovedThisTurn = computed(() =>
    options.actionsThisTurn.value > bridgeAutoExecutedThisTurn.value + options.bridgeAutoExecutingCount.value,
  );

  const canShowOnTurnOne = computed(() =>
    options.isMyTurn.value
    && !options.completed.value
    && options.availableActions.value.length > 0
    && !playerMovedThisTurn.value,
  );

  const visible = computed(() =>
    tip.value !== null && !dismissed.value && !suppressedByMode.value && canShowOnTurnOne.value,
  );

  const canAutoDismiss = () => tip.value !== null && !dismissed.value && !suppressedByMode.value;

  function dismiss(): void {
    dismissedLocally.value = true;
    const key = options.gameKey.value;
    if (key) writeDismissed(key);
    storageTick.value++;
  }

  // Sync flush runs inside resolveAction before executeAction's finally decrements bridgeAutoExecutingCount.
  watch(options.lastActionResult, (resolved) => {
    if (!resolved) return;
    if (options.bridgeAutoExecutingCount.value > 0) {
      if (resolved.result.success) bridgeAutoExecutedThisTurn.value++;
      return;
    }
    if (!resolved.result.success || resolved.seat !== options.playerSeat.value) return;
    if (canAutoDismiss()) dismiss();
  }, { flush: 'sync' });

  watch(options.actionsThisTurn, (count) => {
    if (count === 0) {
      bridgeAutoExecutedThisTurn.value = 0;
      return;
    }
    if (playerMovedThisTurn.value && options.isMyTurn.value && canAutoDismiss()) dismiss();
  });

  const stamped = new Set<Element>();

  function clearPulses(): void {
    applyPulseSet(stamped, new Set());
  }

  function syncPulses(): void {
    if (!visible.value) {
      clearPulses();
      return;
    }
    const boardTargets = collectBoardPulseTargets(options.boardRoot.value, options.boardInteraction);
    const panelTarget = collectActionPanelPulseTarget(options.actionBarRoot.value, boardTargets.length > 0);
    const nextTargets = new Set<Element>(boardTargets);
    if (panelTarget) nextTargets.add(panelTarget);
    applyPulseSet(stamped, nextTargets);
  }

  watch(
    [
      visible,
      options.boardRoot,
      options.actionBarRoot,
      () => options.availableActions.value.join(','),
      options.currentAction,
      options.currentPickName,
      () => options.boardInteraction.validElements.map((e) => `${e.id}:${e.disabled ?? ''}`).join(','),
    ],
    () => {
      void nextTick(syncPulses);
    },
    { immediate: true, flush: 'post' },
  );

  // Observe DOM mutations only while active so async choice buttons and dynamically rendered board anchors pick up the pulse.
  watch(
    [visible, options.boardRoot, options.actionBarRoot],
    ([isActive, boardEl, barEl], _previous, onCleanup) => {
      if (!isActive || typeof MutationObserver === 'undefined') {
        clearPulses();
        return;
      }
      const observer = new MutationObserver((records) => {
        if (!isSelfPulseMutation(records)) syncPulses();
      });
      if (boardEl) observer.observe(boardEl, PULSE_OBSERVE_OPTIONS);
      if (barEl) observer.observe(barEl, PULSE_OBSERVE_OPTIONS);
      syncPulses();
      onCleanup(() => {
        observer.disconnect();
        clearPulses();
      });
    },
    { immediate: true, flush: 'post' },
  );

  onUnmounted(clearPulses);

  return {
    tip,
    visible,
    helpUrl: options.helpUrl,
    hasHelpAction: options.hasHelpAction,
    triggerHelp: options.triggerHelp,
    dismiss,
  };
}
