<script setup lang="ts">
// The sidebar's footer from 640px up: Actions, Game controls and the host's items, stacked on the rail with the host's behind one button (#2084).
import { computed, ref } from 'vue';
import ShellButton from './ShellButton.vue';
import ShellPopover from './ShellPopover.vue';
import type { HostChrome } from '../host/format.js';
import { barButton, hostBarItems, unreadFor, type ActionsState, type HostBarItem } from './shellBar.js';

const props = defineProps<{
  chrome: HostChrome | null;
  rail: boolean;
  actions: ActionsState;
}>();

const emit = defineEmits<{
  choose: [item: HostBarItem];
  'toggle-actions': [];
}>();

const hostItems = computed(() => hostBarItems(props.chrome));
const hostUnread = computed(() => hostItems.value.reduce((sum, item) => sum + unreadFor(item, props.chrome), 0));
const describe = (item: HostBarItem | 'actions') => barButton(item, props.chrome, props.actions);

const popoverOpen = ref(false);
const menuButton = ref<InstanceType<typeof ShellButton> | null>(null);
const openerEl = computed(() => (menuButton.value?.$el as HTMLElement | undefined) ?? null);
const theme = computed(() => props.chrome?.theme);
function choose(item: HostBarItem): void {
  popoverOpen.value = false;
  emit('choose', item);
}
</script>

<template>
  <div class="side-footer" :class="{ 'side-footer--rail': rail }">
    <div class="side-footer__own">
      <ShellButton v-bind="describe('actions')" :show-label="!rail" @click="emit('toggle-actions')" />
      <slot name="controls"></slot>
    </div>
    <template v-if="hostItems.length > 0 && rail">
      <ShellButton ref="menuButton" icon="home" label="Shufflewick menu" :unread="hostUnread" :expanded="popoverOpen" @click="popoverOpen = !popoverOpen" />
      <ShellPopover :open="popoverOpen" label="Shufflewick menu" placement="beside" :opener="openerEl" :style="theme" @close="popoverOpen = false">
        <ShellButton v-for="item in hostItems" :key="item" v-bind="describe(item)" row @click="choose(item)" />
      </ShellPopover>
    </template>
    <div v-else-if="hostItems.length > 0" class="side-footer__host" role="group" aria-label="Shufflewick" :style="theme">
      <ShellButton v-for="item in hostItems" :key="item" v-bind="describe(item)" @click="choose(item)" />
    </div>
  </div>
</template>

<style scoped>
.side-footer {
  flex: none;
  position: relative;
  display: flex;
  flex-direction: column;
  gap: var(--bsg-s2);
  padding: var(--bsg-s2) var(--bsg-s2) calc(var(--bsg-s2) + var(--bsg-safe-bottom));
  border-top: 1px solid var(--bsg-line);
}
.side-footer__own {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--bsg-s1);
}
.side-footer__own > :first-child {
  flex: 1;
  border-color: var(--bsg-line);
}
.side-footer__host {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: var(--bsg-r-sm);
  background: var(--bsg-surface);
  border: 1px solid var(--bsg-line);
}
.side-footer--rail {
  align-items: center;
  padding-inline: 0;
}
.side-footer--rail .side-footer__own {
  flex-direction: column;
}
.side-footer--rail .side-footer__own > :first-child {
  flex: none;
}
</style>
