<script setup lang="ts">
import type { Json } from '../state.js';
import { useSeat } from './seat.js';

// `reason` is why the rules say the option may not be picked now, with the id its button points at.
defineProps<{
  option: Json;
  label: string;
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
