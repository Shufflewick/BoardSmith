<script setup lang="ts">
import type { Json } from '../state.js';
import { useSeat } from './seat.js';

defineProps<{
  option: Json;
  label: string;
  /** Why the rules say it may not be picked now, and the id its button points at; none when it may be picked. */
  reason?: { readonly id: string; readonly text: string };
}>();

const seat = useSeat();
</script>

<template>
  <button type="button" :aria-disabled="reason !== undefined" :aria-describedby="reason?.id" @click="seat.pick(option)">
    {{ label }}
  </button>
  <!-- Hidden, yet read out with the greyed option it describes. -->
  <span v-if="reason" :id="reason.id" hidden>{{ reason.text }}</span>
</template>
