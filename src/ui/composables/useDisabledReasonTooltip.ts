// Module-scoped, not provide/inject: v-disabled-reason runs on plain DOM in game components with no injection context.

import { ref, readonly } from 'vue';

export const DISABLED_TOOLTIP_ID = 'bs-disabled-reason-tip';

export const DISABLED_TOOLTIP_MAX_WIDTH = 260;

const text = ref<string | null>(null);
const anchor = ref<HTMLElement | null>(null);
const showCount = ref(0);

let dismissDoc: Document | null = null;

// Blur on the shell's own window is the one event that crosses the iframe boundary when a press lands outside it (#266).
let dismissView: Window | null = null;

// Touch has no mouseleave; capture phase so the old tooltip hides before the newly tapped control opens its own.
function onDocumentPointerDown(event: Event): void {
  const target = event.target as Node | null;
  const el = anchor.value;
  if (el && target && el.contains(target)) return;
  hideDisabledReason();
}

function onViewBlur(): void {
  hideDisabledReason();
}

function attachDismiss(doc: Document): void {
  if (dismissDoc === doc) return;
  detachDismiss();
  doc.addEventListener('pointerdown', onDocumentPointerDown, true);
  dismissDoc = doc;
  dismissView = doc.defaultView;
  dismissView?.addEventListener('blur', onViewBlur);
}

function detachDismiss(): void {
  dismissDoc?.removeEventListener('pointerdown', onDocumentPointerDown, true);
  dismissDoc = null;
  dismissView?.removeEventListener('blur', onViewBlur);
  dismissView = null;
}

// Focus the panel restores after a redraw can land on a dimmed control; a tooltip opened by it would never close (#261).
let keyboardModality = true;

const modalityDocs = new WeakSet<Document>();

function onModalityKey(): void {
  keyboardModality = true;
}

function onModalityPointer(): void {
  keyboardModality = false;
}

export function trackInputModality(doc: Document): void {
  if (modalityDocs.has(doc)) return;
  modalityDocs.add(doc);
  doc.addEventListener('keydown', onModalityKey, true);
  doc.addEventListener('pointerdown', onModalityPointer, true);
}

export function isKeyboardModality(): boolean {
  return keyboardModality;
}

export function showDisabledReason(element: HTMLElement, reason: string): void {
  text.value = reason;
  anchor.value = element;
  showCount.value++;
  attachDismiss(element.ownerDocument);
}

export function showDisabledReasonOnFocus(element: HTMLElement, reason: string): void {
  if (!keyboardModality) return;
  showDisabledReason(element, reason);
}

// Moving between controls, the new show lands before the old hide, so an unguarded hide would blank the new tooltip.
export function hideDisabledReason(element?: HTMLElement): void {
  if (element && anchor.value !== element) return;
  text.value = null;
  anchor.value = null;
  detachDismiss();
}

export function useDisabledReasonTooltip() {
  return {
    text: readonly(text),
    anchor: readonly(anchor),
    showCount: readonly(showCount),
  };
}
