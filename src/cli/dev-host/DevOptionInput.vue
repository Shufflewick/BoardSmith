<script setup lang="ts">
// The control Table setup's deal form gives one option or seat option: a list of its choices or of the seats, a checkbox or a number.
import type { GameOption, Json, SeatOption } from '../../stepped/index.js';

defineProps<{ option: GameOption | SeatOption; seats: number }>();
const value = defineModel<Json>();
</script>

<template>
  <select v-if="option.type === 'select'" v-model="value">
    <option v-for="choice in option.choices" :key="choice.value" :value="choice.value">{{ choice.label }}</option>
  </select>
  <select v-else-if="option.type === 'seat'" v-model="value">
    <option v-for="seat in seats" :key="seat" :value="seat">Seat {{ seat }}</option>
  </select>
  <input v-else-if="option.type === 'boolean'" v-model="value" type="checkbox" />
  <input v-else v-model.number="value" type="number" :min="option.min" :max="option.max" :step="option.step ?? 'any'" required />
</template>
