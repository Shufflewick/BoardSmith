<script setup lang="ts">
// Table setup's stand-in for the lobby's colour picker: each seat's colour from the game's palette, if it has one, a colour another seat has offered but disabled.
import type { ToPage } from '../commands/stepped-dev-host.js';

const props = defineProps<{ table: Extract<ToPage, { type: 'table' }> }>();
const emit = defineEmits<{ colour: [seat: number, colour: string] }>();

const seatName = (seat: number): string => props.table.players.find((player) => player.seat === seat)?.name ?? `Seat ${seat}`;
const takenByOthers = (seat: number, id: string): boolean => props.table.seatColours.some((colour, index) => colour.id === id && index + 1 !== seat);
const choose = (seat: number, event: Event) => emit('colour', seat, (event.target as HTMLSelectElement).value);
</script>

<template>
  <div v-if="table.palette.length > 0" class="dev-bar__deal" role="group" aria-label="Seat colours">
    <label v-for="(colour, index) in table.seatColours" :key="index">
      <span class="dev-bar__swatch" :style="{ background: colour.hex }" aria-hidden="true"></span>
      {{ seatName(index + 1) }}
      <select :value="colour.id" @change="choose(index + 1, $event)">
        <option v-for="choice in table.palette" :key="choice.id" :value="choice.id" :disabled="takenByOthers(index + 1, choice.id)">{{ choice.label }}</option>
      </select>
    </label>
  </div>
</template>
