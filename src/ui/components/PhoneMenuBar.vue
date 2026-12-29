<script setup lang="ts">
// The phone's open menu bar: the items by priority that fit at 44px, the rest in an overflow menu (#2084).
import { computed, provide, ref, watch } from 'vue';
import ShellButton from './ShellButton.vue';
import ShellPopover from './ShellPopover.vue';
import type { HostChrome } from '../host/format.js';
import { barButton, barByPriority, CONTROLS_CLOSED_KEY, fitBar, inDisplayOrder, unreadFor, type ActionsState, type BarItem, type HostBarItem } from './shellBar.js';

const props = defineProps<{
  chrome: HostChrome | null;
  hasControls: boolean;
  actions: ActionsState;
}>();

const emit = defineEmits<{
  choose: [item: HostBarItem];
  'toggle-actions': [];
  'controls-closed': [];
}>();

// Game controls run from this menu, so the menu gets out of the way of what they did.
provide(CONTROLS_CLOSED_KEY, () => emit('controls-closed'));

const byPriority = computed(() => barByPriority(props.chrome, props.hasControls));
const shownCount = ref(Number.POSITIVE_INFINITY);
const shown = computed(() => inDisplayOrder(byPriority.value.slice(0, shownCount.value)));
const overflow = computed(() => inDisplayOrder(byPriority.value.slice(shownCount.value)));
const overflowUnread = computed(() => overflow.value.reduce((sum, item) => sum + unreadFor(item, props.chrome), 0));
const describe = (item: BarItem) => barButton(item, props.chrome, props.actions);
const MORE = { icon: 'menu', label: 'More' } as const;

const barEl = ref<HTMLElement | null>(null);
const probeEl = ref<HTMLElement | null>(null);

function measure(): void {
  const bar = barEl.value;
  const probe = probeEl.value;
  if (!bar || !probe) return;
  const gap = parseFloat(getComputedStyle(bar).columnGap) || 0;
  const cost = (item: BarItem | 'menu') => probe.querySelector(`[data-bar-item="${item}"]`)!.getBoundingClientRect().width + gap;
  shownCount.value = fitBar(byPriority.value.map(cost), bar.clientWidth, cost('menu'));
}

watch([barEl, probeEl, byPriority], ([bar, probe], _previous, onCleanup) => {
  if (!bar || !probe) return;
  const observer = new ResizeObserver(measure);
  observer.observe(bar);
  for (const button of probe.children) observer.observe(button);
  measure();
  onCleanup(() => observer.disconnect());
}, { flush: 'post' });

const overflowOpen = ref(false);
const moreButton = ref<InstanceType<typeof ShellButton> | null>(null);
const openerEl = computed(() => (moreButton.value?.$el as HTMLElement | undefined) ?? null);
const theme = computed(() => props.chrome?.theme);

function activate(item: BarItem): void {
  overflowOpen.value = false;
  if (item === 'actions') emit('toggle-actions');
  else emit('choose', item as HostBarItem);
}
</script>

<template>
  <div ref="barEl" class="menu-bar" role="group" aria-label="Menu">
    <div ref="probeEl" class="menu-bar__probe" aria-hidden="true" inert>
      <span v-for="item in byPriority" :key="item" class="menu-bar__probe-item" :data-bar-item="item"><ShellButton v-bind="describe(item)" /></span>
      <span class="menu-bar__probe-item" data-bar-item="menu"><ShellButton v-bind="MORE" /></span>
    </div>

    <template v-for="item in shown" :key="item">
      <slot v-if="item === 'controls'" name="controls"></slot>
      <ShellButton v-else v-bind="describe(item)" :class="{ 'menu-bar__home': item === 'home' }" @click="activate(item)" />
    </template>
    <ShellButton v-if="overflow.length > 0" ref="moreButton" v-bind="MORE" :unread="overflowUnread" :expanded="overflowOpen" @click="overflowOpen = !overflowOpen" />
    <ShellPopover :open="overflowOpen" label="More" placement="below" :opener="openerEl" :style="theme" @close="overflowOpen = false">
      <template v-for="item in overflow" :key="item">
        <div v-if="item === 'controls'" class="menu-bar__controls-row"><slot name="controls"></slot></div>
        <ShellButton v-else v-bind="describe(item)" row @click="activate(item)" />
      </template>
    </ShellPopover>
  </div>
</template>

<style scoped>
/* Home holds the start and the rest the end, whichever of them fit. */
.menu-bar {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 2px;
}
.menu-bar__home {
  margin-right: auto;
}
/* No size of its own, so the row it measures never widens the strip into a sideways scroll. */
.menu-bar__probe {
  position: absolute;
  top: 0;
  left: 0;
  width: 0;
  height: 0;
  overflow: hidden;
  display: flex;
  visibility: hidden;
  pointer-events: none;
}
.menu-bar__probe-item {
  display: flex;
}
/* The game's controls menu button, drawn as an overflow row with its label. */
.menu-bar__controls-row :deep(.menubtn) {
  width: 100%;
  justify-content: flex-start;
  gap: 10px;
  padding: 0 10px;
  border-color: transparent;
}
.menu-bar__controls-row :deep(.menubtn__label) {
  display: inline;
}
</style>
