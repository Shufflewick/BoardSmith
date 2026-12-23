<script setup lang="ts">
// The dev bar's Table setup: what the game was dealt, a form that deals it again from a chosen seed, seat count and options, and each seat's colour from the game's palette.
import { ref, watch } from 'vue';
import type { Json } from '../../stepped/index.js';
import type { ToPage } from '../commands/stepped-dev-host.js';
import type { Deal, DevTableShown } from './stepped-dev-table.js';

const props = defineProps<{ table: Extract<ToPage, { type: 'table' }> }>();
const emit = defineEmits<{ deal: [deal: Deal]; colour: [seat: number, colour: string] }>();

type Option = DevTableShown['options'][number];
const optionLabel = (option: Option): string => (option.type === 'select' ? (option.choices.find(({ value }) => value === option.value)?.label ?? String(option.value)) : String(option.value));

// The form starts from the deal the table has, and again whenever the table is dealt again.
const dealSeed = ref('');
const dealSeats = ref(0);
const dealOptions = ref<Record<string, Json>>({});
function fillDeal(): void {
  dealSeed.value = props.table.seed;
  dealSeats.value = props.table.seats;
  dealOptions.value = Object.fromEntries(props.table.options.map(({ id, value }) => [id, value]));
}
watch(() => JSON.stringify([props.table.seed, props.table.seats, props.table.options]), fillDeal, { immediate: true });
// A colour another seat has is offered but disabled, as in the lobby.
const seatName = (seat: number): string => props.table.players.find((player) => player.seat === seat)?.name ?? `Seat ${seat}`;
const takenByOthers = (seat: number, id: string): boolean => props.table.seatColours.some((colour, index) => colour.id === id && index + 1 !== seat);
const deal = () => emit('deal', { seed: dealSeed.value, seats: dealSeats.value, options: { ...dealOptions.value } });
</script>

<template>
  <section id="dev-setup" class="dev-bar__panel" aria-label="Table setup">
    <dl class="dev-bar__facts">
      <div><dt>Players</dt><dd>{{ table.seats }}</dd></div>
      <div><dt>Bot seats</dt><dd>{{ table.bots.length === 0 ? 'none' : `${table.bots.join(', ')} (${table.botLevel})` }}</dd></div>
      <div><dt>Seed</dt><dd data-testid="game-seed">{{ table.seed }}</dd></div>
      <div v-for="option in table.options" :key="option.id"><dt>{{ option.label }}</dt><dd>{{ optionLabel(option) }}</dd></div>
    </dl>
    <div v-if="table.palette.length > 0" class="dev-bar__deal" role="group" aria-label="Seat colours">
      <label v-for="(colour, index) in table.seatColours" :key="index">
        <span class="dev-bar__swatch" :style="{ background: colour.hex }" aria-hidden="true"></span>
        {{ seatName(index + 1) }}
        <select :value="colour.id" @change="emit('colour', index + 1, ($event.target as HTMLSelectElement).value)">
          <option v-for="choice in table.palette" :key="choice.id" :value="choice.id" :disabled="takenByOthers(index + 1, choice.id)">{{ choice.label }}</option>
        </select>
      </label>
    </div>
    <form class="dev-bar__deal" @submit.prevent="deal">
      <label>Seed <input v-model="dealSeed" type="text" required /></label>
      <label v-if="table.playerRange.min < table.playerRange.max">Players <input v-model.number="dealSeats" type="number" :min="table.playerRange.min" :max="table.playerRange.max" step="1" required /></label>
      <label v-for="option in table.options" :key="option.id">
        {{ option.label }}
        <select v-if="option.type === 'select'" v-model="dealOptions[option.id]">
          <option v-for="choice in option.choices" :key="choice.value" :value="choice.value">{{ choice.label }}</option>
        </select>
        <input v-else-if="option.type === 'boolean'" v-model="dealOptions[option.id]" type="checkbox" />
        <input v-else v-model.number="dealOptions[option.id]" type="number" :min="option.min" :max="option.max" :step="option.step ?? 'any'" required />
      </label>
      <button type="submit" class="dev-bar__button dev-bar__button--primary">Deal</button>
    </form>
  </section>
</template>
