<script setup lang="ts">
defineProps<{
  modelValue: string;
  placeholder?: string;
  label?: string;
}>();

defineEmits<{ 'update:modelValue': [value: string] }>();
</script>

<template>
  <input
    type="text"
    class="search-input"
    :value="modelValue"
    :placeholder="placeholder"
    :aria-label="label"
    @input="$emit('update:modelValue', ($event.target as HTMLInputElement).value)"
  />
</template>

<style scoped>
.search-input {
  width: 100%;
  padding: 8px 12px;
  background: var(--bsg-surface-3);
  border: 1px solid var(--bsg-line);
  border-radius: 6px;
  color: var(--bsg-ink);
  font-size: 12px;
}

.search-input:focus {
  outline: none;
  border-color: var(--bsg-accent-2);
}

.search-input::placeholder {
  color: var(--bsg-ink-3);
}
</style>
