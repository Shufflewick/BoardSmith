<script setup lang="ts">
// The dev bar's Moves: every move made, each one a button that takes the table back to it.
import type { DevTableShown } from './stepped-dev-table.js';

defineProps<{ moves: DevTableShown['moves']; at: number }>();
const emit = defineEmits<{ travel: [to: number] }>();

function stepLabel(step: DevTableShown['moves'][number]): string {
  if ('wake' in step) return `The clock: ${step.move} ${JSON.stringify(step.args)}`;
  if ('work' in step) return `The platform: ${step.work}`;
  if ('expire' in step) return `Seat ${step.expire}'s time ran out`;
  if ('presence' in step) return `Seat ${step.seat} ${step.presence === 'arrive' ? 'arrives' : step.presence === 'depart' ? 'departs' : 'leaves'}`;
  return `Seat ${step.seat}: ${step.move} ${JSON.stringify(step.picks)}`;
}
</script>

<template>
  <ol id="dev-moves" class="dev-bar__panel dev-bar__moves" aria-label="Moves">
    <li v-for="(label, to) in ['Before the first move', ...moves.map((step, i) => `${i + 1}. ${stepLabel(step)}`)]" :key="to">
      <button type="button" class="dev-bar__button" :aria-current="at === to ? 'step' : undefined" @click="emit('travel', to)">{{ label }}</button>
    </li>
  </ol>
</template>
