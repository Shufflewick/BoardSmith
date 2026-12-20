<script setup lang="ts">
// The phone's open menu bar: the items by priority that fit at 44px, the rest in an overflow menu (#2084).
import { computed, ref, watch } from 'vue';
import ShellButton from './ShellButton.vue';
import ShellPopover from './ShellPopover.vue';
import type { HostChrome } from '../hostChrome.js';
import { barByPriority, fitBar, HOST_ITEM_LABELS, inDisplayOrder, unreadFor, type BarItem, type HostBarItem } from './shellBar.js';

const props = defineProps<{
  chrome: HostChrome | null;
  hasControls: boolean;
  actionsName: string;
  actionsAttention: boolean;
  actionsExpanded: boolean;
}>();

const emit = defineEmits<{
  choose: [item: HostBarItem];
  'toggle-actions': [];
}>();

const byPriority = computed(() => barByPriority(props.chrome, props.hasControls));
const shownCount = ref(Number.POSITIVE_INFINITY);
const shown = computed(() => inDisplayOrder(byPriority.value.slice(0, shownCount.value)));
const overflow = computed(() => inDisplayOrder(byPriority.value.slice(shownCount.value)));
const overflowUnread = computed(() => overflow.value.reduce((sum, item) => sum + unreadFor(item, props.chrome), 0));
const leading = computed(() => shown.value.filter((item) => item === 'home'));
const trailing = computed(() => shown.value.filter((item) => item !== 'home'));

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

function choose(item: HostBarItem): void {
  overflowOpen.value = false;
  emit('choose', item);
}

function toggleActions(): void {
  overflowOpen.value = false;
  emit('toggle-actions');
}

const hostItem = (item: BarItem) => item as HostBarItem;
const helpHref = (item: BarItem) => (item === 'help' ? props.chrome?.helpUrl : undefined);
</script>

<template>
  <div ref="barEl" class="menu-bar" role="group" aria-label="Menu">
    <div ref="probeEl" class="menu-bar__probe" aria-hidden="true" inert>
      <span v-for="item in byPriority" :key="item" class="menu-bar__probe-item" :data-bar-item="item">
        <ShellButton v-if="item === 'actions'" icon="actions" label="Actions" show-label />
        <ShellButton v-else-if="item === 'controls'" icon="controls" label="Game controls" />
        <ShellButton v-else :icon="item" :label="HOST_ITEM_LABELS[hostItem(item)]" />
      </span>
      <span class="menu-bar__probe-item" data-bar-item="menu"><ShellButton icon="menu" label="More" /></span>
    </div>

    <template v-for="item in leading" :key="item">
      <ShellButton :icon="item" :label="HOST_ITEM_LABELS[hostItem(item)]" @click="choose(hostItem(item))" />
    </template>
    <span class="menu-bar__spacer"></span>
    <template v-for="item in trailing" :key="item">
      <ShellButton
        v-if="item === 'actions'"
        icon="actions"
        label="Actions"
        show-label
        :attention="actionsAttention"
        :name="actionsName"
        :expanded="actionsExpanded"
        controls="bs-actionbar"
        @click="toggleActions"
      />
      <slot v-else-if="item === 'controls'" name="controls"></slot>
      <ShellButton
        v-else
        :icon="item"
        :label="HOST_ITEM_LABELS[hostItem(item)]"
        :unread="unreadFor(item, chrome)"
        :href="helpHref(item)"
        @click="choose(hostItem(item))"
      />
    </template>
    <ShellButton
      v-if="overflow.length > 0"
      ref="moreButton"
      icon="menu"
      label="More"
      :unread="overflowUnread"
      :expanded="overflowOpen"
      @click="overflowOpen = !overflowOpen"
    />
    <ShellPopover :open="overflowOpen" label="More" placement="below" :opener="moreButton?.$el ?? null" :style="chrome?.theme" @close="overflowOpen = false">
      <template v-for="item in overflow" :key="item">
        <ShellButton
          v-if="item === 'actions'"
          row
          icon="actions"
          label="Actions"
          :attention="actionsAttention"
          :name="actionsName"
          :expanded="actionsExpanded"
          controls="bs-actionbar"
          @click="toggleActions"
        />
        <div v-else-if="item === 'controls'" class="menu-bar__controls-row"><slot name="controls"></slot></div>
        <ShellButton
          v-else
          row
          :icon="item"
          :label="HOST_ITEM_LABELS[hostItem(item)]"
          :unread="unreadFor(item, chrome)"
          :href="helpHref(item)"
          @click="choose(hostItem(item))"
        />
      </template>
    </ShellPopover>
  </div>
</template>

<style scoped>
.menu-bar {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 2px;
}
.menu-bar__spacer {
  flex: 1;
  min-width: 0;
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
