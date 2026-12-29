<script setup lang="ts">
// The host's own news over the board, such as bots at work or an update waiting (#2084), in its own row so it never covers the phone strip.
import { computed } from 'vue';
import type { HostChrome } from '../host/format.js';
import { UPDATE_WAITING } from './shellBar.js';

const props = defineProps<{ chrome: HostChrome }>();
const emit = defineEmits<{ reload: [] }>();

const updateWaiting = computed(() => props.chrome.items.includes('reload_update'));
</script>

<template>
  <div class="host-notice" role="status" :style="chrome.theme" data-testid="bs-host-notice">
    <span v-if="chrome.notice">{{ chrome.notice }}</span>
    <template v-if="updateWaiting">
      <span>{{ UPDATE_WAITING }}</span>
      <button type="button" class="host-notice__reload" @click="emit('reload')">Reload</button>
    </template>
  </div>
</template>

<style scoped>
.host-notice {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bsg-s1) var(--bsg-s3);
  padding: var(--bsg-s1) var(--bsg-s3);
  background: var(--bsg-surface);
  color: var(--bsg-ink);
  border-bottom: 1px solid var(--bsg-line);
  font-family: var(--bsg-font);
  font-size: var(--bsg-text-sm);
}
.host-notice__reload {
  min-height: 44px;
  padding: 0 var(--bsg-s3);
  border-radius: var(--bsg-r-sm);
  border: 1px solid var(--bsg-line-2);
  background: var(--bsg-surface-2);
  color: var(--bsg-ink);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
</style>
