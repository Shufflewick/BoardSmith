<script setup lang="ts">
// The table a game gets from its rules alone, once they give a zone a kind: the other seats around the edge in turn order, what is shared in the middle, and this seat's own at the bottom.
import { computed, ref, watchEffect } from 'vue';
import type { Player } from '../../ui/components/PlayersPanel.vue';
import PlayerToken from '../../ui/components/PlayerToken.vue';
import { seatInk } from '../../ui/utils/color-contrast.js';
import '../../ui/components/sr-only.css';
import type { DrawnFact, DrawnZone } from '../drawn.js';
import { holdFocus, once } from './hold-focus.js';
import PlainValue from './PlainValue.vue';
import TableBar from './TableBar.vue';
import TableGrid from './TableGrid.vue';
import TableZone from './TableZone.vue';
import { useSeat, type PanelLabels } from './seat.js';
import { tableMoves } from './table-moves.js';
import { wordingOf } from './wording.js';

const props = defineProps<{
  players: readonly Player[];
  names: (seat: number) => string;
  colourOf: (seat: number) => string;
  labels?: PanelLabels;
}>();

const seat = useSeat();
const destructive = computed(() => props.labels?.destructive ?? []);
const moves = tableMoves(seat, () => destructive.value);
const words = wordingOf(seat, () => props.labels, props.names);
const drawn = computed(() => seat.table!.drawn);

const colours = (number: number) => {
  const fill = props.colourOf(number);
  return { fill, ...seatInk(fill, 'DrawnTable') };
};

interface Area {
  readonly zones: readonly (DrawnZone & { readonly key: string; readonly heading: string })[];
  readonly facts: readonly (DrawnFact & { readonly key: string; readonly value: unknown })[];
}
const valueAt = (at: readonly string[]): unknown => at.reduce<unknown>((inner, name) => (inner as Record<string, unknown> | undefined)?.[name], (seat.view as { readonly data: unknown } | null)?.data);
// A seat's only hand needs no name of its own.
const headed = (zone: DrawnZone): string => {
  const lone = zone.kind === 'hand' && zone.seat !== null && Object.values(drawn.value.zones).filter((one) => one.kind === 'hand' && one.seat === zone.seat).length === 1;
  if (!lone) return zone.label;
  return zone.seat === drawn.value.seat ? 'Your hand' : 'Hand';
};
const areaOf = (of: number | null): Area => ({
  // A hand is nearest its player.
  zones: Object.entries(drawn.value.zones).filter(([, zone]) => zone.seat === of).map(([key, zone]) => ({ ...zone, key, heading: headed(zone) })).sort((a, b) => Number(a.kind === 'hand') - Number(b.kind === 'hand')),
  facts: Object.entries(drawn.value.facts).filter(([, fact]) => fact.seat === of).map(([key, fact]) => ({ ...fact, key, value: valueAt(fact.at) })),
});

const middle = computed(() => areaOf(null));
const mine = computed(() => (drawn.value.seat === null ? null : areaOf(drawn.value.seat)));

// Clockwise from this seat's left, as they take their turns; from three up, the first and last sit at the table's sides where it is wide enough.
const others = computed(() => {
  const { seat: viewer, zones, facts } = drawn.value;
  const kept = [...Object.values(zones), ...Object.values(facts)].flatMap(({ seat: of }) => (of === null ? [] : [of]));
  if (kept.length === 0) return [];
  const seats = [...new Set([...kept, ...props.players.map((player) => player.seat)])].filter((of) => of !== viewer).sort((a, b) => a - b);
  const after = seats.filter((of) => of > (viewer ?? 0));
  return [...after, ...seats.filter((of) => !after.includes(of))].map((of) => ({ seat: of, name: props.names(of), ...areaOf(of) }));
});
const sides = computed(() => {
  const all = others.value;
  const split = all.length >= 3;
  return [
    { side: 'left', places: split ? all.slice(0, 1) : [] },
    { side: 'top', places: split ? all.slice(1, -1) : all },
    { side: 'right', places: split ? all.slice(-1) : [] },
  ];
});

const root = ref<HTMLElement | null>(null);
holdFocus(root, ['.bs-stepped-panel__options :is(button, input)', '[data-lit]', '.bs-table__moves button']);
// Asked for only while the pick is made on the table, so the panel never sends a player to a table that does not show the options.
watchEffect((onCleanup) => {
  if (moves.onTable.value) onCleanup(seat.onHanded(() => root.value?.querySelector<HTMLElement>('[data-lit]')?.focus()));
});
</script>

<template>
  <div ref="root" class="bs-table" role="group" aria-label="Table" tabindex="-1" @keydown.enter="once">
    <div v-if="others.length > 0" class="bs-table__others">
      <div v-for="{ side, places } in sides" :key="side" class="bs-table__side" :class="`bs-table__side--${side}`">
        <article v-for="place in places" :key="place.seat" class="bs-table__place" :aria-label="place.name">
          <header>
            <PlayerToken :name="place.name" :seat="place.seat" :color="colourOf(place.seat)" :size="24" aria-hidden="true" />
            <h3>{{ place.name }}</h3>
          </header>
          <div class="bs-table__held">
            <template v-for="zone in place.zones" :key="zone.key">
              <TableGrid v-if="zone.kind === 'grid'" :zone="zone" :heading="zone.heading" :owner="place.name" :moves="moves" :viewer="drawn.seat" :names="names" :colours="colours" />
              <TableZone v-else :zone="zone" :heading="zone.heading" :owner="place.name" :moves="moves" small />
            </template>
            <dl v-if="place.facts.length > 0" class="bs-table__facts">
              <div v-for="fact in place.facts" :key="fact.key" :class="{ 'bs-table__score': fact.score }"><dt>{{ fact.label }}</dt><dd><PlainValue :value="fact.value" /></dd></div>
            </dl>
          </div>
        </article>
      </div>
    </div>
    <div class="bs-table__middle">
      <template v-for="zone in middle.zones" :key="zone.key">
        <TableGrid v-if="zone.kind === 'grid'" :zone="zone" :heading="zone.heading" :moves="moves" :viewer="drawn.seat" :names="names" :colours="colours" />
        <TableZone v-else :zone="zone" :heading="zone.heading" :moves="moves" />
      </template>
      <dl v-if="middle.facts.length > 0" class="bs-table__facts">
        <div v-for="fact in middle.facts" :key="fact.key" :class="{ 'bs-table__score': fact.score }"><dt>{{ fact.label }}</dt><dd><PlainValue :value="fact.value" /></dd></div>
      </dl>
    </div>
    <div v-if="mine" class="bs-table__mine">
      <TableBar v-if="seat.playing" :moves="moves" :words="words" :destructive="destructive" />
      <dl v-if="mine.facts.length > 0" class="bs-table__facts">
        <div v-for="fact in mine.facts" :key="fact.key" :class="{ 'bs-table__score': fact.score }"><dt>{{ fact.label }}</dt><dd><PlainValue :value="fact.value" /></dd></div>
      </dl>
      <template v-for="zone in mine.zones" :key="zone.key">
        <TableGrid v-if="zone.kind === 'grid'" :zone="zone" :heading="zone.heading" :moves="moves" :viewer="drawn.seat" :names="names" :colours="colours" />
        <TableZone v-else :zone="zone" :heading="zone.heading" :moves="moves" />
      </template>
    </div>
  </div>
</template>

<style scoped>
.bs-table {
  box-sizing: border-box;
  /* The board area sizes to its widest content, so the table wraps rather than widening it. */
  width: 0;
  min-width: 100%;
  /* Fills the board area, so the hand keeps its place at the bottom, near the thumb. */
  min-height: var(--bsg-board-visible-height);
  display: flex;
  flex-direction: column;
  gap: var(--bsg-s4);
  padding: var(--bsg-s2) var(--bsg-s2) var(--bsg-s4);
  line-height: var(--bsg-line-normal);
}

.bs-table:focus {
  outline: none;
}

.bs-table__others {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--bsg-s2);
}

/* Narrow, the three sides are one row of players. */
.bs-table__side {
  display: contents;
}

.bs-table__place {
  box-sizing: border-box;
  min-width: 0;
  max-width: 100%;
  padding: var(--bsg-s2);
}

.bs-table__place header {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}

.bs-table__place h3 {
  max-width: 9rem;
  margin: 0;
  overflow: hidden;
  font-size: var(--bsg-text-sm);
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bs-table__held {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: center;
  gap: var(--bsg-s2) var(--bsg-s3);
}

/* What everyone shares lies on one plate, the only filled ground on the table. */
.bs-table__middle {
  box-sizing: border-box;
  width: 100%;
  max-width: 60rem;
  margin: auto;
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: center;
  gap: var(--bsg-s4) var(--bsg-s5);
  padding: var(--bsg-s4) var(--bsg-s2);
  background: var(--bsg-bg-2);
  border-radius: var(--bsg-r-lg);
  box-shadow: inset 0 0 0 1px var(--bsg-line);
}

.bs-table__mine {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--bsg-s3);
}

.bs-table__facts {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--bsg-s1) var(--bsg-s4);
  max-width: 100%;
  margin: 0;
}

.bs-table__middle > .bs-table__facts {
  align-self: center;
}

.bs-table__facts > div {
  min-width: 0;
  text-align: center;
}

.bs-table__facts dt {
  font-size: var(--bsg-text-sm);
  color: var(--bsg-ink-2);
}

.bs-table__facts dd {
  margin: 0;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.bs-table__score dd {
  font-size: var(--bsg-text-lg);
  line-height: var(--bsg-line-tight);
  font-variant-numeric: tabular-nums;
}

@container (min-width: 52rem) {
  .bs-table {
    display: grid;
    grid-template-columns: fit-content(16rem) minmax(0, 60rem) fit-content(16rem);
    grid-template-rows: auto 1fr auto;
    grid-template-areas: 'top top top' 'left middle right' 'mine mine mine';
    justify-content: center;
  }

  .bs-table__others {
    display: contents;
  }

  .bs-table__side {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: var(--bsg-s2) var(--bsg-s5);
  }

  .bs-table__side--left,
  .bs-table__side--right {
    align-content: center;
    max-height: 60dvh;
  }

  .bs-table__side--left .bs-table__place,
  .bs-table__side--right .bs-table__place {
    min-width: 9rem;
  }

  .bs-table__side--left { grid-area: left; }
  .bs-table__side--top { grid-area: top; }
  .bs-table__side--right { grid-area: right; }
  .bs-table__middle { grid-area: middle; }
  .bs-table__mine { grid-area: mine; }
}
</style>
