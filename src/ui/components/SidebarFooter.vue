<script setup lang="ts">
// The sidebar's footer from 640px up: Actions, Game controls and the host's items, stacked on the rail with the host's behind one button (#2084).
import { computed, ref } from 'vue';
import ShellButton from './ShellButton.vue';
import ShellPopover from './ShellPopover.vue';
import type { HostChrome } from '../hostChrome.js';
import { HOST_ITEM_LABELS, hostBarItems, unreadFor, type HostBarItem } from './shellBar.js';

const props = defineProps<{
  chrome: HostChrome | null;
  rail: boolean;
  actionsName: string;
  actionsAttention: boolean;
  actionsExpanded: boolean;
}>();

const emit = defineEmits<{
  choose: [item: HostBarItem];
  'toggle-actions': [];
}>();

const hostItems = computed(() => hostBarItems(props.chrome));
const hostUnread = computed(() => hostItems.value.reduce((sum, item) => sum + unreadFor(item, props.chrome), 0));
const helpHref = (item: HostBarItem) => (item === 'help' ? props.chrome?.helpUrl : undefined);

const popoverOpen = ref(false);
const menuButton = ref<InstanceType<typeof ShellButton> | null>(null);
function choose(item: HostBarItem): void {
  popoverOpen.value = false;
  emit('choose', item);
}
</script>

<template>
  <div class="side-footer" :class="{ 'side-footer--rail': rail }">
    <div class="side-footer__own">
      <ShellButton
        icon="actions"
        label="Actions"
        :show-label="!rail"
        :attention="actionsAttention"
        :name="actionsName"
        :expanded="actionsExpanded"
        controls="bs-actionbar"
        @click="emit('toggle-actions')"
      />
      <slot name="controls"></slot>
    </div>
    <template v-if="hostItems.length > 0">
      <template v-if="rail">
        <ShellButton
          ref="menuButton"
          icon="home"
          label="Shufflewick menu"
          :unread="hostUnread"
          :expanded="popoverOpen"
          @click="popoverOpen = !popoverOpen"
        />
        <ShellPopover :open="popoverOpen" label="Shufflewick menu" placement="beside" :opener="menuButton?.$el ?? null" :style="chrome?.theme" @close="popoverOpen = false">
          <ShellButton
            v-for="item in hostItems"
            :key="item"
            row
            :icon="item"
            :label="HOST_ITEM_LABELS[item]"
            :unread="unreadFor(item, chrome)"
            :href="helpHref(item)"
            @click="choose(item)"
          />
        </ShellPopover>
      </template>
      <div v-else class="side-footer__host" role="group" aria-label="Shufflewick" :style="chrome?.theme">
        <ShellButton
          v-for="item in hostItems"
          :key="item"
          :icon="item"
          :label="HOST_ITEM_LABELS[item]"
          :unread="unreadFor(item, chrome)"
          :href="helpHref(item)"
          @click="choose(item)"
        />
      </div>
    </template>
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
