<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import { useDebugBridge, type DebugEditOptions } from '../../composables/useDebugBridge.js';
import type { DebugAttributeValue } from '../../../engine/action/types.js';
import type { DebugEditable, DebugEditableKind } from '../../../engine/element/game-element.js';
import type { GroupedElement } from './debug-view-tree.js';
import DebugButton from './DebugButton.vue';

const props = defineProps<{
  element: GroupedElement;
  editable: DebugEditable;
  seats: DebugEditOptions['seats'];
  moveTargets: ReadonlyArray<{ id: number; label: string }>;
}>();

const emit = defineEmits<{ edited: [] }>();

const bridge = useDebugBridge();

const drafts = ref<Record<string, DebugAttributeValue>>({});
const moveTargetId = ref<number | null>(null);
const editError = ref<string | null>(null);
const busy = ref(false);

const current = computed(() => Object.fromEntries(Object.keys(props.editable).map((name) => [name, props.element.attributes[name]])));

function draftOf(kind: DebugEditableKind, value: unknown): DebugAttributeValue {
  switch (kind) {
    case 'number': return typeof value === 'number' ? value : null;
    case 'text': return typeof value === 'string' ? value : '';
    case 'boolean': return value === true;
    case 'seat': {
      const seat = (value as { seat?: unknown } | undefined)?.seat;
      return typeof seat === 'number' ? seat : null;
    }
  }
}

// Reset only when the element or a value the host holds changes, so a state push for anything else keeps what is being typed.
watch(() => [props.element.id, JSON.stringify(current.value)], () => {
  drafts.value = Object.fromEntries(Object.entries(props.editable).map(([name, kind]) => [name, draftOf(kind, current.value[name])]));
  editError.value = null;
}, { immediate: true });

watch(() => props.element.id, () => { moveTargetId.value = null; });

async function edit(run: () => Promise<void>): Promise<void> {
  busy.value = true;
  editError.value = null;
  try {
    await run();
    emit('edited');
  } catch (err) {
    editError.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

function setAttribute(name: string): Promise<void> {
  return edit(() => bridge.setAttribute(props.element.id, name, drafts.value[name] ?? null));
}

function moveElement(): Promise<void> {
  const target = moveTargetId.value;
  if (target === null) return Promise.resolve();
  return edit(() => bridge.transferCard(props.element.id, target, 'last'));
}
</script>

<template>
  <div class="element-edit" data-testid="element-edit">
    <h5 class="edit-title">Change the live game</h5>

    <div v-for="(kind, name) in editable" :key="name" class="edit-row">
      <label :for="`element-attribute-${name}`">{{ name }}</label>
      <input
        v-if="kind === 'number'"
        :id="`element-attribute-${name}`"
        v-model.number="drafts[name]"
        type="number"
        :data-testid="`element-attribute-${name}`"
      />
      <input
        v-else-if="kind === 'boolean'"
        :id="`element-attribute-${name}`"
        v-model="drafts[name]"
        type="checkbox"
        :data-testid="`element-attribute-${name}`"
      />
      <select
        v-else-if="kind === 'seat'"
        :id="`element-attribute-${name}`"
        v-model="drafts[name]"
        :data-testid="`element-attribute-${name}`"
      >
        <option :value="null">None</option>
        <option v-for="seat in seats" :key="seat.seat" :value="seat.seat">{{ seat.name }} (seat {{ seat.seat }})</option>
      </select>
      <input
        v-else
        :id="`element-attribute-${name}`"
        v-model="drafts[name]"
        type="text"
        :data-testid="`element-attribute-${name}`"
      />
      <DebugButton size="small" :disabled="busy" :label="`Set ${name}`" @click="setAttribute(name)">Set</DebugButton>
    </div>
    <p v-if="Object.keys(editable).length === 0" class="edit-hint">
      {{ element.className }} lists no attributes to edit. Name them in <code>static debugEditable</code> on the class.
    </p>

    <div class="edit-row">
      <label for="element-move-target">Move into</label>
      <select id="element-move-target" v-model="moveTargetId" data-testid="element-move-target">
        <option v-for="target in moveTargets" :key="target.id" :value="target.id">{{ target.label }}</option>
      </select>
      <DebugButton size="small" :disabled="busy || moveTargetId === null" label="Move into the element picked" @click="moveElement">Move</DebugButton>
    </div>

    <div v-if="editError" class="edit-error" role="alert" data-testid="element-edit-error">{{ editError }}</div>
  </div>
</template>

<style scoped>
.element-edit {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--bsg-line);
}
.edit-title {
  margin: 0 0 4px;
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  color: var(--bsg-ink);
}
.edit-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  color: var(--bsg-ink-2);
}
.edit-row label {
  flex: 0 0 72px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.edit-row input[type='number'],
.edit-row input[type='text'],
.edit-row select {
  flex: 1;
  min-width: 0;
  padding: 3px 6px;
  background: var(--bsg-surface-2);
  color: var(--bsg-ink);
  border: 1px solid var(--bsg-line-2);
  border-radius: 4px;
  font-size: 11px;
}
.edit-hint {
  margin: 0;
  font-size: 11px;
  color: var(--bsg-ink-3);
}
.edit-error {
  font-size: 11px;
  color: var(--bsg-danger);
}
</style>
