<script setup lang="ts">
// The host's bar the tutorial page draws over its steps once the host offers one (#2116), since its learner frame draws none: its items, its notice or waiting update, and a poor connection. The page it sits in gives it its surface.
import { computed } from 'vue';
import HostNotice from '../../ui/components/HostNotice.vue';
import ShellButton from '../../ui/components/ShellButton.vue';
import { hostBarItems, hostButton, hostConnectionNote, noticeWaiting, type HostBarItem } from '../../ui/components/shellBar.js';
import type { HostAction, HostChrome } from '../../ui/host/format.js';

const props = defineProps<{ chrome: HostChrome | null }>();
const emit = defineEmits<{ choose: [action: HostAction] }>();

const items = computed(() => hostBarItems(props.chrome));
const connection = computed(() => hostConnectionNote(props.chrome));
const noticed = computed(() => noticeWaiting(props.chrome));

// Help with a helpUrl is a link that opens it, so the host is not asked as well.
function choose(item: HostBarItem): void {
  if (!(item === 'help' && props.chrome?.helpUrl)) emit('choose', item);
}
</script>

<template>
  <div v-if="chrome" class="bs-host-bar" data-bs-host-bar>
    <nav v-if="items.length > 0" class="bs-host-bar__items" aria-label="Shufflewick" :style="chrome.theme">
      <ShellButton v-for="item in items" :key="item" v-bind="hostButton(item, chrome)" @click="choose(item)" />
    </nav>
    <p v-if="connection" class="bs-host-bar__connection" role="status" :style="chrome.theme">{{ connection.title }}</p>
    <HostNotice v-if="noticed" :chrome="chrome" @reload="emit('choose', 'reload_update')" />
  </div>
</template>

<style scoped>
.bs-host-bar {
  display: flex;
  flex-direction: column;
}
.bs-host-bar__items {
  display: flex;
  flex-wrap: wrap;
  gap: 2px;
  padding: 0 var(--bsg-s2);
}
.bs-host-bar__connection {
  margin: 0;
  padding: var(--bsg-s1) var(--bsg-s3);
  color: var(--bsg-ink);
  font-family: var(--bsg-font);
  font-size: var(--bsg-text-sm);
}
</style>
