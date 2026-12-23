<script setup lang="ts">
// The dev bar's Table setup: what the game was dealt, each seat's colour, and a form that deals it again from a chosen seed, seat count, options and scenario.
import { ref, watch } from 'vue';
import type { Json } from '../../stepped/index.js';
import type { ToPage } from '../commands/stepped-dev-host.js';
import type { Deal, DevTableShown } from './stepped-dev-table.js';
import DevSeatColours from './DevSeatColours.vue';

const props = defineProps<{ table: Extract<ToPage, { type: 'table' }> }>();
const emit = defineEmits<{ deal: [deal: Deal]; colour: [seat: number, colour: string] }>();

type Option = DevTableShown['options'][number];
const optionLabel = (option: Option): string => (option.type === 'select' ? (option.choices.find(({ value }) => value === option.value)?.label ?? String(option.value)) : String(option.value));

// The form starts from the deal the table has, and again whenever the table is dealt again.
const dealSeed = ref('');
const dealSeats = ref(0);
const dealOptions = ref<Record<string, Json>>({});
// Empty for the game's own setup.
const dealScenario = ref('');
function fillDeal(): void {
  dealSeed.value = props.table.seed;
  dealSeats.value = props.table.seats;
  dealOptions.value = Object.fromEntries(props.table.options.map(({ id, value }) => [id, value]));
  dealScenario.value = props.table.scenario ?? '';
}
watch(() => JSON.stringify([props.table.seed, props.table.seats, props.table.options, props.table.scenarios, props.table.scenario]), fillDeal, { immediate: true });
const colour = (seat: number, chosen: string) => emit('colour', seat, chosen);
const deal = () => emit('deal', { seed: dealSeed.value, seats: dealSeats.value, options: { ...dealOptions.value }, ...(dealScenario.value === '' ? {} : { scenario: dealScenario.value }) });
</script>

<template>
  <section id="dev-setup" class="dev-bar__panel" aria-label="Table setup">
    <dl class="dev-bar__facts">
      <div><dt>Players</dt><dd>{{ table.seats }}</dd></div>
      <div><dt>Bot seats</dt><dd>{{ table.bots.length === 0 ? 'none' : `${table.bots.join(', ')} (${table.botLevel})` }}</dd></div>
      <div><dt>Seed</dt><dd data-testid="game-seed">{{ table.seed }}</dd></div>
      <div v-for="option in table.options" :key="option.id"><dt>{{ option.label }}</dt><dd>{{ optionLabel(option) }}</dd></div>
      <div v-if="table.scenarios.length > 0"><dt>Scenario</dt><dd data-testid="game-scenario">{{ table.scenario ?? 'none' }}</dd></div>
    </dl>
    <DevSeatColours :table="table" @colour="colour" />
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
      <label v-if="table.scenarios.length > 0">
        Scenario
        <select v-model="dealScenario">
          <option value="">None: the game's own setup</option>
          <option v-for="scenario in table.scenarios" :key="scenario" :value="scenario">{{ scenario }}</option>
        </select>
      </label>
      <button type="submit" class="dev-bar__button dev-bar__button--primary">Deal</button>
    </form>
  </section>
</template>
