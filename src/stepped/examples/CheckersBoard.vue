<script setup lang="ts">
import { computed } from 'vue';
import { board, isDark, type checkers } from './checkers.js';
import { useSeat } from '../ui/seat.js';

const seat = useSeat<typeof checkers>();

const squares = board.cells.reduce<{ name: string; dark: boolean }[][]>((rows, name) => {
  (rows[board.cell(name).row] ??= []).push({ name, dark: isDark(name) });
  return rows;
}, []);

const pieceAt = computed(() => new Map(Object.entries(seat.view?.data.pieces ?? {}).map(([id, piece]) => [piece.square, { id, ...piece }])));

// A click on a piece picks the piece when that is what the move wants; otherwise the square goes on the path.
function clicked(square: string): void {
  const piece = pieceAt.value.get(square);
  void (piece !== undefined && seat.isTarget(piece.id) ? seat.pick(piece.id) : seat.extend(square));
}

function marks(square: string): { target: boolean; picked: boolean } {
  const piece = pieceAt.value.get(square);
  return {
    target: seat.canExtend(square) || (piece !== undefined && seat.isTarget(piece.id)),
    picked: seat.isPicked(square) || (piece !== undefined && seat.isPicked(piece.id)),
  };
}
</script>

<template>
  <div class="checkers" role="grid" aria-label="Checkers board">
    <div v-for="(row, r) in squares" :key="r" class="checkers__row" role="row">
      <button
        v-for="square in row"
        :key="square.name"
        type="button"
        role="gridcell"
        class="checkers__square"
        :class="{ 'checkers__square--dark': square.dark, 'checkers__square--target': marks(square.name).target, 'checkers__square--picked': marks(square.name).picked }"
        :data-square="square.name"
        :data-target="marks(square.name).target || undefined"
        :data-picked="marks(square.name).picked || undefined"
        :aria-label="pieceAt.get(square.name) ? `${square.name}, ${seat.nameOf(pieceAt.get(square.name)!.seat)} ${pieceAt.get(square.name)!.king ? 'king' : 'man'}` : square.name"
        @click="clicked(square.name)"
      >
        <span
          v-if="pieceAt.get(square.name)"
          class="checkers__piece"
          :class="[`checkers__piece--seat-${pieceAt.get(square.name)!.seat}`, { 'checkers__piece--king': pieceAt.get(square.name)!.king }]"
        />
      </button>
    </div>
  </div>
</template>

<style scoped>
.checkers {
  display: grid;
  grid-template-columns: repeat(8, minmax(0, 1fr));
  align-self: start;
  width: min(100%, 32rem);
}

.checkers__row {
  display: contents;
}

.checkers__square {
  display: grid;
  place-items: center;
  aspect-ratio: 1;
  padding: 0;
  border: 0;
  background: var(--bsg-surface);
}

.checkers__square--dark {
  background: var(--bsg-surface-3);
}

.checkers__square--target {
  box-shadow: inset 0 0 0 3px var(--bsg-accent);
}

.checkers__square--picked {
  box-shadow: inset 0 0 0 3px var(--bsg-ink);
}

.checkers__piece {
  width: 70%;
  aspect-ratio: 1;
  border-radius: 50%;
}

.checkers__piece--seat-1 {
  background: var(--bsg-danger);
}

.checkers__piece--seat-2 {
  background: var(--bsg-ink);
}

.checkers__piece--king {
  outline: 3px double var(--bsg-accent);
}
</style>
