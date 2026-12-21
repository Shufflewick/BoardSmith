<script setup lang="ts">
// The host's bar a framed page draws for it once the host offers one (#2082): its items, its notice or waiting update, and a poor connection.
import { computed } from 'vue';
import HostNotice from '../../ui/components/HostNotice.vue';
import ShellButton from '../../ui/components/ShellButton.vue';
import { hostBarItems, hostButton, hostConnectionNote, type HostBarItem } from '../../ui/components/shellBar.js';
import type { HostAction, HostChrome } from '../../ui/hostChrome.js';

const props = defineProps<{ chrome: HostChrome | null }>();
const emit = defineEmits<{ choose: [action: HostAction] }>();

const items = computed(() => hostBarItems(props.chrome));
const connection = computed(() => hostConnectionNote(props.chrome));
const noticed = computed(() => props.chrome !== null && (props.chrome.notice !== undefined || props.chrome.items.includes('reload_update')));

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
  padding: 2px var(--bsg-s2);
  background: var(--bsg-surface);
  border-bottom: 1px solid var(--bsg-line);
}
.bs-host-bar__connection {
  margin: 0;
  padding: var(--bsg-s1) var(--bsg-s3);
  background: var(--bsg-surface);
  color: var(--bsg-ink);
  border-bottom: 1px solid var(--bsg-line);
  font-family: var(--bsg-font);
  font-size: var(--bsg-text-sm);
}
</style>
