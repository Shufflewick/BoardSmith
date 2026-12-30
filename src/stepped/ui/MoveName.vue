<script setup lang="ts">
// A move's name on its button, warned of in more than colour when the game calls the move destructive.
import '../../ui/components/sr-only.css';

defineProps<{ name: string; destructive: boolean }>();
</script>

<template>
  <template v-if="destructive"><span class="bs-stepped-panel__mark" aria-hidden="true">&#9888;</span><span class="bs-sr-only">Destructive: </span></template>{{ name }}
</template>
