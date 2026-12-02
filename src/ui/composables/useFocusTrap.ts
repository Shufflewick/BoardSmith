// aria-modal is only an assistive-tech hint; inert on the background is what keeps Tab inside the dialog.
import { nextTick, onScopeDispose, type Ref } from 'vue';
import { handleEscape } from '../utils/escape.js';

export interface FocusTrapOptions {
  /** Whether pressing Escape calls onClose. Defaults to true. */
  escapeToClose?: boolean;
  /** Called when the trap decides the dialog should close (Escape key, when enabled). */
  onClose?: () => void;
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not(:disabled)',
  'input:not(:disabled)',
  'select:not(:disabled)',
  'textarea:not(:disabled)',
  'iframe',
  'object',
  'embed',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable]',
].join(', ');

// A hidden or inert match cannot take focus, so the Tab wrap must not stop on it (#1024).
function canTakeFocus(el: HTMLElement): boolean {
  if (el.closest('[inert]')) return false;
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    if (getComputedStyle(node).display === 'none') return false;
  }
  return getComputedStyle(el).visibility === 'visible';
}

export function getFocusable(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(canTakeFocus);
}

// Only the newest trap is modal and inert is recomputed from the stack; outside-modal and hidden nodes stay live (#863, #1028).

const openTraps: Array<Ref<HTMLElement | null>> = [];
let inertAdded: HTMLElement[] = [];

function inertSiblingsOf(node: HTMLElement, parent: HTMLElement) {
  for (const sibling of Array.from(parent.children) as HTMLElement[]) {
    if (sibling === node || sibling.hidden || sibling.hasAttribute('inert') || sibling.hasAttribute('data-bs-outside-modal')) continue;
    sibling.setAttribute('inert', '');
    inertAdded.push(sibling);
  }
}

const topTrap = () => openTraps.filter((r) => r.value).at(-1);

function syncInert() {
  for (const el of inertAdded) el.removeAttribute('inert');
  inertAdded = [];
  let node = topTrap()?.value ?? null;
  while (node && node !== document.body && node.parentElement) {
    inertSiblingsOf(node, node.parentElement);
    node = node.parentElement;
  }
}

export function useFocusTrap(
  dialogRef: Ref<HTMLElement | null>,
  options?: FocusTrapOptions,
) {
  const escapeToClose = options?.escapeToClose ?? true;
  let previouslyFocused: HTMLElement | null = null;

  // A browser drops focus from a disabled or removed item to body, out of reach of the dialog's keydown (#1453, #1457).
  function refocusDisabledItem(e: FocusEvent) {
    const dialog = dialogRef.value;
    const lost = e.target as HTMLElement;
    if (e.relatedTarget || !dialog?.contains(lost)) return;
    // A removed item is still attached when its focusout fires, so look once the change is done.
    queueMicrotask(() => {
      if (topTrap() !== dialogRef || document.activeElement !== document.body) return;
      if (!lost.isConnected || (!lost.matches(':disabled') && canTakeFocus(lost))) return;
      const focusable = getFocusable(dialog);
      const next = focusable.find((el) => lost.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
      (next ?? focusable.at(-1) ?? dialog).focus();
    });
  }

  let focusedItem: HTMLElement | null = null;
  let focusedSlot = 0;
  function track(el: EventTarget | null) {
    const dialog = dialogRef.value;
    if (!dialog || !(el instanceof HTMLElement) || !dialog.contains(el)) return;
    focusedItem = el;
    focusedSlot = Math.max(0, getFocusable(dialog).indexOf(el));
  }
  const trackFocus = (e: FocusEvent) => track(e.target);

  // WebKit fires no focusout when it removes the focused item, so a removal is seen in the DOM itself (#1618).
  const refocusRemovedItem = new MutationObserver(() => {
    const dialog = dialogRef.value;
    if (!dialog || !focusedItem) return;
    if (focusedItem.isConnected) return track(focusedItem);
    if (topTrap() !== dialogRef || document.activeElement !== document.body) return;
    const focusable = getFocusable(dialog);
    (focusable[Math.min(focusedSlot, focusable.length - 1)] ?? dialog).focus();
  });

  function open() {
    if (openTraps.includes(dialogRef)) return;
    previouslyFocused = document.activeElement as HTMLElement | null;
    openTraps.push(dialogRef);
    syncInert();
    document.addEventListener('focusout', refocusDisabledItem);
    document.addEventListener('focusin', trackFocus);
    nextTick(() => {
      if (!dialogRef.value) return;
      if (openTraps.includes(dialogRef)) refocusRemovedItem.observe(dialogRef.value, { childList: true, subtree: true });
      const focusable = getFocusable(dialogRef.value);
      focusable[0]?.focus();
      track(document.activeElement);
    });
  }

  function close() {
    const index = openTraps.indexOf(dialogRef);
    if (index === -1) return;
    openTraps.splice(index, 1);
    syncInert();
    document.removeEventListener('focusout', refocusDisabledItem);
    document.removeEventListener('focusin', trackFocus);
    refocusRemovedItem.disconnect();
    focusedItem = null;
    previouslyFocused?.focus();
  }

  // An owner that unmounts while open (ControlsMenu, #862) must not leave the app inert.
  onScopeDispose(() => {
    close();
  });

  function handleKeydown(e: KeyboardEvent) {
    if (escapeToClose && options?.onClose) handleEscape(e, options.onClose);

    if (e.key !== 'Tab' || !dialogRef.value) return;

    const focusable = getFocusable(dialogRef.value);
    if (focusable.length === 0) return;

    const first = focusable[0];
    const last = focusable[focusable.length - 1];

    if (e.shiftKey) {
      if (document.activeElement === first) {
        e.preventDefault();
        last.focus();
      }
    } else {
      if (document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  return { open, close, handleKeydown };
}
