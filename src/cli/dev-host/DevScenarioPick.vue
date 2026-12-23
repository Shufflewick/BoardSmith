<script setup lang="ts">
// The Table setup form's pick of the scenario to deal from, shown only for a game that declares one; empty picks the game's own setup.
defineProps<{ scenarios: readonly string[] }>();
const picked = defineModel<string>({ required: true });
</script>

<template>
  <label v-if="scenarios.length > 0">
    Scenario
    <select v-model="picked">
      <option value="">None: the game's own setup</option>
      <option v-for="scenario in scenarios" :key="scenario" :value="scenario">{{ scenario }}</option>
    </select>
  </label>
</template>
