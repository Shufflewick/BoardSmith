<script setup lang="ts">
// The Debug panel's State: the whole data, each field some seat is not shown marked with who sees it, and, at a table game, an edit the table starts again from.
import { computed, ref } from 'vue';
import type { Json } from '../../stepped/index.js';
import type { DevTableShown, HiddenField } from './stepped-dev-table.js';

const props = defineProps<{ table: DevTableShown }>();
const emit = defineEmits<{ edit: [data: Json] }>();

const SEEN_BY: Record<HiddenField['see'], string> = {
  nobody: 'nobody sees it',
  secret: 'nobody sees it, nor how many',
  each: "only each piece's seenBy seats see it",
  owner: 'each seat sees only its own',
};
const fields = computed(() =>
  Object.entries(props.table.data as Record<string, Json>).map(([name, value]) => ({
    name,
    json: JSON.stringify(value, null, 2),
    hidden: props.table.hidden.filter(({ path }) => path === name || path.startsWith(`${name}.`)),
  })),
);

const draft = ref<string | null>(null);
const draftProblem = ref('');
function startEdit(): void {
  draft.value = JSON.stringify(props.table.data, null, 2);
  draftProblem.value = '';
}
function sendEdit(): void {
  try {
    emit('edit', JSON.parse(draft.value!) as Json);
    draftProblem.value = '';
  } catch (error) {
    draftProblem.value = `This is not JSON, so nothing was sent: ${(error as Error).message}`;
  }
}
</script>

<template>
  <div role="tabpanel" aria-label="State">
    <form v-if="draft !== null" class="dev-bar__edit" @submit.prevent="sendEdit">
      <label>The data the table starts again from, at the position it stands at <textarea v-model="draft" rows="16" spellcheck="false" /></label>
      <p v-if="draftProblem" role="alert">{{ draftProblem }}</p>
      <div class="dev-bar__deal">
        <button type="submit" class="dev-bar__button dev-bar__button--primary">Start from this</button>
        <button type="button" class="dev-bar__button" @click="draft = null">Close</button>
      </div>
    </form>
    <template v-else>
      <button v-if="!table.isWorld" type="button" class="dev-bar__button" @click="startEdit">Edit the state</button>
      <section v-for="field in fields" :key="field.name">
        <h3>
          {{ field.name }}
          <span v-for="mark in field.hidden" :key="mark.path" class="dev-bar__hidden">hidden: {{ mark.path }}, {{ SEEN_BY[mark.see] }}</span>
        </h3>
        <pre>{{ field.json }}</pre>
      </section>
    </template>
  </div>
</template>
