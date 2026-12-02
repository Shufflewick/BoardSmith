<script setup lang="ts">
import type { DevOptionDef } from './config-types.js';

defineProps<{ opt: DevOptionDef; testid: string }>();
const value = defineModel<unknown>();
</script>

<template>
  <select v-if="opt.choices" v-model="value" class="dev-chrome__select" :data-testid="testid">
    <option v-for="c in opt.choices" :key="c.value" :value="c.value" :data-value="c.value">
      {{ c.label }}
    </option>
  </select>
  <input v-else-if="opt.type === 'boolean'" v-model="value" type="checkbox" :data-testid="testid" />
  <!-- With no declared step the host takes any number, so the field must not refuse a fraction. -->
  <input
    v-else-if="opt.type === 'number'"
    v-model.number="value"
    type="number"
    :min="opt.min"
    :max="opt.max"
    :step="opt.step ?? 'any'"
    :data-testid="testid"
  />
  <input v-else v-model="value" type="text" :data-testid="testid" />
</template>
