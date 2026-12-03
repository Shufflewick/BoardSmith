<script setup lang="ts">
import { onBeforeUnmount } from 'vue';
import type { RealtimeControl } from './controls.js';

const props = defineProps<{
  controls: readonly RealtimeControl[];
  /** The controls held now, from the page's one input state. */
  held: readonly string[];
  hold(holder: string, control: string | null): void;
}>();

// Every holder this panel has used, so it lets go of all of them when it leaves the page.
const holders = new Set<string>();
function hold(holder: string, control: string | null): void {
  holders.add(`panel:${holder}`);
  props.hold(`panel:${holder}`, control);
}
onBeforeUnmount(() => {
  for (const holder of holders) props.hold(holder, null);
});

const ACTIVATES = new Set(['Space', 'Enter', 'NumpadEnter']);

function pointerDown(event: PointerEvent, control: string): void {
  if (event.button !== 0) return;
  event.preventDefault();
  (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
  hold(`pointer:${event.pointerId}`, control);
}
function pointerUp(event: PointerEvent): void {
  hold(`pointer:${event.pointerId}`, null);
}
// A mouse press takes no focus (mousedown is prevented), so Space and Enter after it still reach the game's keys.
// Default prevented on both, so the browser makes no click of it and the page's own key handler leaves it alone.
function keyDown(event: KeyboardEvent, control: string): void {
  if (!ACTIVATES.has(event.code)) return;
  event.preventDefault();
  hold('focus', control);
}
function keyUp(event: KeyboardEvent): void {
  if (!ACTIVATES.has(event.code)) return;
  event.preventDefault();
  hold('focus', null);
}
// A click with no pointer or key behind it is assistive technology activating the button: a tap.
function click(event: MouseEvent, control: string): void {
  if (event.detail !== 0) return;
  hold('click', control);
  hold('click', null);
}

const ARROWS: Readonly<Record<string, string>> = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' };
const keyName = (code: string) => code.replace(/^(Key|Digit)/, '');
</script>

<template>
  <div class="realtime-controls" role="group" aria-label="Controls" data-testid="bs-realtime-controls">
    <button
      v-for="control in controls"
      :key="control.name"
      type="button"
      class="realtime-control"
      :class="{ held: held.includes(control.name) }"
      :data-bs-control="control.name"
      :aria-pressed="held.includes(control.name)"
      :aria-keyshortcuts="control.keys.map(keyName).join(' ') || undefined"
      @pointerdown="pointerDown($event, control.name)"
      @mousedown.prevent
      @pointerup="pointerUp"
      @pointercancel="pointerUp"
      @lostpointercapture="pointerUp"
      @keydown="keyDown($event, control.name)"
      @keyup="keyUp"
      @blur="hold('focus', null)"
      @click="click($event, control.name)"
      @contextmenu.prevent
    >
      {{ control.label }}
      <span v-if="control.keys.length > 0" class="realtime-control__keys" aria-hidden="true">
        <kbd v-for="code in control.keys" :key="code">{{ ARROWS[code] ?? keyName(code) }}</kbd>
      </span>
    </button>
  </div>
</template>

<style scoped>
.realtime-controls {
  display: flex;
  flex-wrap: wrap;
  gap: var(--bsg-s2);
  align-items: center;
}

.realtime-control {
  display: inline-flex;
  align-items: center;
  gap: var(--bsg-s2);
  min-height: var(--bsg-tap-min, 44px);
  padding: 8px 14px;
  border: 2px solid var(--bsg-accent);
  border-radius: var(--bsg-r-md);
  background: var(--bsg-surface);
  color: var(--bsg-ink);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
}

.realtime-control.held {
  background: var(--bsg-accent);
  color: var(--bsg-accent-ink);
}

.realtime-control:focus-visible {
  outline: 2px solid var(--bsg-ring);
  outline-offset: 2px;
}

.realtime-control__keys {
  display: inline-flex;
  gap: 2px;
  font-weight: 400;
  font-size: 0.8em;
}

.realtime-control__keys kbd {
  font-family: var(--bsg-mono);
  padding: 0 4px;
  border: 1px solid currentColor;
  border-radius: var(--bsg-r-sm);
}

@media (pointer: coarse) {
  .realtime-controls {
    gap: 6px;
  }
  .realtime-control {
    padding: 8px 10px;
  }
  .realtime-control__keys {
    display: none;
  }
}
</style>
