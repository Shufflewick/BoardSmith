<script setup lang="ts">
// The dev bar's Table setup: what the game was dealt, each seat's colour, and a form that deals it again from a chosen seed, seat count, options, each seat's options and scenario.
import { computed, ref, watch } from 'vue';
import type { Json, SeatPicks } from '../../stepped/index.js';
import type { ToPage } from '../commands/stepped-dev-host.js';
import type { Deal, DevTableShown } from './stepped-dev-table.js';
import DevOptionInput from './DevOptionInput.vue';
import DevScenarioPick from './DevScenarioPick.vue';
import { enteredSeats, pickForSeat, reseatOptions, reseatPicks } from './deal-form.js';
import DevSeatColours from './DevSeatColours.vue';

const props = defineProps<{ table: Extract<ToPage, { type: 'table' }> }>();
const emit = defineEmits<{ deal: [deal: Deal]; colour: [seat: number, colour: string] }>();

type Option = DevTableShown['options'][number] | DevTableShown['seatOptions'][number];
const valueLabel = (option: Option, value: Json): string => {
  if (option.type === 'seat') return `Seat ${String(value)}`;
  return option.type === 'select' ? (option.choices.find((choice) => choice.value === value)?.label ?? String(value)) : String(value);
};

const seatName = (seat: number): string => props.table.players.find((player) => player.seat === seat)?.name ?? `Seat ${seat}`;

// What the game was dealt, one row each, with the test id of a row a check reads.
const facts = computed(() => {
  const { seats, bots, botLevel, seed, options, scenarios, scenario } = props.table;
  return [
    { label: 'Players', value: String(seats) },
    { label: 'Bot seats', value: bots.length === 0 ? 'none' : `${bots.join(', ')} (${botLevel})` },
    { label: 'Seed', value: seed, testid: 'game-seed' },
    ...options.map((option) => ({ label: option.label, value: valueLabel(option, option.value) })),
    ...(props.table.seatOptions.length === 0 ? [] : Array.from({ length: seats }, (_, i) => ({ label: seatName(i + 1), value: props.table.seatOptions.map((option) => `${option.label}: ${valueLabel(option, option.values[i + 1]!)}`).join(', ') }))),
    ...(scenarios.length === 0 ? [] : [{ label: 'Scenario', value: scenario ?? 'none', testid: 'game-scenario' }]),
  ];
});

// The form starts from the deal the table has, and again whenever the table is dealt again.
const dealSeed = ref('');
const dealSeats = ref(0);
const dealOptions = ref<Record<string, Json>>({});
const dealPicks = ref<SeatPicks>({});
// The seat count the picks are for: the last whole count the game takes, as the field may hold a count half typed.
const formSeats = ref(0);
// Empty for the game's own setup.
const dealScenario = ref('');
function fillDeal(): void {
  dealSeed.value = props.table.seed;
  dealSeats.value = props.table.seats;
  formSeats.value = props.table.seats;
  dealOptions.value = Object.fromEntries(props.table.options.map(({ id, value }) => [id, value]));
  dealPicks.value = Object.fromEntries(Array.from({ length: props.table.seats }, (_, i) => [i + 1, Object.fromEntries(props.table.seatOptions.map(({ id, values }) => [id, values[i + 1]!]))]));
  dealScenario.value = props.table.scenario ?? '';
}
watch(dealSeats, () => reseat(false));
watch(() => JSON.stringify([props.table.seed, props.table.seats, props.table.options, props.table.seatOptions, props.table.scenarios, props.table.scenario]), fillDeal, { immediate: true });
function reseat(committed: boolean): void {
  const seats = enteredSeats(dealSeats.value, props.table.playerRange, committed);
  if (seats === undefined || seats === formSeats.value) return;
  dealPicks.value = reseatPicks(props.table.seatOptions, dealPicks.value, seats);
  dealOptions.value = reseatOptions(props.table.options, dealOptions.value, formSeats.value, seats);
  formSeats.value = seats;
}
const pick = (seat: number, id: string, value: Json) => (dealPicks.value = pickForSeat(props.table.seatOptions, dealPicks.value, seat, id, value));
const colour = (seat: number, chosen: string) => emit('colour', seat, chosen);
const deal = () => {
  reseat(true);
  emit('deal', { seed: dealSeed.value, seats: dealSeats.value, options: { ...dealOptions.value }, seatOptions: dealPicks.value, ...(dealScenario.value === '' ? {} : { scenario: dealScenario.value }) });
};
</script>

<template>
  <section id="dev-setup" class="dev-bar__panel" aria-label="Table setup">
    <dl class="dev-bar__facts">
      <div v-for="(fact, index) in facts" :key="index"><dt>{{ fact.label }}</dt><dd :data-testid="fact.testid">{{ fact.value }}</dd></div>
    </dl>
    <DevSeatColours :table="table" @colour="colour" />
    <form class="dev-bar__deal" @submit.prevent="deal">
      <label>Seed <input v-model="dealSeed" type="text" required /></label>
      <label v-if="table.playerRange.min < table.playerRange.max">Players <input v-model.number="dealSeats" type="number" @change="reseat(true)" :min="table.playerRange.min" :max="table.playerRange.max" step="1" required /></label>
      <label v-for="option in table.options" :key="option.id">
        {{ option.label }}
        <DevOptionInput v-model="dealOptions[option.id]" :option="option" :seats="formSeats" />
      </label>
      <template v-if="table.seatOptions.length > 0">
        <fieldset v-for="seat in Object.keys(dealPicks).map(Number)" :key="seat" class="dev-bar__seat-picks">
          <legend>{{ seatName(seat) }}</legend>
          <label v-for="option in table.seatOptions" :key="option.id">
            {{ option.label }}
            <DevOptionInput :model-value="dealPicks[seat]![option.id]" :option="option" :seats="formSeats" @update:model-value="(chosen) => pick(seat, option.id, chosen!)" />
          </label>
        </fieldset>
      </template>
      <DevScenarioPick v-model="dealScenario" :scenarios="table.scenarios" />
      <button type="submit" class="dev-bar__button dev-bar__button--primary">Deal</button>
    </form>
  </section>
</template>
