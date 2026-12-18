<script setup lang="ts">
import { ref } from 'vue';
import type { Json } from '../state.js';
import { useSeat } from './seat.js';

const props = defineProps<{
  /** How an option of a pick reads to a player, when its value alone does not say: a piece's id, say. */
  describe?: (pick: string, value: Json) => string;
}>();

const seat = useSeat();
const entered = ref<string | number>('');

const plainly = (value: Json): string =>
  Array.isArray(value) ? value.map(plainly).join(' → ') : typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value);

function described(pick: string, value: Json): string {
  if (props.describe) return props.describe(pick, value);
  return plainly(value);
}

async function enter(kind: 'number' | 'text'): Promise<void> {
  if (kind === 'number' && String(entered.value).trim() === '') return;
  const value = kind === 'number' ? Number(entered.value) : entered.value;
  entered.value = '';
  await seat.pick(value);
}
</script>

<template>
  <section class="bs-next-panel" aria-label="Actions">
    <p v-if="seat.error" class="bs-next-panel__error" role="alert">{{ seat.error }}</p>
    <template v-if="seat.making">
      <p class="bs-next-panel__prompt">
        <strong>{{ seat.making.label }}</strong>: {{ seat.making.next.prompt ?? seat.making.next.name }}
      </p>
      <p v-if="seat.making.path.length > 0" class="bs-next-panel__path">
        So far: {{ described(seat.making.next.name, seat.making.path) }}
      </p>
      <div v-if="seat.making.next.kind === 'choose'" class="bs-next-panel__options">
        <button v-for="option in seat.choices" :key="plainly(option)" type="button" @click="seat.pick(option)">
          {{ described(seat.making.next.name, option) }}
        </button>
      </div>
      <fieldset v-else-if="seat.making.next.kind === 'chooseMany'" class="bs-next-panel__options">
        <legend>Choose {{ seat.making.next.min }} to {{ seat.making.next.max }}</legend>
        <label v-for="option in seat.choices" :key="plainly(option)">
          <input type="checkbox" :checked="seat.isMarked(option)" @change="seat.pick(option)" />
          {{ described(seat.making.next.name, option) }}
        </label>
        <button
          type="button"
          :disabled="seat.making.marked.length < seat.making.next.min || seat.making.marked.length > seat.making.next.max"
          @click="seat.confirm()"
        >
          Done
        </button>
      </fieldset>
      <form v-else class="bs-next-panel__options" @submit.prevent="enter(seat.making.next.kind)">
        <input
          v-if="seat.making.next.kind === 'number'"
          v-model="entered"
          type="number"
          required
          :min="seat.making.next.min"
          :max="seat.making.next.max"
          :aria-label="seat.making.next.name"
        />
        <input
          v-else
          v-model="entered"
          type="text"
          :minlength="seat.making.next.minLength"
          :maxlength="seat.making.next.maxLength"
          :aria-label="seat.making.next.name"
        />
        <button type="submit">OK</button>
      </form>
      <div class="bs-next-panel__steps">
        <button type="button" @click="seat.back()">Back</button>
        <button type="button" @click="seat.cancel()">Cancel</button>
      </div>
    </template>
    <ul v-else class="bs-next-panel__moves">
      <li v-for="offer in seat.moves" :key="offer.move">
        <button type="button" :aria-disabled="!offer.available" @click="seat.start(offer.move)">{{ offer.label }}</button>
        <span v-if="!offer.available" class="bs-next-panel__reason">{{ offer.reason }}</span>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.bs-next-panel {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.bs-next-panel__moves {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.bs-next-panel__options,
.bs-next-panel__steps {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem;
}

.bs-next-panel__error {
  color: var(--bsg-danger);
}

.bs-next-panel__reason {
  margin-left: 0.5rem;
}

button[aria-disabled='true'] {
  color: var(--bsg-disabled-ink);
  background: var(--bsg-disabled-surface);
}
</style>
