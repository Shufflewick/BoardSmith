<script setup lang="ts">
// A value of the seat's view in words, for a field the rules give no kind: one line where it fits, a list where it does not.
import { computed } from 'vue';
import { labelOf, plainly } from '../words.js';
import { useSeat } from './seat.js';

const props = defineProps<{ value: unknown }>();
const seat = useSeat();

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isFaceDown = (value: unknown): boolean => isRecord(value) && value['faceDown'] === true;
const isHidden = (value: unknown): boolean => isRecord(value) && value['hidden'] === true && typeof value['count'] === 'number';
// Fits one line: nothing in it holds a record.
const isFlat = (value: unknown): boolean => (Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : []).every((inner) => (Array.isArray(inner) ? inner.every((one) => typeof one !== 'object') : !isRecord(inner)));

const labelled = (name: string): string => (name === 'mine' ? 'Yours' : labelOf(name));

interface Row {
  readonly label: string;
  readonly value: unknown;
}
// A copy of another seat's field sits under `others` by seat number.
function rowsOf(value: Readonly<Record<string, unknown>>): Row[] {
  return Object.entries(value).flatMap(([name, inner]) => (name === 'others' && isRecord(inner) ? Object.entries(inner).map(([number, copy]) => ({ label: seat.nameOf(Number(number)), value: copy })) : [{ label: labelled(name), value: inner }]));
}

const shown = computed((): { readonly line: string } | { readonly items: readonly unknown[]; readonly down: number } | { readonly rows: readonly Row[] } => {
  const { value } = props;
  if (isHidden(value)) return { line: `${(value as { count: number }).count} face down` };
  if (Array.isArray(value) && value.some((one) => isRecord(one))) {
    const up = value.filter((one) => !isFaceDown(one)).map((one) => (isRecord(one) && one['faceDown'] === false ? { [String(one['id'])]: one['piece'] } : one));
    return { items: up, down: value.length - up.length };
  }
  if (!isRecord(value) || (isFlat(value) && !Object.hasOwn(value, 'mine') && !Object.hasOwn(value, 'others'))) return { line: plainly(value) };
  return { rows: rowsOf(value) };
});
</script>

<template>
  <template v-if="'line' in shown">{{ shown.line }}</template>
  <ul v-else-if="'items' in shown" class="bs-plain" role="list">
    <li v-for="(item, index) in shown.items" :key="index"><PlainValue :value="item" /></li>
    <li v-if="shown.down > 0">{{ shown.down }} face down</li>
  </ul>
  <dl v-else class="bs-plain bs-plain--rows">
    <div v-for="row in shown.rows" :key="row.label">
      <dt>{{ row.label }}</dt>
      <dd><PlainValue :value="row.value" /></dd>
    </div>
  </dl>
</template>

<style scoped>
.bs-plain {
  margin: 0;
  padding: 0;
  list-style: none;
}

.bs-plain > * + * {
  margin-top: var(--bsg-s1);
}

.bs-plain--rows > div {
  display: flex;
  flex-wrap: wrap;
  column-gap: var(--bsg-s2);
}

.bs-plain dt {
  color: var(--bsg-ink-2);
}

.bs-plain dd {
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
}
</style>
