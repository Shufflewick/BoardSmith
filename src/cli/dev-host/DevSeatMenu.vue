<script setup lang="ts">
// The dev bar's seat menu: following whose turn it is, each seat with whether a tab has it open, and a world's Leave seat.
import { computed } from 'vue';
import type { ToPage } from '../commands/stepped-dev-host.js';

const props = defineProps<{ table: Extract<ToPage, { type: 'table' }>; seat: number; following: boolean }>();
const emit = defineEmits<{ seat: [seat: number]; follow: []; leave: [] }>();

const seats = computed(() =>
  Array.from({ length: props.table.seats }, (_, i) => {
    const seat = i + 1;
    // The table's name for a seat says when a bot plays it.
    return { seat, name: props.table.players.find((player) => player.seat === seat)?.name ?? `Seat ${seat}`, open: props.table.openSeats.includes(seat) };
  }),
);
</script>

<template>
  <div id="dev-seat-menu" class="dev-bar__menu dev-bar__menu--seats" role="group" aria-label="Seat">
    <template v-if="!table.isWorld">
      <button type="button" class="dev-bar__item" :aria-pressed="following" @click="emit('follow')">
        <span aria-hidden="true">{{ following ? '◉' : '○' }}</span> Follow whose turn it is
      </button>
      <div class="dev-bar__sep"></div>
    </template>
    <button
      v-for="each in seats"
      :key="each.seat"
      type="button"
      class="dev-bar__item"
      :title="each.open ? 'A tab plays this seat' : 'No tab plays this seat'"
      :aria-pressed="!following && each.seat === seat"
      @click="emit('seat', each.seat)"
    >
      <span class="dev-bar__dot" :class="each.open ? 'is-open' : 'is-closed'" aria-hidden="true"></span>
      {{ each.name }}
      <span v-if="each.seat === seat" class="dev-bar__you">(you)</span>
    </button>
    <template v-if="table.isWorld">
      <div class="dev-bar__sep"></div>
      <button type="button" class="dev-bar__item" @click="emit('leave')">Leave seat {{ seat }}</button>
    </template>
  </div>
</template>
