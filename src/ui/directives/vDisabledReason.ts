// Uses aria-disabled, not native disabled, which drops the control from the tab order so keyboard users never reach the reason.

import type { Directive, DirectiveBinding } from 'vue';
import {
  showDisabledReason,
  showDisabledReasonOnFocus,
  hideDisabledReason,
  trackInputModality,
  useDisabledReasonTooltip,
} from '../composables/useDisabledReasonTooltip.js';

/** Why a control is disabled, or `false`/`null`/`undefined` when it is not. */
export type DisabledReason = string | false | null | undefined;

/**
 * True when the reason marks the control disabled.
 *
 * An EMPTY string is not a reason and does not disable — that stops a
 * `disabled: ''` slipping through as a dead button with a blank tooltip, which
 * is the exact failure this directive exists to prevent.
 */
export function isDisabled(reason: DisabledReason): reason is string {
  return typeof reason === 'string' && reason.length > 0;
}

interface Attached {
  reason: string;
  description: HTMLElement;
  show: () => void;
  showOnFocus: () => void;
  hide: () => void;
  blockPointer: (e: Event) => void;
  revealOnPointer: () => void;
  blockKey: (e: KeyboardEvent) => void;
}

const attached = new WeakMap<HTMLElement, Attached>();

let descriptionCount = 0;

function detach(el: HTMLElement): void {
  const a = attached.get(el);
  if (!a) return;
  el.removeEventListener('mouseenter', a.show);
  el.removeEventListener('focus', a.showOnFocus);
  el.removeEventListener('mouseleave', a.hide);
  el.removeEventListener('blur', a.hide);
  el.removeEventListener('pointerdown', a.revealOnPointer);
  el.removeEventListener('click', a.blockPointer, true);
  el.removeEventListener('keydown', a.blockKey, true);
  attached.delete(el);
  a.description.remove();
  hideDisabledReason(el);
  el.removeAttribute('aria-disabled');
  el.removeAttribute('aria-describedby');
  el.removeAttribute('data-bs-disabled-reason');
}

function attach(el: HTMLElement, reason: string): void {
  const existing = attached.get(el);
  if (existing) {
    if (existing.reason === reason) return;
    existing.reason = reason;
    existing.description.textContent = reason;
    el.setAttribute('data-bs-disabled-reason', reason);
    if (useDisabledReasonTooltip().anchor.value === el) showDisabledReason(el, reason);
    return;
  }

  // Kept in the document so browse mode and iOS VoiceOver read it; under <body> so Vue's patching of el's siblings never meets it.
  const description = el.ownerDocument.createElement('span');
  description.id = `bs-disabled-reason-${++descriptionCount}`;
  description.hidden = true;
  description.textContent = reason;
  el.ownerDocument.body.appendChild(description);

  const bundle: Attached = {
    reason,
    description,
    show: () => showDisabledReason(el, attached.get(el)?.reason ?? reason),
    showOnFocus: () => showDisabledReasonOnFocus(el, attached.get(el)?.reason ?? reason),
    hide: () => hideDisabledReason(el),
    // Touch fires no mouseenter and browsers differ on whether a tap synthesizes a click; pointerdown is sent by every input type.
    revealOnPointer: () => showDisabledReason(el, attached.get(el)?.reason ?? reason),
    blockPointer: (e: Event) => {
      // Capture phase runs before Vue's listeners at the target, so stopImmediatePropagation really prevents the control's own @click.
      e.preventDefault();
      e.stopImmediatePropagation();
      showDisabledReason(el, attached.get(el)?.reason ?? reason);
    },
    blockKey: (e: KeyboardEvent) => {
      if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      showDisabledReason(el, attached.get(el)?.reason ?? reason);
    },
  };

  trackInputModality(el.ownerDocument);
  el.addEventListener('mouseenter', bundle.show);
  el.addEventListener('focus', bundle.showOnFocus);
  el.addEventListener('mouseleave', bundle.hide);
  el.addEventListener('blur', bundle.hide);
  el.addEventListener('pointerdown', bundle.revealOnPointer);
  el.addEventListener('click', bundle.blockPointer, true);
  el.addEventListener('keydown', bundle.blockKey, true);
  attached.set(el, bundle);

  el.setAttribute('aria-disabled', 'true');
  el.setAttribute('aria-describedby', description.id);
  el.setAttribute('data-bs-disabled-reason', reason);
}

function apply(el: HTMLElement, binding: DirectiveBinding<DisabledReason>): void {
  const reason = binding.value;
  if (isDisabled(reason)) {
    attach(el, reason);
    return;
  }
  detach(el);
}

/**
 * The directive. In `<script setup>`, importing it as `vDisabledReason` is
 * enough to use `v-disabled-reason` in the template; elsewhere register it with
 * `app.directive('disabled-reason', vDisabledReason)`.
 */
export const vDisabledReason: Directive<HTMLElement, DisabledReason> = {
  mounted: apply,
  updated: apply,
  unmounted: detach,
};
