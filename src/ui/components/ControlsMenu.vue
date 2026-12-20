<script setup lang="ts">
import { computed, inject, ref, nextTick, onMounted, onUnmounted } from 'vue';
import { useFocusTrap } from '../composables/useFocusTrap';
import type { PlayerPreferences } from '../player-preferences.js';
import PlayerPreferenceItems from './PlayerPreferenceItems.vue';
import MenuCommandItems from './MenuCommandItems.vue';
import SoundMenuItems from './SoundMenuItems.vue';
import type { MenuCommand } from '../composables/menuCommands.js';
import { reduceMotionPreference } from '../composables/reducedMotion.js';
import { actionHelpPreference } from '../composables/actionHelp.js';
import { handednessPreference } from '../composables/handedness.js';
import { ZOOM_MIN, ZOOM_MAX } from '../composables/useBoardZoom';
import ShellIcon from './ShellIcon.vue';
import { CONTROLS_CLOSED_KEY } from './shellBar.js';

const props = withDefaults(defineProps<{
  play?: {
    autoEndTurn: boolean;
    zoom: number;
    canUndo: boolean;
  };
  showDemo?: boolean;
  isDemoRunning?: boolean;
  hasActionHelp?: boolean;
  handedness?: boolean;
  teachingDisabled?: boolean;
  preferences?: PlayerPreferences;
  panelPreference?: PlayerPreferences | null;
  commands?: readonly MenuCommand[];
}>(), {
  hasActionHelp: true,
  teachingDisabled: false,
  commands: () => [],
});

const emit = defineEmits<{
  'update:autoEndTurn': [value: boolean];
  'update:zoom': [value: number];
  'reset-zoom': [];
  'undo': [];
  'demo-toggle': [];
}>();

const builtInPreferences = computed(() => [
  reduceMotionPreference(),
  ...(props.hasActionHelp ? [actionHelpPreference()] : []),
  ...(props.handedness ? [handednessPreference()] : []),
]);

const isOpen = ref(false);
const menuRoot = ref<HTMLElement | null>(null);
const menuRef = ref<HTMLElement | null>(null);
const triggerRef = ref<HTMLElement | null>(null);
// Teleported to body with fixed position so no ancestor overflow, such as the action bar's overflow-y:auto, can clip it.
const menuStyle = ref<Record<string, string>>({});
const opensDown = ref(false);

const { open: openTrap, close: closeTrap, handleKeydown: trapKeydown } = useFocusTrap(menuRef, {
  escapeToClose: true,
  onClose: () => close(false),
});

const ITEM_STEPS: Record<string, (at: number) => number> = {
  ArrowDown: (at) => at + 1,
  ArrowUp: (at) => (at === -1 ? 0 : at) - 1,
  Home: () => 0,
  End: () => -1,
};

function handleKeydown(e: KeyboardEvent) {
  const menu = menuRef.value!;
  const items = Array.from(menu.querySelectorAll<HTMLElement>('[role^="menuitem"]'));
  const at = items.indexOf(e.target as HTMLElement);
  const step = ITEM_STEPS[e.key];
  if (!step || !items.length || (at === -1 && e.target !== menu)) {
    trapKeydown(e);
    return;
  }
  e.preventDefault();
  items.at(step(at) % items.length)!.focus();
}

// Enter and Space on a button fire click too, so this one guard keeps every way of choosing a disabled item inert (#1465).
function ignoreDisabledItem(e: MouseEvent) {
  if ((e.target as Element).closest('[aria-disabled="true"]')) e.stopPropagation();
}

const MENU_WIDTH = 300;
const EDGE = 8;

// Opens toward the side with more room: down from the phone's top bar, up from the sidebar's footer.
function computePosition() {
  const el = triggerRef.value;
  if (!el) return;
  const r = el.getBoundingClientRect();
  const width = Math.min(MENU_WIDTH, window.innerWidth - 2 * EDGE);
  const left = Math.max(EDGE, Math.min(r.left, window.innerWidth - width - EDGE));
  const below = window.innerHeight - r.bottom;
  opensDown.value = below >= r.top;
  menuStyle.value = {
    position: 'fixed',
    zIndex: '70',
    left: `${Math.round(left)}px`,
    width: `${Math.round(width)}px`,
    ...(opensDown.value
      ? { top: `${Math.round(r.bottom + 6)}px`, maxHeight: `calc(${Math.round(below - 12)}px - var(--bsg-safe-bottom))` }
      : { bottom: `${Math.round(window.innerHeight - r.top + 6)}px`, maxHeight: `calc(${Math.round(r.top - 12)}px - var(--bsg-safe-top))` }),
  };
}

function toggle() {
  if (isOpen.value) {
    close();
  } else {
    computePosition();
    isOpen.value = true;
    nextTick(() => openTrap());
  }
}

const closed = inject(CONTROLS_CLOSED_KEY, null);

// Escape backs out to the trigger only; a command or a tap elsewhere also tells the phone menu to close.
function close(done = true) {
  if (!isOpen.value) return;
  closeTrap();
  isOpen.value = false;
  if (done) closed?.();
}

function handleOutsideClick(event: PointerEvent) {
  const target = event.target as Node;
  const root = menuRoot.value;
  const menu = menuRef.value;
  if (root && !root.contains(target) && (!menu || !menu.contains(target))) {
    close();
  }
}

onMounted(() => {
  document.addEventListener('pointerdown', handleOutsideClick);
});

onUnmounted(() => {
  document.removeEventListener('pointerdown', handleOutsideClick);
});

function handleZoomInput(event: Event) {
  const value = parseFloat((event.target as HTMLInputElement).value);
  emit('update:zoom', value);
}

function handleUndo() {
  emit('undo');
  close();
}

function runCommand(command: MenuCommand) {
  close();
  command.run();
}
</script>

<template>
  <div ref="menuRoot" class="controls-menu">
    <button
      ref="triggerRef"
      class="menubtn"
      type="button"
      aria-label="Game controls"
      aria-haspopup="menu"
      :aria-expanded="isOpen"
      @click="toggle"
    >
      <ShellIcon name="controls" />
      <span class="menubtn__label">Game controls</span>
    </button>

    <Teleport to="body">
    <div v-if="isOpen" ref="menuRef" role="menu" aria-label="Game controls" class="menu" :class="{ 'menu--down': opensDown }" tabindex="-1" :style="menuStyle" @keydown="handleKeydown" @click.capture="ignoreDisabledItem">
      <template v-if="play">
        <div class="grouplabel">Play</div>

        <button
          class="mi"
          type="button"
          role="menuitemcheckbox"
          :aria-checked="play.autoEndTurn"
          @click="emit('update:autoEndTurn', !play.autoEndTurn)"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l5 5L20 7" stroke-linecap="round" stroke-linejoin="round"/></svg>
          Auto end turn
          <span class="r">
            <span class="toggle" :class="{ on: play.autoEndTurn }"></span>
          </span>
        </button>

        <button
          class="mi"
          type="button"
          role="menuitem"
          :aria-disabled="!play.canUndo"
          @click="handleUndo"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14L4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3" stroke-linecap="round" stroke-linejoin="round"/></svg>
          Undo last action
        </button>

        <div class="mi zoom-mi" role="group" aria-label="Zoom">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M11 8v6M8 11h6M21 21l-4-4" stroke-linecap="round"/></svg>
          Zoom
          <span class="r">
            <input
              type="range"
              class="zoom-range"
              :min="ZOOM_MIN"
              :max="ZOOM_MAX"
              step="0.1"
              :value="play.zoom"
              aria-label="Zoom"
              :aria-valuetext="Math.round(play.zoom * 100) + '%'"
              @input="handleZoomInput"
            />
            <button
              type="button"
              class="zoom-reset"
              role="menuitem"
              title="Back to 100%"
              @click="emit('reset-zoom')"
            >
              100%
            </button>
          </span>
        </div>
        <div class="sep"></div>
      </template>

      <template v-if="commands.length">
        <div class="grouplabel">Game</div>
        <MenuCommandItems :commands="commands" @run="runCommand" />
        <div class="sep"></div>
      </template>

      <div class="grouplabel">Preferences</div>
      <PlayerPreferenceItems v-for="(builtIn, index) in builtInPreferences" :key="index" :preferences="builtIn" />
      <SoundMenuItems />
      <PlayerPreferenceItems v-if="panelPreference" :preferences="panelPreference" />
      <PlayerPreferenceItems v-if="preferences" :preferences="preferences" />

      <template v-if="showDemo && !teachingDisabled">
        <div class="sep"></div>
        <div class="grouplabel">Teaching</div>

        <button
          class="mi"
          type="button"
          role="menuitem"
          @click="emit('demo-toggle'); close()"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3l14 9-14 9V3z" stroke-linecap="round" stroke-linejoin="round"/></svg>
          {{ isDemoRunning ? 'Stop demo' : 'Watch bot demo' }}
        </button>
      </template>
    </div>
    </Teleport>
  </div>
</template>

<style scoped>
.controls-menu {
  position: relative;
  flex: none;
}

.menubtn {
  height: 44px;
  min-width: 44px;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--bsg-r-sm);
  background: transparent;
  border: 1px solid var(--bsg-line);
  color: var(--bsg-ink);
  font-family: var(--bsg-font);
  font-size: var(--bsg-text-sm);
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
}
/* Shown only where the button is a labelled row, such as the phone bar's overflow menu. */
.menubtn__label {
  display: none;
}
@media (pointer: coarse) {
  .menu :deep(.mi) {
    min-height: 44px;
  }
  .menu :deep(input[type='range']),
  .zoom-reset {
    min-height: 44px;
    margin-block: -10px;
  }
}
@media (hover: hover) {
  .menubtn:hover {
    color: var(--bsg-ink);
    border-color: var(--bsg-line-2);
  }
}

.menu {
  /* Teleported out of the shell root, so it does not inherit the shell's font (#451). */
  font-family: var(--bsg-font);
  background: var(--bsg-surface);
  border: 1px solid var(--bsg-line);
  border-radius: var(--bsg-r-lg);
  box-shadow: var(--bsg-shadow);
  padding: 8px;
  box-sizing: border-box;
  overflow-y: auto;
  animation: pop var(--bsg-dur-fast) var(--bsg-ease);
}

@keyframes pop {
  from { opacity: 0; transform: translateY(6px); }
  to   { opacity: 1; transform: none; }
}
.menu--down {
  animation-name: pop-down;
}
@keyframes pop-down {
  from { opacity: 0; transform: translateY(-6px); }
  to   { opacity: 1; transform: none; }
}

.grouplabel {
  font-family: var(--bsg-mono);
  font-size: 10px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--bsg-ink-3);
  padding: 10px 10px 5px;
}

.menu :deep(.mi) {
  display: flex;
  align-items: center;
  gap: 11px;
  width: 100%;
  padding: 10px;
  border-radius: var(--bsg-r-sm);
  background: none;
  border: none;
  color: var(--bsg-ink);
  font-family: var(--bsg-font);
  font-size: var(--bsg-text-sm);
  cursor: pointer;
  text-align: left;
}
@media (hover: hover) {
  .menu :deep(.mi:hover) {
    background: var(--bsg-surface-2);
  }
}
.menu :deep(.mi[aria-disabled='true']) {
  background: var(--bsg-disabled-surface);
  color: var(--bsg-disabled-ink);
  cursor: not-allowed;
}
.menu :deep(.mi svg) {
  width: 18px;
  height: 18px;
  stroke: currentColor;
  fill: none;
  stroke-width: 1.8;
  color: var(--bsg-ink-2);
  flex: none;
}
.menu :deep(.mi .r) {
  margin-left: auto;
  color: var(--bsg-ink-3);
  font-size: var(--bsg-text-xs);
  display: flex;
  align-items: center;
  gap: 8px;
}

.menu :deep(.mi-command) {
  padding-left: 39px;
}

/* A group, since a menu item's children are hidden from screen readers. */
.zoom-mi {
  cursor: default;
}
.zoom-range {
  accent-color: var(--bsg-accent);
  width: 84px;
}
.zoom-reset {
  border: 1px solid var(--bsg-line-2);
  border-radius: var(--bsg-r-pill);
  background: none;
  color: var(--bsg-ink-2);
  font: inherit;
  font-size: 0.72rem;
  padding: 1px 8px;
  cursor: pointer;
  flex: none;
}
@media (hover: hover) {
  .zoom-reset:hover {
    border-color: var(--bsg-accent);
    color: var(--bsg-accent);
  }
}

.sep {
  height: 1px;
  background: var(--bsg-line);
  margin: 6px 8px;
}

.menu :deep(.toggle) {
  width: 38px;
  height: 22px;
  border-radius: var(--bsg-r-pill);
  background: var(--bsg-line-2);
  position: relative;
  transition: background var(--bsg-dur-fast);
  flex: none;
}
.menu :deep(.toggle::after) {
  content: "";
  position: absolute;
  top: 2px;
  left: 2px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.95);
  transition: left var(--bsg-dur-fast);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3);
}
.menu :deep(.toggle.on) {
  background: var(--bsg-accent);
}
.menu :deep(.toggle.on::after) {
  left: 18px;
}
</style>
