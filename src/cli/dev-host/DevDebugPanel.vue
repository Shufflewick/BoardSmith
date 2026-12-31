<script setup lang="ts">
// The dev bar's Debug panel: a tab for the whole state, and tabs for the chosen seats' views, logs and moves side by side.
import { ref } from 'vue';
import type { Json } from '../../stepped/index.js';
import type { DevTableShown } from './stepped-dev-table.js';
import DevDebugSeats from './DevDebugSeats.vue';
import DevDebugState from './DevDebugState.vue';

defineProps<{ table: DevTableShown; failed: boolean }>();
const emit = defineEmits<{ edit: [data: Json]; inspect: [seats: readonly number[]] }>();

const TABS = ['State', 'Views', 'Log', 'Moves'] as const;
const tab = ref<(typeof TABS)[number]>('State');
</script>

<template>
  <section id="dev-debug" class="dev-bar__panel dev-bar__debug" aria-label="Debug">
    <div class="dev-bar__tabs" role="tablist" aria-label="Debug views">
      <button v-for="name in TABS" :key="name" type="button" role="tab" class="dev-bar__button" :aria-selected="tab === name" :class="{ 'is-on': tab === name }" @click="tab = name">{{ name }}</button>
    </div>
    <!-- Kept alive, so an edit half written and the seats ticked outlast a visit to another tab. -->
    <KeepAlive>
      <DevDebugState v-if="tab === 'State'" :table="table" @edit="(data) => emit('edit', data)" />
      <DevDebugSeats v-else :table="table" :failed="failed" :tab="tab" @inspect="(seats) => emit('inspect', seats)" />
    </KeepAlive>
  </section>
</template>
