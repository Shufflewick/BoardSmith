import { PRESS_MARK } from '../../testing/browser-smoke-page.js';
import type { SmokeDeal, SmokeInputs } from '../../testing/browser-smoke-verdict.js';

export function smokeSpec(
  actions: readonly string[],
  unreachable?: Record<string, string>,
  more: { seed?: SmokeDeal | readonly SmokeDeal[]; steps?: number; echo?: string; inputs?: SmokeInputs } = {},
): string {
  const declared = unreachable === undefined ? '' : `\n  unreachable: ${JSON.stringify(unreachable, null, 2).replace(/\n/g, '\n  ')},`;
  const seed = more.seed === undefined ? '' : `\n  seed: ${JSON.stringify(more.seed)},`;
  const steps = more.steps === undefined ? '' : `\n  steps: ${more.steps},`;
  const inputs = more.inputs === undefined ? '' : `\n  inputs: ${JSON.stringify(more.inputs)},`;
  const echo =
    more.echo === undefined
      ? ''
      : `import { test } from '@playwright/test';

test.beforeEach(({ page }) => {
  page.on('console', (message) => {
    if (message.text().includes(${JSON.stringify(more.echo)})) console.log(message.text());
  });
});
`;
  return `import { defineSmokeTest } from 'boardsmith/testing/browser';
${echo}
defineSmokeTest({
  actions: ${JSON.stringify(actions)},${declared}${seed}${steps}${inputs}
});
`;
}

// The engine's own shuffle decides these deals, so a change to the shuffle changes them.
export const ACE_SEEDS = { WITHOUT: 'blank', WITH: '0' } as const;

export function aceGame(): Record<string, string> {
  return {
    'src/rules/game.ts': `import { Game, Player, type GameOptions } from 'boardsmith';
import { Card, Hand, Deck } from './elements.js';
import { createGameFlow } from './flow.js';
import { createTurnActions } from './actions.js';

export class DevGamePlayer extends Player<DevGameGame, DevGamePlayer> {
  hand!: Hand;
  dealtTheAce = false;
}

export class DevGameGame extends Game<DevGameGame, DevGamePlayer> {
  static PlayerClass = DevGamePlayer;

  deck!: Deck;

  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Card, Hand, Deck]);
    for (const player of this.players) {
      const hand = this.create(Hand, \`hand-\${player.seat}\`);
      hand.player = player;
      hand.contentsVisibleToOwner();
      player.hand = hand;
    }
    this.deck = this.create(Deck, 'deck');
    this.deck.setOrder('stacking');
    for (const suit of ['H', 'D', 'C', 'S'] as const) {
      for (const rank of ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'] as const) {
        this.deck.create(Card, \`\${rank}\${suit}\`, { suit, rank });
      }
    }
    this.deck.shuffle();
    for (const player of this.players) {
      for (let i = 0; i < 5; i++) this.deck.first(Card)?.putInto(player.hand);
      player.dealtTheAce = player.hand.all(Card).some((card) => card.name === 'AH');
    }
    for (const action of createTurnActions(this)) this.registerAction(action);
    this.setFlow(createGameFlow(this));
  }

  override isFinished(): boolean {
    return this.deck.count(Card) === 0;
  }

  override getWinners(): DevGamePlayer[] {
    return [];
  }
}
`,
    'src/rules/actions.ts': `import { Action, type ActionDefinition } from 'boardsmith';
import type { DevGameGame, DevGamePlayer } from './game.js';
import { Card } from './elements.js';

export function createTurnActions(game: DevGameGame): ActionDefinition[] {
  return [
    Action.create('draw')
      .prompt('Draw a card')
      .execute((_args, ctx) => {
        game.deck.first(Card)?.putInto((ctx.player as DevGamePlayer).hand);
        return { success: true };
      }),
    Action.create('play')
      .prompt('Play a card')
      .chooseFrom('card', {
        prompt: 'Choose a card to play',
        choices: (ctx) => [...(ctx.player as DevGamePlayer).hand.all(Card)],
      })
      .condition({ 'a card in hand': (ctx) => (ctx.player as DevGamePlayer).hand.count(Card) >= 1 })
      .execute((args) => {
        (args.card as Card).remove();
        return { success: true };
      }),
    Action.create('showAce')
      .prompt('Show the ace of hearts you were dealt')
      .condition({ 'dealt the ace of hearts': (ctx) => (ctx.player as DevGamePlayer).dealtTheAce })
      .execute(() => ({ success: true })),
  ];
}
`,
    'src/rules/flow.ts': `import { loop, eachPlayer, actionStep, type FlowDefinition } from 'boardsmith';
import type { DevGameGame } from './game.js';

export function createGameFlow(game: DevGameGame): FlowDefinition {
  return {
    root: loop({
      name: 'game-loop',
      while: () => !game.isFinished(),
      maxIterations: 100,
      do: eachPlayer({
        name: 'player-turns',
        do: actionStep({ name: 'turn', actions: ['draw', 'play', 'showAce'], skipIf: () => game.isFinished() }),
      }),
    }),
  };
}
`,
    'tests/game.test.ts': `import { describe, expect, it } from 'vitest';
import { DevGameGame } from '../src/rules/game.js';

describe('the ace game', () => {
  it('deals five cards to each player', () => {
    const game = new DevGameGame({ playerCount: 2, seed: 'test' });
    expect(game.players.map((player) => player.hand.all().length)).toEqual([5, 5]);
  });
});
`,
  };
}

export function crowdGame(): Record<string, string> {
  return {
    ...aceGame(),
    'src/rules/actions.ts': `import { Action, type ActionDefinition } from 'boardsmith';
import type { DevGameGame, DevGamePlayer } from './game.js';
import { Card } from './elements.js';

export function createTurnActions(game: DevGameGame): ActionDefinition[] {
  return [
    Action.create('draw')
      .prompt('Draw a card')
      .execute((_args, ctx) => {
        game.deck.first(Card)?.putInto((ctx.player as DevGamePlayer).hand);
        return { success: true };
      }),
    Action.create('huddle')
      .prompt('Huddle with the others')
      .condition({ 'three or more at the table': () => game.players.length >= 3 })
      .execute(() => ({ success: true })),
    Action.create('pair')
      .prompt('Pair up with the other player')
      .condition({ 'two at the table': () => game.players.length === 2 })
      .execute(() => ({ success: true })),
  ];
}
`,
    'src/rules/flow.ts': `import { loop, eachPlayer, actionStep, type FlowDefinition } from 'boardsmith';
import type { DevGameGame } from './game.js';

export function createGameFlow(game: DevGameGame): FlowDefinition {
  return {
    root: loop({
      name: 'game-loop',
      while: () => !game.isFinished(),
      maxIterations: 100,
      do: eachPlayer({
        name: 'player-turns',
        do: actionStep({ name: 'turn', actions: ['draw', 'huddle', 'pair'], skipIf: () => game.isFinished() }),
      }),
    }),
  };
}
`,
  };
}

export function towerGame(): Record<string, string> {
  const ace = aceGame();
  return {
    ...ace,
    'boardsmith.json': JSON.stringify({
      name: 'dev-game',
      backend: 'table',
      displayName: 'Dev Game',
      gameOptions: [
        { id: 'tower', type: 'select', label: 'Tower', default: 'none', choices: [{ value: 'none', label: 'No tower' }, { value: 'tar', label: 'Tar Works' }] },
        { id: 'lit', type: 'boolean', label: 'Lit', default: false },
        { id: 'rounds', type: 'number', label: 'Rounds', default: 3, min: 1, max: 5 },
      ],
    }),
    'src/rules/game.ts': ace['src/rules/game.ts'].replace(
      '    super(options);\n',
      '    super(options);\n    const chosen = options as GameOptions & { tower?: string; lit?: boolean };\n' +
        '    this.settings.tower = chosen.tower;\n    this.settings.lit = chosen.lit;\n',
    ),
    'src/rules/actions.ts': `import { Action, type ActionDefinition } from 'boardsmith';
import type { DevGameGame, DevGamePlayer } from './game.js';
import { Card } from './elements.js';

export function createTurnActions(game: DevGameGame): ActionDefinition[] {
  return [
    Action.create('draw')
      .prompt('Draw a card')
      .execute((_args, ctx) => {
        game.deck.first(Card)?.putInto((ctx.player as DevGamePlayer).hand);
        return { success: true };
      }),
    Action.create('aimTar')
      .prompt('Aim the lit Tar Works')
      .condition({ 'the Tar Works is lit': () => game.settings.tower === 'tar' && game.settings.lit === true })
      .execute(() => ({ success: true })),
    Action.create('stoke')
      .prompt('Stoke the empty yard')
      .condition({ 'no tower stands': () => game.settings.tower === 'none' && game.settings.lit === false })
      .execute(() => ({ success: true })),
  ];
}
`,
    'src/rules/flow.ts': `import { loop, eachPlayer, actionStep, type FlowDefinition } from 'boardsmith';
import type { DevGameGame } from './game.js';

export function createGameFlow(game: DevGameGame): FlowDefinition {
  return {
    root: loop({
      name: 'game-loop',
      while: () => !game.isFinished(),
      maxIterations: 100,
      do: eachPlayer({
        name: 'player-turns',
        do: actionStep({ name: 'turn', actions: ['draw', 'aimTar', 'stoke'], skipIf: () => game.isFinished() }),
      }),
    }),
  };
}
`,
  };
}

export function ledgerGame(): Record<string, string> {
  return {
    ...aceGame(),
    'src/rules/actions.ts': `import { Action, type ActionDefinition } from 'boardsmith';
import type { DevGameGame, DevGamePlayer } from './game.js';
import { Card } from './elements.js';

export function createTurnActions(game: DevGameGame): ActionDefinition[] {
  return [
    Action.create('draw')
      .prompt('Draw a card')
      .execute((_args, ctx) => {
        game.deck.first(Card)?.putInto((ctx.player as DevGamePlayer).hand);
        return { success: true };
      }),
    Action.create('stack')
      .prompt('Stack letters')
      .chooseFrom('letters', {
        prompt: 'Letters in stacking order',
        choices: () => ['a', 'b'],
        orderedList: { min: 2, max: 60 },
      })
      .execute(() => ({ success: true })),
  ];
}
`,
    'src/rules/flow.ts': `import { loop, eachPlayer, actionStep, type FlowDefinition } from 'boardsmith';
import type { DevGameGame } from './game.js';

export function createGameFlow(game: DevGameGame): FlowDefinition {
  return {
    root: loop({
      name: 'game-loop',
      while: () => !game.isFinished(),
      maxIterations: 100,
      do: eachPlayer({
        name: 'player-turns',
        do: actionStep({ name: 'turn', actions: ['draw', 'stack'], skipIf: () => game.isFinished() }),
      }),
    }),
  };
}
`,
  };
}

export const QUIET_CLAIM_REASON =
  'Offered only after forty rounds in which nobody played a card, and the walk plays cards every round.';

export function truceGame(options: { acceptTruceFails?: boolean } = {}): Record<string, string> {
  const acceptTruce = options.acceptTruceFails
    ? `throw new Error('the truce table collapsed');`
    : `game.truce = true;
        return { success: true };`;
  return {
  'src/rules/game.ts': `import { Game, Player, type GameOptions } from 'boardsmith';
import { Card, Hand, Deck, PlayArea } from './elements.js';
import { createGameFlow } from './flow.js';
import { createTurnActions } from './actions.js';

export class DevGamePlayer extends Player<DevGameGame, DevGamePlayer> {
  hand!: Hand;
  score: number = 0;
}

export class DevGameGame extends Game<DevGameGame, DevGamePlayer> {
  static PlayerClass = DevGamePlayer;

  deck!: Deck;
  market!: PlayArea;
  concededBy: number | null = null;
  truceOfferedBy: number | null = null;
  truce = false;
  quietRounds = 0;

  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Card, Hand, Deck, PlayArea]);
    for (const player of this.players) {
      const hand = this.create(Hand, \`hand-\${player.seat}\`);
      hand.player = player;
      hand.contentsVisibleToOwner();
      player.hand = hand;
    }
    this.deck = this.create(Deck, 'deck');
    this.deck.setOrder('stacking');
    for (const suit of ['H', 'D', 'C', 'S'] as const) {
      for (const rank of ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'] as const) {
        this.deck.create(Card, \`\${rank}\${suit}\`, { suit, rank });
      }
    }
    this.deck.shuffle();
    for (const player of this.players) {
      for (let i = 0; i < 5; i++) this.deck.first(Card)?.putInto(player.hand);
    }
    this.market = this.create(PlayArea, 'market');
    for (let i = 0; i < 30; i++) this.deck.first(Card)?.putInto(this.market);
    for (const action of createTurnActions(this)) this.registerAction(action);
    this.setFlow(createGameFlow(this));
  }

  override isFinished(): boolean {
    return this.concededBy !== null || this.truce || this.deck.count(Card) === 0;
  }

  override getWinners(): DevGamePlayer[] {
    if (this.concededBy === null) return [];
    return this.players.filter((player) => player.seat !== this.concededBy);
  }
}
`,
  'src/rules/actions.ts': `import { Action, type ActionDefinition } from 'boardsmith';
import type { DevGameGame, DevGamePlayer } from './game.js';
import { Card } from './elements.js';

export function createTurnActions(game: DevGameGame): ActionDefinition[] {
  return [
    Action.create('draw')
      .prompt('Draw a card')
      .execute((_args, ctx) => {
        game.deck.first(Card)?.putInto((ctx.player as DevGamePlayer).hand);
        return { success: true };
      }),
    Action.create('play')
      .prompt('Play two cards')
      .chooseFrom('cards', {
        prompt: 'Choose two cards to play',
        choices: (ctx) => [...(ctx.player as DevGamePlayer).hand.all(Card)],
        multiSelect: { min: 2, max: 2 },
      })
      .condition({ 'two cards in hand': (ctx) => (ctx.player as DevGamePlayer).hand.count(Card) >= 2 })
      .execute((args, ctx) => {
        for (const card of args.cards as Card[]) card.remove();
        (ctx.player as DevGamePlayer).score += 2;
        return { success: true };
      }),
    Action.create('trade')
      .prompt('Trade cards from the market')
      .chooseElements('cards', {
        prompt: 'Choose two or three market cards to return to the deck',
        elements: () => [...game.market.all(Card)],
        multiSelect: { min: 2, max: 3 },
      })
      .execute((args) => {
        for (const card of args.cards as Card[]) card.putInto(game.deck);
        return { success: true };
      }),
    Action.create('rally')
      .prompt('Rally')
      .condition({ 'the market is down to 26 cards': () => game.market.count(Card) <= 26 })
      .execute(() => ({ success: true })),
    Action.create('concede')
      .prompt('Concede the game')
      .execute((_args, ctx) => {
        game.concededBy = ctx.player.seat;
        return { success: true };
      }),
    Action.create('offerTruce')
      .prompt('Offer a truce')
      .condition({ 'no truce is on the table': () => game.truceOfferedBy === null })
      .execute((_args, ctx) => {
        game.truceOfferedBy = ctx.player.seat;
        return { success: true };
      }),
    Action.create('acceptTruce')
      .prompt('Accept the truce')
      .condition({
        'the other side offered a truce': (ctx) => game.truceOfferedBy !== null && game.truceOfferedBy !== ctx.player.seat,
      })
      .execute(() => {
        ${acceptTruce}
      }),
    Action.create('claimTruce')
      .prompt('Claim a truce after forty quiet rounds')
      .condition({ 'forty quiet rounds': () => game.quietRounds >= 40 })
      .execute(() => {
        game.truce = true;
        return { success: true };
      }),
  ];
}
`,
  'src/rules/flow.ts': `import { loop, eachPlayer, actionStep, type FlowDefinition } from 'boardsmith';
import type { DevGameGame } from './game.js';

export function createGameFlow(game: DevGameGame): FlowDefinition {
  return {
    root: loop({
      name: 'game-loop',
      while: () => !game.isFinished(),
      maxIterations: 100,
      do: eachPlayer({
        name: 'player-turns',
        do: actionStep({
          name: 'turn',
          actions: ['concede', 'draw', 'play', 'trade', 'offerTruce', 'acceptTruce', 'rally', 'claimTruce'],
          skipIf: () => game.isFinished(),
        }),
      }),
    }),
  };
}
`,
  'tests/game.test.ts': `import { describe, expect, it } from 'vitest';
import { DevGameGame } from '../src/rules/game.js';

describe('the truce game', () => {
  it('deals five cards to each player', () => {
    const game = new DevGameGame({ playerCount: 2, seed: 'test' });
    expect(game.players.map((player) => player.hand.all().length)).toEqual([5, 5]);
  });
});
`,
  };
}

export const PLAYERS_GET_THE_TABLE = `import { defineGameUIs, defaultUI } from 'boardsmith/ui';
import GameTable from './components/GameTable.vue';

export default defineGameUIs({
  Table: defaultUI(GameTable),
});
`;

export function boardWithAPointerlessControl(options: { invisible: boolean }): Record<string, string> {
  return {
    'src/ui/components/GameTable.vue': `<script setup lang="ts">
import { ref } from 'vue';

const lit = ref(false);
</script>

<template>
  <div class="room">
    <div class="table">
      <div class="surface">The table, drawn for the pointer</div>
      <div class="keys">
        <button type="button" aria-label="Light the lantern" @click="lit = true">Lantern</button>
      </div>
    </div>
    <button v-if="lit" type="button">Walk through the door</button>
  </div>
</template>

<style scoped>
.table { position: relative; width: 320px; height: 200px; }
.surface { position: absolute; inset: 0; }
.keys { position: absolute; inset: 0; pointer-events: none;${options.invisible ? ' opacity: 0;' : ''} }
.keys button { width: 100%; height: 100%; pointer-events: none; }
</style>
`,
    'src/ui/uis.ts': PLAYERS_GET_THE_TABLE,
  };
}

export function boardWithDialogs(options: { rulesStayOpen: boolean; closeFirst?: boolean; brokenCopy?: boolean }): Record<string, string> {
  const discards = ['<button type="button" @click="sorted = !sorted">Sort</button>', '<button type="button" @click="closeDiscards">Close discards</button>'];
  if (options.closeFirst) discards.reverse();
  const opener = options.closeFirst ? 'Look through discards' : "{{ looked ? 'Look through discards again' : 'Look through discards' }}";
  const copy = options.brokenCopy
    ? `\n    <button v-if="resolved.size >= 2" type="button" @click="show('opponent')">Look through the opponent's discards</button>`
    : '';
  const copyDialog = options.brokenCopy ? `\n        <button v-if="open === 'opponent'" type="button" @click="looked = true">Close discards</button>` : '';
  return {
    'src/ui/components/GameTable.vue': `<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref } from 'vue';

const open = ref<'discards' | 'rules' | 'opponent' | null>(null);
const looked = ref(false);
const sorted = ref(false);
const plans = ref<string[]>([]);
const resolved = ref(new Set<string>());
const dialog = ref<HTMLElement | null>(null);
const names = { discards: 'Discards', rules: 'Rules', opponent: "Opponent's discards" };

async function show(which: 'discards' | 'rules' | 'opponent') {
  open.value = which;
  await nextTick();
  dialog.value?.focus();
}
function closeDiscards() {
  open.value = null;
  looked.value = true;
}
function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape' && ${options.rulesStayOpen ? "open.value !== 'rules'" : 'true'}) open.value = null;
}
function onResolved(event: Event) {
  resolved.value.add((event as CustomEvent<{ action: string }>).detail.action);
}
onMounted(() => {
  window.addEventListener('keydown', onKey);
  window.addEventListener('boardsmith:action-resolved', onResolved);
});
onUnmounted(() => {
  window.removeEventListener('keydown', onKey);
  window.removeEventListener('boardsmith:action-resolved', onResolved);
});
</script>

<template>
  <div class="board">
    <button type="button" @click="show('discards')">${opener}</button>
    <button type="button" @click="show('rules')">Read the rules</button>
    <button type="button" @click="plans.push('A')">Plan A</button>
    <button type="button" @click="plans.push('B')">Plan B</button>${copy}
    <p>Planned: {{ plans.join(', ') || 'nothing' }}</p>
    <div v-if="open" class="scrim">
      <div ref="dialog" role="dialog" aria-modal="true" tabindex="-1" :aria-label="names[open]">
        <template v-if="open === 'discards'">
          ${discards.join('\n          ')}
        </template>
        <p v-else-if="open === 'rules'">Play a card or draw one.</p>${copyDialog}
      </div>
    </div>
  </div>
</template>

<style scoped>
.board { position: relative; width: 360px; height: 260px; }
.scrim { position: absolute; inset: 0; background: rgba(0, 0, 0, 0.6); display: grid; place-items: center; }
</style>
`,
    'src/ui/uis.ts': PLAYERS_GET_THE_TABLE,
  };
}

export type Deferral = 'setTimeout' | 'requestAnimationFrame' | 'MessageChannel' | 'debounce' | 'Transition' | 'animationend';

const DEFERRED_GOING: Record<Deferral, string> = {
  setTimeout: '@pointerenter="later"',
  requestAnimationFrame: '@pointerenter="nextFrame"',
  MessageChannel: '@pointerenter="message"',
  debounce: '@pointermove="debounce"',
  Transition: '@pointerenter="gone = true"',
  animationend: `@pointerenter="fade" :class="{ fading }"`,
};

export function boardWithAVanishingControl(options: { hides?: boolean; defers?: Deferral } = {}): Record<string, string> {
  const handler = options.defers ? DEFERRED_GOING[options.defers] : '@pointerenter="gone = true"';
  let button = options.hides
    ? `<button type="button" :style="gone ? 'visibility: hidden' : ''" ${handler}>Shy button</button>`
    : `<button v-if="!gone" type="button" ${handler}>Shy button</button>`;
  if (options.defers === 'Transition') button = `<Transition name="shy">${button}</Transition>`;
  return {
    'src/ui/components/GameTable.vue': `<script setup lang="ts">
import { ref } from 'vue';

const gone = ref(false);
const go = () => (gone.value = true);
const later = () => setTimeout(go);
const nextFrame = () => requestAnimationFrame(go);
const channel = new MessageChannel();
channel.port1.onmessage = go;
const message = () => channel.port2.postMessage(null);
const fading = ref(false);
function fade(event: PointerEvent) {
  (event.target as Element).addEventListener('animationend', go);
  fading.value = true;
}
let waiting: ReturnType<typeof setTimeout> | undefined;
function debounce() {
  clearTimeout(waiting);
  waiting = setTimeout(go, 10);
}
</script>

<template>
  <div class="board">
    ${button}
  </div>
</template>

<style scoped>
.board { width: 320px; height: 200px; }
.shy-leave-active { transition: opacity 1ms; }
.shy-leave-to { opacity: 0; }
.fading { animation: fade 1ms; }
@keyframes fade { to { opacity: 0; } }
</style>
`,
    'src/ui/uis.ts': PLAYERS_GET_THE_TABLE,
  };
}

export function boardWhoseClockTakesAControl(options: { everyTime?: boolean; startedBy?: 'click' | 'pointerenter' } = {}): Record<string, string> {
  const afterPointing = options.startedBy !== undefined;
  const watch = afterPointing ? `\n    <button type="button" @${options.startedBy}="start">Watch the battle</button>` : '';
  return {
    'src/ui/components/GameTable.vue': `<script setup lang="ts">
import { ref } from 'vue';

const shown = ref(true);
let found = 0;
let pointed = false;
let ticking = false;
function goes() {
  if (++found === 1 || ${options.everyTime === true}) shown.value = false;
}
function clock(element: unknown) {
  if (!(element instanceof HTMLElement) || ${afterPointing}) return;
  Object.defineProperty(element, 'innerText', {
    configurable: true,
    get() {
      goes();
      return 'Stop';
    },
  });
}
function start() {
  if (!ticking) tick();
  ticking = true;
}
function tick() {
  if (pointed) goes();
  pointed = false;
  setTimeout(tick, 10);
}
</script>

<template>
  <div class="board">${watch}
    <button v-if="shown" :ref="clock" type="button" @pointerover="pointed = true">Stop</button>
    <button v-for="round in 3" :key="round" type="button" @click="shown = true">Start round {{ round }}</button>
  </div>
</template>

<style scoped>
.board { width: 320px; height: 200px; }
</style>
`,
    'src/ui/uis.ts': PLAYERS_GET_THE_TABLE,
  };
}

export function boardWithATimidControl(): Record<string, string> {
  return {
    'src/ui/components/GameTable.vue': `<script setup lang="ts">
import { ref } from 'vue';

const shy = ref(false);
</script>

<template>
  <div class="board">
    <button v-if="!shy" type="button" @pointerenter="shy = true">Timid button</button>
    <button v-else type="button" disabled>Timid button</button>
  </div>
</template>

<style scoped>
.board { width: 320px; height: 200px; }
</style>
`,
    'src/ui/uis.ts': PLAYERS_GET_THE_TABLE,
  };
}

export function boardThatReplacesItsFrame(): Record<string, string> {
  return {
    'src/ui/components/GameTable.vue': `<script setup lang="ts">
function startOver() {
  const frame = window.parent.document.querySelector('iframe')!;
  frame.replaceWith(frame.cloneNode() as HTMLIFrameElement);
}
</script>

<template>
  <div class="board">
    <button type="button" @click="startOver">Start over</button>
  </div>
</template>

<style scoped>
.board { width: 320px; height: 200px; }
</style>
`,
    'src/ui/uis.ts': PLAYERS_GET_THE_TABLE,
  };
}

export function frameReplacedBetweenPresses(): Record<string, string> {
  const ace = aceGame();
  return {
    ...ace,
    'src/rules/actions.ts': ace['src/rules/actions.ts'].replace(
      "\n      .condition({ 'a card in hand'",
      "\n      .chooseFrom('pile', { prompt: 'Choose a pile', choices: () => ['left', 'right'] })\n      .condition({ 'a card in hand'",
    ),
    'src/ui/components/GameTable.vue': `<script setup lang="ts">
const paint = window.requestAnimationFrame.bind(window);
const host = window.parent as Window & { replacedBetweenPresses?: boolean };
window.requestAnimationFrame = (callback) => {
  // The walk waits for a paint with a promise's resolver, native code with no name; the page's own callbacks are not.
  const theWalks = callback.name === '' && String(callback).includes('[native code]');
  if (theWalks && !host.replacedBetweenPresses && document.querySelector('[data-bs-pick="pile"]') !== null) {
    host.replacedBetweenPresses = true;
    const frame = host.document.querySelector('iframe')!;
    frame.replaceWith(frame.cloneNode() as HTMLIFrameElement);
    return 0;
  }
  return paint(callback);
};
</script>

<template>
  <div class="board">A board</div>
</template>

<style scoped>
.board { width: 320px; height: 200px; }
</style>
`,
    'src/ui/uis.ts': PLAYERS_GET_THE_TABLE,
  };
}

export function fieldsGame(options: { kindleCrashesAtOne?: boolean } = {}): Record<string, string> {
  const kindleRule = options.kindleCrashesAtOne ? '' : `
        validate: (logs) => (logs >= 2 ? true : 'A fire needs at least two logs.'),`;
  const kindleCrash = options.kindleCrashesAtOne ? `
        if (args.logs === 1) throw new Error('the hearth cracked');` : '';
  return {
    'src/rules/game.ts': `import { Game, Player, type GameOptions } from 'boardsmith';
import { Card, Hand, Deck } from './elements.js';
import { createGameFlow } from './flow.js';
import { createTurnActions } from './actions.js';

export class DevGamePlayer extends Player<DevGameGame, DevGamePlayer> {
  hand!: Hand;
  logs = 0;
}

export class DevGameGame extends Game<DevGameGame, DevGamePlayer> {
  static PlayerClass = DevGamePlayer;

  deck!: Deck;

  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Card, Hand, Deck]);
    for (const player of this.players) {
      const hand = this.create(Hand, \`hand-\${player.seat}\`);
      hand.player = player;
      player.hand = hand;
    }
    this.deck = this.create(Deck, 'deck');
    for (let i = 0; i < 40; i++) this.deck.create(Card, \`card-\${i}\`, { suit: 'H', rank: 'A' });
    for (const action of createTurnActions(this)) this.registerAction(action);
    this.setFlow(createGameFlow(this));
  }

  override isFinished(): boolean {
    return this.deck.count(Card) === 0;
  }

  override getWinners(): DevGamePlayer[] {
    return [];
  }
}
`,
    'src/rules/actions.ts': `import { Action, type ActionDefinition } from 'boardsmith';
import type { DevGameGame, DevGamePlayer } from './game.js';
import { Card } from './elements.js';

export function createTurnActions(game: DevGameGame): ActionDefinition[] {
  return [
    Action.create('code')
      .prompt('Enter the code')
      .enterText('code', { prompt: 'The code, in digits', pattern: { regex: /^[0-9]+$/, message: 'Digits only.' } })
      .execute(() => ({ success: true })),
    Action.create('kindle')
      .prompt('Kindle the fire')
      .enterNumber('logs', {
        prompt: 'How many logs?',
        min: 1,
        max: 5,
        integer: true,${kindleRule}
      })
      .execute((args, ctx) => {${kindleCrash}
        (ctx.player as DevGamePlayer).logs += args.logs as number;
        return { success: true };
      }),
    Action.create('draw')
      .prompt('Draw a card')
      .execute((_args, ctx) => {
        game.deck.first(Card)?.putInto((ctx.player as DevGamePlayer).hand);
        return { success: true };
      }),
    Action.create('rest')
      .prompt('Rest')
      .execute(() => ({ success: true })),
  ];
}
`,
    'src/rules/flow.ts': `import { loop, eachPlayer, actionStep, type FlowDefinition } from 'boardsmith';
import type { DevGameGame } from './game.js';

export function createGameFlow(game: DevGameGame): FlowDefinition {
  return {
    root: loop({
      name: 'game-loop',
      while: () => !game.isFinished(),
      maxIterations: 100,
      do: eachPlayer({
        name: 'player-turns',
        do: actionStep({ name: 'turn', actions: ['code', 'kindle', 'draw', 'rest'], skipIf: () => game.isFinished() }),
      }),
    }),
  };
}
`,
    'tests/game.test.ts': `import { describe, expect, it } from 'vitest';
import { DevGameGame } from '../src/rules/game.js';

describe('the fields game', () => {
  it('starts with forty cards in the deck', () => {
    expect(new DevGameGame({ playerCount: 2, seed: 'test' }).deck.all().length).toBe(40);
  });
});
`,
  };
}

const POINTER_AIMED_SHAPES = {
  plain: { opensOnRow: 2, elements: undefined, style: '' },
  clipped: { opensOnRow: 5, elements: undefined, style: `
.board { overflow: clip; }
.field { position: relative; top: -180px; height: 720px; }` },
  twoRows: { opensOnRow: 5, elements: 'game.cells().filter((cell) => cell.row === 4 || cell.row === 5)', style: '' },
};

const TOP_LEFT_QUARTER = "(cell) => ((cell as Cell).row < 5 && (cell as Cell).col < 5 ? false : 'Only the top-left quarter may be claimed.')";

const NO_COVER = { setup: '', aim: '', template: '', style: '' };
const COVER_STYLE = '\n.cover { position: absolute; left: 0; top: 0; width: 180px; height: 180px; background: #888; }';

const POINTER_COVERS: Partial<Record<string, typeof NO_COVER>> = {
  underACover: {
    setup: '\nconst coverShown = ref(false);\n// Discovery aims once before the press; the tray opens when the player aims again.\nlet acceptedAims = 0;',
    aim: `
  if (choosing.value && !refused.value && ++acceptedAims >= 2) coverShown.value = true;`,
    template: `
    <div v-if="coverShown" class="cover"></div>`,
    style: COVER_STYLE,
  },
  alwaysCovered: { ...NO_COVER, template: '\n    <div class="cover"></div>', style: COVER_STYLE },
};
const coverOf = (accepts: string | undefined) => (accepts === undefined ? undefined : POINTER_COVERS[accepts]) ?? NO_COVER;

export function pointerAimedGame(options: { accepts?: 'evenCells' | 'topRow' | 'underAToast' | 'underACover' | 'alwaysCovered'; shape?: 'clipped' | 'twoRows' } = {}): Record<string, string> {
  const refusals = {
    evenCells: "(cell) => ((cell as Cell).row % 2 === 1 || (cell as Cell).col % 2 === 1 ? 'Only cells on even rows and columns may be claimed.' : false)",
    topRow: "(cell) => ((cell as Cell).row === 0 ? false : 'Only the top row may be claimed.')",
    underAToast: TOP_LEFT_QUARTER,
    underACover: TOP_LEFT_QUARTER,
    alwaysCovered: TOP_LEFT_QUARTER,
  };
  const cover = coverOf(options.accepts);
  const toast = options.accepts === 'underAToast';
  const toCell = options.accepts === undefined ? 'Math.floor' : 'Math.round';
  const shape = POINTER_AIMED_SHAPES[options.shape ?? 'plain'];
  return {
    ...fieldRules(options.accepts && refusals[options.accepts], shape.elements),
    'src/ui/components/GameTable.vue': `<script setup lang="ts">
import { computed, ref } from 'vue';
import { candidateAttrs, pickSurfaceAttrs, useBoardInteraction } from 'boardsmith/ui';

const board = useBoardInteraction();
const cursor = ref({ row: ${shape.opensOnRow}, col: 2 });${cover.setup}
const name = computed(() => \`r\${cursor.value.row}c\${cursor.value.col}\`);
const choosing = computed(() => board.currentAction === 'claim' && board.currentPickName === 'cell');
// The board knows a candidate by its element id; the panel names each cell's candidate by the cell's name.
const target = computed(() => board.validElements.find((candidate) => candidate.display === name.value));
const refused = computed(() => target.value === undefined || target.value.disabled !== undefined);

function aim(event: PointerEvent) {
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
  const at = (offset: number, size: number) => Math.min(9, Math.max(0, ${toCell}((offset / size) * 10)));
  cursor.value = { row: at(event.clientY - box.top, box.height), col: at(event.clientX - box.left, box.width) };${cover.aim}
}
function claim() {
  if (choosing.value && target.value !== undefined && !refused.value) board.triggerElementSelect({ id: target.value.id });
}${toast ? `
const toastShown = ref(false);
let toastShows = true;
let toastGoes: ReturnType<typeof setTimeout> | undefined;
function hover() {
  if (!choosing.value) return;
  if (toastShows) toastShown.value = true;
  toastShows = false;
  clearTimeout(toastGoes);
  toastGoes = setTimeout(() => (toastShown.value = false), 2000);
}` : ''}
</script>

<template>
  <div class="board"${toast ? ' @pointermove="hover"' : ''}>
    <div
      class="field"
      role="button"
      tabindex="0"
      :aria-label="\`The field, aimed at row \${cursor.row}, column \${cursor.col}\`"
      v-bind="{ ...pickSurfaceAttrs(choosing ? board.currentPickName : null), ...(choosing && target ? candidateAttrs(board.candidateLabel({ id: target.id })) : {}) }"
      :aria-disabled="choosing && refused ? 'true' : undefined"
      @pointermove="aim"
      @click="claim"
      @keydown.enter="claim"
    >
      Aimed at row {{ cursor.row }}, column {{ cursor.col }}
    </div>${cover.template}${toast ? `
    <div v-if="toastShown" class="toast info">Claim a cell.</div>` : ''}
  </div>
</template>

<style scoped>
.board { position: relative; width: 360px; height: 360px; }
.field { width: 360px; height: 360px; background: #ddd; }${shape.style}${cover.style}${toast ? `
.toast { position: absolute; left: 0; top: 0; width: 198px; height: 198px; background: #36c; color: #fff; }` : ''}
</style>
`,
    'src/ui/uis.ts': PLAYERS_GET_THE_TABLE,
  };
}

function fieldRules(refusal = "(cell) => ((cell as Cell).row === 5 ? 'The middle row belongs to nobody.' : false)", elements = 'game.cells()'): Record<string, string> {
  return {
    'src/rules/game.ts': `import { Game, Player, Space, type GameOptions } from 'boardsmith';
import { createGameFlow } from './flow.js';
import { createTurnActions } from './actions.js';

export class Cell extends Space<DevGameGame> {
  row = 0;
  col = 0;
}

export class DevGamePlayer extends Player<DevGameGame, DevGamePlayer> {
  claimed = 0;
}

export class DevGameGame extends Game<DevGameGame, DevGamePlayer> {
  static PlayerClass = DevGamePlayer;

  rounds = 0;

  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Cell]);
    for (let row = 0; row < 10; row++) {
      for (let col = 0; col < 10; col++) this.create(Cell, \`r\${row}c\${col}\`, { row, col });
    }
    for (const action of createTurnActions(this)) this.registerAction(action);
    this.setFlow(createGameFlow(this));
  }

  cells(): Cell[] {
    return [...this.all(Cell)];
  }

  override isFinished(): boolean {
    return this.rounds >= 30;
  }

  override getWinners(): DevGamePlayer[] {
    return [];
  }
}
`,
    'src/rules/actions.ts': `import { Action, type ActionDefinition } from 'boardsmith';
import type { Cell, DevGameGame, DevGamePlayer } from './game.js';

export function createTurnActions(game: DevGameGame): ActionDefinition[] {
  return [
    Action.create('claim')
      .prompt('Claim a cell')
      .chooseElement('cell', {
        prompt: 'Which cell?',
        elements: () => ${elements},
        disabled: ${refusal},
      })
      .execute((_args, ctx) => {
        (ctx.player as DevGamePlayer).claimed++;
        game.rounds++;
        return { success: true };
      }),
    Action.create('rest')
      .prompt('Rest')
      .execute(() => {
        game.rounds++;
        return { success: true };
      }),
  ];
}
`,
    'src/rules/flow.ts': `import { loop, eachPlayer, actionStep, type FlowDefinition } from 'boardsmith';
import type { DevGameGame } from './game.js';

export function createGameFlow(game: DevGameGame): FlowDefinition {
  return {
    root: loop({
      name: 'game-loop',
      while: () => !game.isFinished(),
      maxIterations: 100,
      do: eachPlayer({
        name: 'player-turns',
        do: actionStep({ name: 'turn', actions: ['claim', 'rest'], skipIf: () => game.isFinished() }),
      }),
    }),
  };
}
`,
    'tests/game.test.ts': `import { describe, expect, it } from 'vitest';
import { DevGameGame } from '../src/rules/game.js';

describe('the field game', () => {
  it('has a hundred cells', () => {
    expect(new DevGameGame({ playerCount: 2, seed: 'test' }).cells()).toHaveLength(100);
  });
});
`,
  };
}

function popUpBoard(controls: string): { template: string; style: string; setup: string } {
  return {
    setup: `const asking = ref('');`,
    template: `<div v-for="cell in cells" :key="cell" class="slot"><button type="button" class="card" v-bind="attrs(cell)" @click="choosing && (asking = cell)">{{ cell }}</button><div v-if="asking === cell" class="pop-up" role="dialog" :aria-label="'At ' + cell">${controls}</div></div>`,
    style: `.slot { position: relative; width: 240px; height: 60px; margin: 8px; } .card { width: 240px; height: 60px; } .pop-up { position: absolute; inset: 0; background: #eee; }`,
  };
}

type CandidateBoard = 'lifts' | 'restless' | 'partlyCovered' | 'coveredAfterPointing' | 'coveredWholeAfterPointing' | 'covered' | 'toast' | 'toastAfterPointing' | 'toastGoneByThePress' | 'restingHelp' | 'confirmsInAPopUp' | 'cancelFirstInAPopUp' | 'picksInAPopUp';

const CANDIDATE_BOARDS: Record<CandidateBoard, { template: string; style: string; setup?: string }> = {
  lifts: {
    template: `<button v-for="cell in cells" :key="cell" type="button" class="card" v-bind="attrs(cell)" @click="claim(cell)">{{ cell }}</button>`,
    style: `.card { width: 60px; height: 90px; margin: 8px; transition: transform 0.3s; } .card:hover { transform: translateY(-16px); }`,
  },
  restless: {
    template: `<button v-for="cell in cells" :key="cell" type="button" class="card" v-bind="attrs(cell)" @click="claim(cell)">{{ cell }}</button>`,
    style: `.card { width: 60px; height: 90px; margin: 8px; animation: sway 0.4s ease-in-out infinite alternate; } @keyframes sway { from { transform: translateX(0); } to { transform: translateX(8px); } }`,
  },
  partlyCovered: {
    template: `<div v-for="cell in cells" :key="cell" class="slot"><button type="button" class="card" v-bind="attrs(cell)" @click="claim(cell)">{{ cell }}</button><div class="tray"></div></div>`,
    style: `.slot { position: relative; width: 240px; height: 60px; margin: 8px; } .card { width: 240px; height: 60px; } .tray { position: absolute; left: 0; top: 0; width: 160px; height: 60px; background: #888; }`,
  },
  coveredAfterPointing: {
    template: `<div v-for="cell in cells" :key="cell" class="slot" @pointerenter="choosing && $event.currentTarget.classList.add('covered')"><button type="button" class="card" v-bind="attrs(cell)" @click="claim(cell)">{{ cell }}</button><div class="tray"></div></div>`,
    style: `.slot { position: relative; width: 240px; height: 60px; margin: 8px; } .card { width: 240px; height: 60px; } .tray { display: none; position: absolute; left: 80px; top: 10px; width: 80px; height: 40px; background: #888; } .covered .tray { display: block; }`,
  },
  coveredWholeAfterPointing: {
    template: `<div v-for="cell in cells" :key="cell" class="slot" @pointerenter="choosing && $event.currentTarget.classList.add('covered')"><button type="button" class="card" v-bind="attrs(cell)" @click="claim(cell)">{{ cell }}</button><div class="tray"></div></div>`,
    style: `.slot { position: relative; width: 240px; height: 60px; margin: 8px; } .card { width: 240px; height: 60px; } .tray { display: none; position: absolute; inset: 0; background: #888; } .covered .tray { display: block; }`,
  },
  covered: {
    template: `<div v-for="cell in cells" :key="cell" class="slot"><button type="button" class="card" v-bind="attrs(cell)" @click="claim(cell)">{{ cell }}</button><div class="tray"></div></div>`,
    style: `.slot { position: relative; width: 240px; height: 60px; margin: 8px; } .card { width: 240px; height: 60px; } .tray { position: absolute; inset: 0; background: #888; }`,
  },
  confirmsInAPopUp: popUpBoard(`<button type="button" @click="asking = ''; claim(cell)">Claim here</button><button type="button" @click="asking = ''">Cancel</button>`),
  cancelFirstInAPopUp: popUpBoard(`<button type="button" @click="asking = ''">Cancel</button><button type="button" @click="asking = ''; claim(cell)">Claim here</button>`),
  picksInAPopUp: popUpBoard(`<button type="button" @click="asking = ''">Cancel</button><button type="button" v-bind="attrs(cell)" @click="asking = ''; claim(cell)">Claim here</button>`),
  restingHelp: {
    setup: `import { onMounted, onUnmounted } from 'vue';
const help = ref(false);
function openHelp(event: MouseEvent) {
  if ((event.target as Element).closest('[data-bs-action="claim"]')) help.value = true;
}
onMounted(() => document.addEventListener('click', openHelp));
onUnmounted(() => document.removeEventListener('click', openHelp));`,
    template: `<button v-for="cell in cells" :key="cell" type="button" class="card" v-bind="attrs(cell)" @click="claim(cell)">{{ cell }}</button><Teleport to="body"><div v-if="help" class="hover-help" role="tooltip" @pointerleave="help = false">Why this action is disabled</div></Teleport>`,
    style: `.card { width: 120px; height: 60px; margin: 8px; } .hover-help { position: fixed; inset: 0; z-index: 10000; background: #eee; }`,
  },
  toastAfterPointing: {
    template: `<button v-for="cell in cells" :key="cell" type="button" class="card" v-bind="attrs(cell)" @pointerenter="warn" @click="claim(cell)">{{ cell }}</button><div v-if="warning" class="toast error">The ravens are loud.</div>`,
    style: `.card { width: 120px; height: 60px; margin: 8px; } .toast { position: absolute; inset: 0; background: #c33; color: #fff; }`,
  },
  toastGoneByThePress: {
    setup: `const ravens = ref('');`,
    template: `<div v-for="cell in cells" :key="cell" class="slot" @pointerenter="choosing && (ravens = cell)"><button type="button" class="card" v-bind="attrs(cell)" @click="ravens = ''; claim(cell)">{{ cell }}</button><div v-if="ravens === cell" class="toast error">The ravens are loud.</div></div>`,
    style: `.slot { position: relative; width: 240px; height: 60px; margin: 8px; } .card { width: 240px; height: 60px; } .toast { position: absolute; left: 80px; top: 10px; width: 80px; height: 40px; background: #c33; color: #fff; }`,
  },
  toast: {
    template: `<button type="button" class="bell" @pointerenter="warn">Ring the bell</button>
      <button v-for="cell in cells" :key="cell" type="button" class="card" v-bind="attrs(cell)" @pointerenter="warn" @click="claim(cell)">{{ cell }}</button>
      <div v-if="warning" class="toast error">The ravens are loud.</div>`,
    style: `.bell, .card { width: 120px; height: 60px; margin: 8px; } .toast { position: absolute; inset: 0; background: #c33; color: #fff; }`,
  },
};

export function candidateBoard(kind: CandidateBoard): Record<string, string> {
  const { template, style, setup = '' } = CANDIDATE_BOARDS[kind];
  return {
    ...fieldRules(),
    'src/ui/components/GameTable.vue': `<script setup lang="ts">
import { computed, ref } from 'vue';
import { candidateAttrs, useBoardInteraction } from 'boardsmith/ui';
${setup}
const board = useBoardInteraction();
const cells = ['r0c0', 'r1c1', 'r2c2'];
const choosing = computed(() => board.currentAction === 'claim' && board.currentPickName === 'cell');
const targetOf = (cell: string) => board.validElements.find((candidate) => candidate.display === cell);
const attrs = (cell: string) => {
  const target = targetOf(cell);
  return choosing.value && target ? candidateAttrs(board.candidateLabel({ id: target.id })) : {};
};
function claim(cell: string) {
  const target = targetOf(cell);
  if (choosing.value && target !== undefined) board.triggerElementSelect({ id: target.id });
}
const warning = ref(false);
let warned = 0;
function warn() {${kind === 'toastAfterPointing' ? '\n  if (!choosing.value) return;' : ''}
  if (warned >= 2 || warning.value) return;
  warned++;
  warning.value = true;
  setTimeout(() => {
    warning.value = false;
    setTimeout(() => {
      warning.value = true;
      setTimeout(() => (warning.value = false), 1500);
    }, 50);
  }, 1500);
}
</script>

<template>
  <div class="board">
    ${template}
  </div>
</template>

<style scoped>
.board { position: relative; width: 360px; height: 420px; }
${style}
</style>
`,
    'src/ui/uis.ts': PLAYERS_GET_THE_TABLE,
  };
}

export function boardWithAControlAtItsFoot(): Record<string, string> {
  return {
    'src/ui/components/GameTable.vue': `<script setup lang="ts">
import { ref } from 'vue';

const rung = ref(0);
</script>

<template>
  <div class="board">
    <p>Rung {{ rung }} times.</p>
    <button type="button" class="far" @click="rung++">Ring the far bell</button>
  </div>
</template>

<style scoped>
.board { position: relative; width: 320px; height: 2000px; }
.far { position: absolute; left: 20px; bottom: 4px; width: 160px; height: 24px; }
</style>
`,
    'src/ui/uis.ts': PLAYERS_GET_THE_TABLE,
  };
}

export function boardUnderTheHostsCover(cover: 'toast' | 'banner'): Record<string, string> {
  const [kind, words] = cover === 'toast' ? ['toast info', 'Table dealt'] : ['host-banner', 'Dev build'];
  const goesOnceClicked = `
    host.defaultView!.addEventListener('pointerdown', (event) => {
      if (made.contains(event.target as Node)) setTimeout(() => made.remove(), 500);
    }, true);`;
  return {
    'src/ui/components/GameTable.vue': `<script setup lang="ts">
import { onMounted, ref } from 'vue';

const rung = ref(0);
const bell = ref<HTMLButtonElement>();

onMounted(() => {
  const host = window.parent.document;
  if (host.body.dataset.covered === undefined) {
    host.body.dataset.covered = 'yes';
    const made = host.createElement('div');
    made.id = 'host-cover';
    made.className = '${kind}';
    made.textContent = '${words}';
    made.style.cssText = 'position: fixed; z-index: 10000; background: #345; color: #fff;';
    host.body.append(made);${cover === 'toast' ? goesOnceClicked : ''}
  }
  const follow = () => {
    const over = host.getElementById('host-cover');
    if (over === null || bell.value === undefined) return;
    const frame = window.frameElement!.getBoundingClientRect();
    const box = bell.value.getBoundingClientRect();
    over.style.left = frame.left + box.left - 4 + 'px';
    over.style.top = frame.top + box.top - 4 + 'px';
    over.style.width = box.width + 8 + 'px';
    over.style.height = box.height + 8 + 'px';
    requestAnimationFrame(follow);
  };
  follow();
});
</script>

<template>
  <div class="board">
    <p>Rung {{ rung }} times.</p>
    <button ref="bell" type="button" @click="rung++">Ring the bell</button>
  </div>
</template>

<style scoped>
.board { width: 320px; height: 200px; }
</style>
`,
    'src/ui/uis.ts': PLAYERS_GET_THE_TABLE,
  };
}

export const PLAY_HOLD = 'Playing waits until the replay ends.';

export const HELD_OPEN_PLAY = 'the board held the open play';

export function boardThatHoldsAnOpenAction(): Record<string, string> {
  return {
    'src/ui/components/GameTable.vue': `<script setup lang="ts">
import { ref, watch } from 'vue';
import { useActionHolds, useBoardInteraction } from 'boardsmith/ui';

const board = useBoardInteraction();
const replaying = ref(false);
let replayed = false;
watch(() => board.currentAction, (action) => {
  if (action !== 'play' || replayed) return;
  replayed = true;
  console.log(${JSON.stringify(HELD_OPEN_PLAY)});
  replaying.value = true;
  setTimeout(() => (replaying.value = false), 1000);
});
useActionHolds(() => (replaying.value ? { play: ${JSON.stringify(PLAY_HOLD)} } : null));
</script>

<template>
  <div class="board">{{ replaying ? 'Replaying' : 'Ready' }}</div>
</template>

<style scoped>
.board { width: 320px; height: 200px; }
</style>
`,
    'src/ui/uis.ts': PLAYERS_GET_THE_TABLE,
  };
}

export function boardThatHidesThePanelForAMoment(options: { forGood?: boolean } = {}): Record<string, string> {
  const comeBack = options.forGood ? '' : `\n  setTimeout(() => buttons.forEach((button) => (button.style.display = '')), 2000);`;
  return {
    'src/ui/components/GameTable.vue': `<script setup lang="ts">
function lookAway() {
  const buttons = [...document.querySelectorAll<HTMLElement>('[data-bs-action]')];
  for (const button of buttons) button.style.display = 'none';${comeBack}
}
</script>

<template>
  <div class="board">
    <button type="button" @click="lookAway">Look away</button>
  </div>
</template>

<style scoped>
.board { width: 320px; height: 200px; }
</style>
`,
    'src/ui/uis.ts': PLAYERS_GET_THE_TABLE,
  };
}

export function panelWithRestingPointerHelp(persistent = false, fromBoard = false): Record<string, string> {
  return {
    ...aceGame(),
    'src/ui/components/GameTable.vue': `<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';

const help = ref(false);
const bells = ref(0);
let shown = false;
function afterPress(event: MouseEvent) {
  if (shown || !(event.target as Element).closest('${fromBoard ? '[data-hover-source]' : '[data-bs-action="draw"]'}')) return;
  shown = true;
  help.value = true;
  console.log('Resting pointer opened help after draw.');
}
onMounted(() => document.addEventListener('click', afterPress));
onUnmounted(() => document.removeEventListener('click', afterPress));
</script>
<template>
  <div class="board">${fromBoard ? `<button v-if="bells === 0" type="button" data-hover-source @click="bells++">North bell</button><button v-if="bells === 1" type="button" @click="bells++">South bell</button>` : 'A board'}</div>
  <Teleport to="body">
    <div v-if="help" class="hover-help" role="tooltip" ${persistent ? '' : '@pointerleave="help = false"'}>Why this action is disabled</div>
  </Teleport>
</template>
<style scoped>
.board { width: 320px; height: 200px; }
.hover-help { position: fixed; inset: 0; z-index: 10000; background: #eee; }
</style>`,
    'src/ui/uis.ts': PLAYERS_GET_THE_TABLE,
    'tests/browser/smoke.spec.ts': smokeSpec(['draw', 'play'], undefined, { seed: ACE_SEEDS.WITHOUT, steps: fromBoard ? 6 : 4, echo: 'Resting pointer opened help' }),
  };
}

export function boardThatRedrawsThePanel(): Record<string, string> {
  return {
    'src/ui/components/GameTable.vue': `<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue';

const redrawn = new Set<string>();
const watcher = new MutationObserver((changes) => {
  for (const change of changes) {
    const button = change.target as HTMLElement;
    const action = button.getAttribute('data-bs-action');
    if (action === null || redrawn.has(action) || !button.hasAttribute('${PRESS_MARK}')) continue;
    redrawn.add(action);
    const copy = button.cloneNode(true) as HTMLElement;
    copy.removeAttribute('${PRESS_MARK}');
    copy.addEventListener('click', () => {
      copy.replaceWith(button);
      button.click();
    });
    button.replaceWith(copy);
  }
});
onMounted(() => watcher.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['${PRESS_MARK}'] }));
onUnmounted(() => watcher.disconnect());
</script>

<template>
  <div class="board">A board</div>
</template>

<style scoped>
.board { width: 320px; height: 200px; }
</style>
`,
    'src/ui/uis.ts': PLAYERS_GET_THE_TABLE,
  };
}

export function panelThatGoesAwayAsItIsPressed(options: { everyOther?: boolean; always?: boolean } = {}): Record<string, string> {
  const marked = options.everyOther || options.always ? `[data-bs-action="draw"]` : `[data-bs-action]`;
  const early = options.always ? 'false' : 'everyOther ? marks % 2 === 0 || marks > 5 : marks > 1';
  const bell = options.always ? '\n    <button type="button">Ring the bell</button>' : '';
  return {
    'src/ui/components/GameTable.vue': `<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';

const everyOther = ${options.everyOther === true};
let marks = 0;
const noted = ref(0);
// A press marks its button once, and may mark it again while it looks for it, so only a button newly marked counts.
const watcher = new MutationObserver((changes) => {
  if (!changes.some((change) => change.oldValue === null && (change.target as Element).matches('${marked}[${PRESS_MARK}]'))) return;
  marks++;
  if (everyOther) noted.value++;
  if (${early}) return;
  const buttons = [...document.querySelectorAll<HTMLElement>('[data-bs-action]')];
  for (const button of buttons) button.style.display = 'none';
  setTimeout(() => buttons.forEach((button) => (button.style.display = '')), 7000);
});
onMounted(() => watcher.observe(document.body, { subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['${PRESS_MARK}'] }));
onUnmounted(() => watcher.disconnect());
</script>

<template>
  <div class="board">
    A board
    <button v-for="n in noted" :key="n" type="button">Noted {{ n }}</button>${bell}
  </div>
</template>

<style scoped>
.board { width: 320px; height: 200px; }
</style>
`,
    'src/ui/uis.ts': PLAYERS_GET_THE_TABLE,
  };
}

export const HUNG = 'the fixture hung the first press of';

export function panelThatHangsOnThePointer(): Record<string, string> {
  return {
    'src/ui/components/GameTable.vue': `<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue';

const hung = new Set<string>();
const clicked = new Set<string>();
function hang(event: Event) {
  const button = (event.target as Element | null)?.closest?.('[data-bs-action]') as HTMLButtonElement | null | undefined;
  const action = button?.getAttribute('data-bs-action');
  if (button == null || action == null || hung.has(action)) return;
  hung.add(action);
  console.info(\`${HUNG} "\${action}"\`);
  button.disabled = true;
  const until = Date.now() + 1500;
  while (Date.now() < until) { /* busy */ }
  setTimeout(() => { button.disabled = false; }, 500);
}
function count(event: Event) {
  const action = (event.target as Element | null)?.closest?.('[data-bs-action]')?.getAttribute('data-bs-action');
  if (action == null) return;
  if (clicked.has(action)) console.error(\`"\${action}" was clicked twice\`);
  clicked.add(action);
}
onMounted(() => {
  document.addEventListener('pointerdown', hang, true);
  document.addEventListener('click', count, true);
});
onUnmounted(() => {
  document.removeEventListener('pointerdown', hang, true);
  document.removeEventListener('click', count, true);
});
</script>

<template>
  <div class="board">A board</div>
</template>

<style scoped>
.board { width: 320px; height: 200px; }
</style>
`,
    'src/ui/uis.ts': PLAYERS_GET_THE_TABLE,
  };
}

// The move follows the walk's own mark, not a timer, so a loaded machine sees the same moves (#643).
export function boardThatKeepsReordering(): Record<string, string> {
  return {
    'src/ui/components/GameTable.vue': `<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';

const order = ref(['North', 'South', 'East']);
const board = ref<HTMLElement>();
const pressed = new Set<string>();
const watcher = new MutationObserver((changes) => {
  if (changes.some((change) => (change.target as HTMLElement).hasAttribute('${PRESS_MARK}'))) order.value.push(order.value.shift()!);
});
onMounted(() => watcher.observe(board.value!, { subtree: true, attributes: true, attributeFilter: ['${PRESS_MARK}'] }));
onUnmounted(() => watcher.disconnect());
function pressIt(event: MouseEvent, name: string) {
  if (!(event.currentTarget as HTMLElement).hasAttribute('${PRESS_MARK}')) console.error(\`\${name} was pressed, though the walk did not mark it\`);
  if (pressed.has(name)) console.error(\`\${name} was pressed twice\`);
  pressed.add(name);
}
</script>

<template>
  <div ref="board" class="board">
    <button v-for="name in order" :key="name" type="button" @click="pressIt($event, name)">{{ name }}</button>
  </div>
</template>

<style scoped>
.board { width: 320px; height: 200px; }
</style>
`,
    'src/ui/uis.ts': PLAYERS_GET_THE_TABLE,
  };
}

export function boardThatKeepsOfferingControls(): Record<string, string> {
  return {
    'src/ui/components/GameTable.vue': `<script setup lang="ts">
import { ref } from 'vue';

const watched = ref(1);
</script>

<template>
  <div class="board">
    <button v-if="watched <= 30" :key="watched" type="button" @click="watched++">Watch {{ watched }}</button>
  </div>
</template>

<style scoped>
.board { width: 320px; height: 200px; }
</style>
`,
    'src/ui/uis.ts': PLAYERS_GET_THE_TABLE,
  };
}

export const MOVED_UNDER_THE_PRESS = 'the fixture moved its buttons under the press on';

export function boardThatMovesUnderThePress({ always }: { always: boolean }): Record<string, string> {
  return {
    'src/ui/components/GameTable.vue': `<script setup lang="ts">
import { ref } from 'vue';

const order = ref(['North', 'South', 'East']);
const pressed = new Set<string>();
let moved = false;
function move(event: PointerEvent, name: string) {
  if (!(event.currentTarget as HTMLElement).hasAttribute('${PRESS_MARK}') || (moved && !${always})) return;
  moved = true;
  console.info(\`${MOVED_UNDER_THE_PRESS} "\${name}"\`);
  order.value.push(order.value.shift()!);
}
function pressIt(event: MouseEvent, name: string) {
  if (!(event.currentTarget as HTMLElement).hasAttribute('${PRESS_MARK}')) console.error(\`\${name} was pressed, though the walk did not mark it\`);
  if (pressed.has(name)) console.error(\`\${name} was pressed twice\`);
  pressed.add(name);
}
</script>

<template>
  <div class="board">
    <button v-for="name in order" :key="name" type="button" @pointerdown="move($event, name)" @click="pressIt($event, name)">{{ name }}</button>
  </div>
</template>

<style scoped>
.board { width: 320px; height: 200px; }
</style>
`,
    'src/ui/uis.ts': PLAYERS_GET_THE_TABLE,
  };
}

export function boardThatTakesFocusUnderThePress(): Record<string, string> {
  return {
    'src/ui/components/GameTable.vue': `<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';

const board = ref<HTMLElement>();
const host = window.parent.document;
let taken = false;
function takeFocus(event: Event) {
  if (taken || !(event.target as Element).closest('[data-testid="follow-active-seat"]')) return;
  taken = true;
  board.value!.focus();
}
const PRESS_EVENTS = ['mousedown', 'click'];
onMounted(() => PRESS_EVENTS.forEach((type) => host.addEventListener(type, takeFocus, true)));
onUnmounted(() => PRESS_EVENTS.forEach((type) => host.removeEventListener(type, takeFocus, true)));
</script>

<template>
  <div ref="board" class="board" tabindex="-1">A board</div>
</template>

<style scoped>
.board { width: 320px; height: 200px; }
</style>
`,
    'src/ui/uis.ts': PLAYERS_GET_THE_TABLE,
  };
}

export const NOBODY_CALLED_THAT = 'Nobody at the table is called that.';

export function greetingsGame({ pledgeOpensAt }: { pledgeOpensAt?: number } = {}): Record<string, string> {
  return {
    'src/rules/game.ts': `import { Game, Player, type GameOptions } from 'boardsmith';
import { Card, Hand, Deck } from './elements.js';
import { createGameFlow } from './flow.js';
import { createTurnActions } from './actions.js';

export class DevGamePlayer extends Player<DevGameGame, DevGamePlayer> {
  hand!: Hand;
}

export class DevGameGame extends Game<DevGameGame, DevGamePlayer> {
  static PlayerClass = DevGamePlayer;

  deck!: Deck;

  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Card, Hand, Deck]);
    for (const player of this.players) {
      const hand = this.create(Hand, \`hand-\${player.seat}\`);
      hand.player = player;
      player.hand = hand;
    }
    this.deck = this.create(Deck, 'deck');
    for (let i = 0; i < 40; i++) this.deck.create(Card, \`card-\${i}\`, { suit: 'H', rank: 'A' });
    for (const action of createTurnActions(this)) this.registerAction(action);
    this.setFlow(createGameFlow(this));
  }

  override isFinished(): boolean {
    return this.deck.count(Card) === 0;
  }

  override getWinners(): DevGamePlayer[] {
    return [];
  }
}
`,
    'src/rules/actions.ts': `import { Action, type ActionDefinition } from 'boardsmith';
import type { DevGameGame, DevGamePlayer } from './game.js';
import { Card } from './elements.js';

export function createTurnActions(game: DevGameGame): ActionDefinition[] {
  const toTheOther = (verb: string) =>
    Action.create(verb)
      .prompt(\`\${verb} at the other player\`)
      .enterText('whom', { prompt: 'Their name' })
      .execute((args, ctx) => {
        const other = game.players.find((player) => player !== ctx.player);
        if (args.whom !== other?.name) return { success: false, error: ${JSON.stringify(NOBODY_CALLED_THAT)} };
        return { success: true };
      });
  return [
    toTheOther('greet'),
    toTheOther('wave'),
    Action.create('pledge')
      .prompt('Pledge coins')
      .enterNumber('coins', { prompt: 'How many coins?', min: 1, max: 10, integer: true${pledgeOpensAt === undefined ? '' : `, initial: ${pledgeOpensAt}`} })
      .execute((args) => (args.coins === 7 ? { success: true } : { success: false, error: 'The pot takes seven coins.' })),
    Action.create('note')
      .prompt('Write a note')
      .enterText('words', { prompt: 'What does it say?' })
      .execute(() => ({ success: true })),
    Action.create('draw')
      .prompt('Draw a card')
      .execute((_args, ctx) => {
        game.deck.first(Card)?.putInto((ctx.player as DevGamePlayer).hand);
        game.message('{{player}} drew a card.', { player: ctx.player });
        return { success: true };
      }),
  ];
}
`,
    'src/rules/flow.ts': `import { loop, eachPlayer, actionStep, type FlowDefinition } from 'boardsmith';
import type { DevGameGame } from './game.js';

export function createGameFlow(game: DevGameGame): FlowDefinition {
  return {
    root: loop({
      name: 'game-loop',
      while: () => !game.isFinished(),
      maxIterations: 100,
      do: eachPlayer({
        name: 'player-turns',
        do: actionStep({ name: 'turn', actions: ['greet', 'wave', 'pledge', 'note', 'draw'], skipIf: () => game.isFinished() }),
      }),
    }),
  };
}
`,
    'tests/game.test.ts': `import { describe, expect, it } from 'vitest';
import { DevGameGame } from '../src/rules/game.js';

describe('the greetings game', () => {
  it('starts with forty cards in the deck', () => {
    expect(new DevGameGame({ playerCount: 2, seed: 'test' }).deck.all().length).toBe(40);
  });
});
`,
  };
}

const OTHER_PLAYER = '.player-name-row:not(:has(.you-badge)) .player-name';

export function greetingsSpec(inputs: string): string {
  return `import { defineSmokeTest, type SmokeInputView } from 'boardsmith/testing/browser';

// The other player's name, as the players panel shows it, and the lines of the game's log.
const theOther = async ({ texts }: SmokeInputView) => (await texts(${JSON.stringify(OTHER_PLAYER)}))[0];
const LOG = '.game-history .message .text';

defineSmokeTest({
  actions: ['greet', 'wave', 'pledge', 'note', 'draw'],
  inputs: ${inputs},
});
`;
}

export function kettleGame(): Record<string, string> {
  return {
    'src/rules/game.ts': `import { Game, Player, type GameOptions } from 'boardsmith';
import { Card, Hand, Deck } from './elements.js';
import { createGameFlow } from './flow.js';
import { createTurnActions } from './actions.js';

export class DevGamePlayer extends Player<DevGameGame, DevGamePlayer> {
  hand!: Hand;
}

export class DevGameGame extends Game<DevGameGame, DevGamePlayer> {
  static PlayerClass = DevGamePlayer;

  deck!: Deck;

  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Card, Hand, Deck]);
    for (const player of this.players) {
      const hand = this.create(Hand, \`hand-\${player.seat}\`);
      hand.player = player;
      player.hand = hand;
    }
    this.deck = this.create(Deck, 'deck');
    for (let i = 0; i < 10; i++) this.deck.create(Card, \`card-\${i}\`, { suit: 'H', rank: 'A' });
    for (const action of createTurnActions(this)) this.registerAction(action);
    this.setFlow(createGameFlow(this));
  }
}
`,
    'src/rules/actions.ts': `import { Action, type ActionDefinition } from 'boardsmith';
import type { DevGameGame, DevGamePlayer } from './game.js';
import { Card } from './elements.js';

export function createTurnActions(game: DevGameGame): ActionDefinition[] {
  return [
    Action.create('draw')
      .prompt('Draw a card')
      .execute((_args, ctx) => {
        game.deck.first(Card)?.putInto((ctx.player as DevGamePlayer).hand);
        return { success: true };
      }),
    Action.create('wait')
      .prompt('Pour the tea')
      .disabled(() => ${JSON.stringify(KETTLE_REASON)})
      .execute(() => ({ success: true })),
  ];
}
`,
    'src/rules/flow.ts': `import { sequence, actionStep, type FlowDefinition } from 'boardsmith';
import type { DevGameGame } from './game.js';

export function createGameFlow(game: DevGameGame): FlowDefinition {
  return {
    root: sequence(actionStep({ name: 'draw-once', actions: ['draw'] }), actionStep({ name: 'tea', actions: ['wait'] })),
  };
}
`,
    'tests/game.test.ts': `import { describe, expect, it } from 'vitest';
import { DevGameGame } from '../src/rules/game.js';

describe('the kettle game', () => {
  it('starts with ten cards in the deck', () => {
    expect(new DevGameGame({ playerCount: 2, seed: 'test' }).deck.all().length).toBe(10);
  });
});
`,
  };
}

const KETTLE_REASON = 'The kettle has not boiled.';

export const ALONE_REASON = 'There is nobody else in this glade to greet.';

export function gladeWorld(options: { stumbles?: boolean; manners?: boolean; busy?: boolean; watching?: boolean } = {}): Record<string, string> {
  const stumble = options.stumbles ? "\n    if (ctx.player.seat === 4) throw new Error('seat four tripped on a root');" : '';
  const bow = options.manners
    ? `
const bow = worldAction<DevGameGame>('bow')
  .prompt('Bow to the glade')
  .group('Manners')
  .needs(({ player }) => [wandererPartition(player.seat)])
  .condition({ 'only seat 4 bows': ({ player }) => player.seat === 4 })
  .execute(() => {});

const nod = worldAction<DevGameGame>('nod')
  .prompt('Nod to the glade')
  .group('Manners')
  .needs(({ player }) => [wandererPartition(player.seat)])
  .condition({ 'only seat 4 nods': ({ player }) => player.seat === 4 })
  .execute(() => {});
`
    : '';
  return {
    'src/rules/elements.ts': `import { Space } from 'boardsmith';

/** A glade, and one partition: the seats standing in it, in the order they arrived. */
export class Glade extends Space {
  visitors: number[] = [];
}

/** One seat's wanderer, and one partition: the glade it stands in (-1 before it arrives), and who it saw there. */
export class Wanderer extends Space {
  glade = -1;
  seen: number[] = [];
}
`,
    'src/rules/game.ts': `import { Game, Player, type GameOptions } from 'boardsmith';
import { Glade, Wanderer } from './elements.js';

export class DevGamePlayer extends Player<DevGameGame, DevGamePlayer> {}

export class DevGameGame extends Game<DevGameGame, DevGamePlayer> {
  static PlayerClass = DevGamePlayer;

  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Glade, Wanderer]);
  }
}
`,
    'src/rules/world.ts': `import { PlayerFacingError, type GameElement } from 'boardsmith';
import { worldAction } from 'boardsmith/world';
import type { WorldDefinition, WorldViewDeclaration } from 'boardsmith/world';
import type { DevGameGame } from './game.js';
import { Glade, Wanderer } from './elements.js';

export const WORLD_SEATS = 8;

const GLADES = 3;
const gladePartition = (glade: number) => \`glade:\${glade}\`;
const wandererPartition = (seat: number) => \`wanderer:\${seat}\`;

function wandererOf(game: DevGameGame, seat: number): Wanderer {
  const wanderer = game.first(Wanderer, \`wanderer-\${seat}\`);
  if (wanderer === undefined) throw new Error(\`Seat \${seat}'s wanderer is not resident.\`);
  return wanderer;
}

function gladeOf(game: DevGameGame, glade: number): Glade {
  const found = game.first(Glade, \`glade-\${glade}\`);
  if (found === undefined) throw new Error(\`Glade \${glade} is not resident.\`);
  return found;
}

/** The glade a seat stands in, named once its wanderer is loaded; none before it arrives. */
const whereItStands = ({ game, player }: { game: DevGameGame; player: { seat: number } }) => {
  const glade = wandererOf(game, player.seat).glade;
  return glade < 0 ? [] : [gladePartition(glade)];
};

export const worldGenesis: NonNullable<WorldDefinition['genesis']> = (game) => {
  const partitions: Record<string, GameElement> = {};
  for (let i = 0; i < GLADES; i++) partitions[gladePartition(i)] = game.create(Glade, \`glade-\${i}\`);
  for (const player of game.players) partitions[wandererPartition(player.seat)] = game.create(Wanderer, \`wanderer-\${player.seat}\`);
  return partitions;
};

export const worldView: WorldViewDeclaration = (seat) => [wandererPartition(seat)];

const notArrived = (game: DevGameGame, seat: number) => (wandererOf(game, seat).glade < 0 ? 'Arrive first.' : false);

const arrive = worldAction<DevGameGame>('arrive')
  .prompt('Walk into your glade')
  .needs(({ player }) => [wandererPartition(player.seat), gladePartition(player.seat % GLADES)])
  .disabled(({ game, player }) => (wandererOf(game, player.seat).glade < 0 ? false : 'You are already here.'))
  .execute((_args, ctx) => {${stumble}
    const wanderer = ctx.world.partition(wandererPartition(ctx.player.seat)) as Wanderer;
    const glade = ctx.world.partition(gladePartition(ctx.player.seat % GLADES)) as Glade;
    wanderer.glade = ctx.player.seat % GLADES;
    glade.visitors = [...glade.visitors, ctx.player.seat];
  });

const greet = worldAction<DevGameGame>('greet')
  .prompt('Greet someone here')
  .needs(({ player }) => [wandererPartition(player.seat)])
  .needs(whereItStands)
  .disabled(({ game, player }) => {
    const away = notArrived(game, player.seat);
    if (away !== false) return away;
    const glade = gladeOf(game, wandererOf(game, player.seat).glade);
    return glade.visitors.some((seat) => seat !== player.seat) ? false : ${JSON.stringify(ALONE_REASON)};
  })
  .enterText('whom', { prompt: 'Who are you greeting?' })
  .execute(({ whom }, ctx) => {
    const glade = gladeOf(ctx.game, wandererOf(ctx.game, ctx.player.seat).glade);
    if (!glade.visitors.some((seat) => seat !== ctx.player.seat && whom === \`seat \${seat}\`)) {
      throw new PlayerFacingError('Nobody in this glade is called that.');
    }
  });

const look = worldAction<DevGameGame>('look')
  .prompt('Look around')
  .needs(({ player }) => [wandererPartition(player.seat)])
  .needs(whereItStands)
  .disabled(({ game, player }) => notArrived(game, player.seat))
  .execute((_args, ctx) => {
    const wanderer = wandererOf(ctx.game, ctx.player.seat);
    wanderer.seen = gladeOf(ctx.game, wanderer.glade).visitors.filter((seat) => seat !== ctx.player.seat);
  });

const rest = worldAction<DevGameGame>('rest')
  .prompt('Rest a while')
  .needs(({ player }) => [wandererPartition(player.seat)])
  .disabled(({ game, player }) => notArrived(game, player.seat))
  .execute(() => {
    // Slow on purpose: the panel greys every button while a command is in flight (#474).
    const until = Date.now() + 1500;
    while (Date.now() < until) {
      // resting
    }
  });

const stroll = worldAction<DevGameGame>('stroll')
  .prompt('Stroll on to the next glade')
  .needs(({ player }) => [wandererPartition(player.seat)])
  .needs(({ game, player }) => {
    const glade = wandererOf(game, player.seat).glade;
    return glade < 0 ? [] : [gladePartition(glade), gladePartition((glade + 1) % GLADES)];
  })
  .disabled(({ game, player }) => notArrived(game, player.seat))
  .execute((_args, ctx) => {
    const wanderer = wandererOf(ctx.game, ctx.player.seat);
    const from = gladeOf(ctx.game, wanderer.glade);
    const to = gladeOf(ctx.game, (wanderer.glade + 1) % GLADES);
    from.visitors = from.visitors.filter((seat) => seat !== ctx.player.seat);
    to.visitors = [...to.visitors, ctx.player.seat];
    wanderer.glade = (wanderer.glade + 1) % GLADES;
    wanderer.seen = [];
  });

${bow}
/** What becomes of a departed wanderer: nothing here; the host runs it, so no page offers it. */
const leave = worldAction<DevGameGame>('leave').needs(() => []).execute(() => {});

export const worldActions: WorldDefinition['actions'] = [arrive, greet, look, rest, stroll, leave${options.manners ? ', bow, nod' : ''}];
`,
    'src/ui/components/WorldBoard.vue': `<script setup lang="ts">
import { computed, ref } from 'vue';

const props = defineProps<{ gameView: unknown }>();

interface ViewNode {
  attributes?: { seen?: number[] };
  children?: ViewNode[];
}

/** Who this seat saw at its last look, off its wanderer in the view. */
function seenIn(node: ViewNode | null | undefined): number[] {
  if (node === null || node === undefined) return [];
  if (Array.isArray(node.attributes?.seen)) return node.attributes.seen;
  for (const child of node.children ?? []) {
    const found = seenIn(child);
    if (found.length > 0) return found;
  }
  return [];
}

${
      options.busy
        ? "document.addEventListener('click', () => { const until = Date.now() + 1500; while (Date.now() < until) { /* busy */ } }, true);\n"
        : ''
    }const seen = computed(() => seenIn(props.gameView as ViewNode));
const watched = ref(1);
</script>

<template>
  <main class="glade">
    <h2>Who else is here</h2>
    <ul class="here">
      <li v-for="seat in seen" :key="seat">seat {{ seat }}</li>
    </ul>${options.watching ? '\n    <button v-if="watched <= 30" :key="watched" type="button" @click="watched++">Watch {{ watched }}</button>' : ''}
  </main>
</template>
`,
  };
}

export function gladeSpec(more: { seats?: string; steps: number; manners?: boolean; whom?: string }): string {
  const whom = more.whom ?? `async ({ texts, otherSeats }: SmokeInputView) =>
        (await texts('.here li')).find((name) => otherSeats.some((seat) => name === \`seat \${seat}\`))`;
  return `import { defineSmokeTest, type SmokeInputView } from 'boardsmith/testing/browser';

defineSmokeTest({
  actions: ['arrive', 'greet', 'look', 'rest', 'stroll'${more.manners ? ", 'bow', 'nod'" : ''}],${more.seats === undefined ? '' : `\n  seats: ${more.seats},`}
  inputs: {
    greet: {
      whom: ${whom},
    },
  },
  steps: ${more.steps},
});
`;
}

// Longer than the walk gives a press (5s) or a deal (30s), as a machine running many verifies starves them.
const STARVED_FOR_MS = { page: 8_000, host: 35_000 } as const;

export function boardThatStarvesThePage(options: { forGood?: boolean } = {}): Record<string, string> {
  const busy = options.forGood ? 'for (;;) { /* never answers again */ }' : `const until = Date.now() + ${STARVED_FOR_MS.page};\n  while (Date.now() < until) { /* busy */ }`;
  return {
    'src/ui/components/GameTable.vue': `<script setup lang="ts">
import { onMounted } from 'vue';

function starve() {
  ${busy}
}
onMounted(() => window.parent.document.addEventListener('pointerdown', starve, { capture: true, once: true }));
</script>

<template>
  <div class="board">A board</div>
</template>

<style scoped>
.board { width: 320px; height: 200px; }
</style>
`,
    'src/ui/uis.ts': PLAYERS_GET_THE_TABLE,
  };
}

export const SLOW_SEED = 'slow';

export function aceGameDealtSlowly(): Record<string, string> {
  const files = aceGame();
  const rules = files['src/rules/game.ts']
    .replace('export class DevGamePlayer', 'let dealtSlowly = false;\n\nexport class DevGamePlayer')
    .replace(
      '    super(options);\n',
      `    super(options);\n    if (options.seed === ${JSON.stringify(SLOW_SEED)} && !dealtSlowly) {\n      dealtSlowly = true;\n      const until = Date.now() + ${STARVED_FOR_MS.host};\n      while (Date.now() < until) { /* busy */ }\n    }\n`,
    );
  return { ...files, 'src/rules/game.ts': rules };
}

export function boardThatHoldsItsFrames(): Record<string, string> {
  return {
    'src/ui/components/GameTable.vue': `<script setup lang="ts">
const held: Array<() => void> = [];
const { requestAnimationFrame: frame, setTimeout: timer } = window;
function hold() {
  window.requestAnimationFrame = ((callback: FrameRequestCallback) => (held.push(() => callback(performance.now())), 0)) as typeof window.requestAnimationFrame;
  window.setTimeout = ((callback: () => void) => (held.push(callback), 0)) as typeof window.setTimeout;
}
function letGo() {
  window.requestAnimationFrame = frame;
  window.setTimeout = timer;
  for (const callback of held.splice(0)) callback();
}
</script>

<template>
  <div class="board">
    <button type="button" @pointerenter="hold" @pointerleave="letGo">Hold</button>
  </div>
</template>

<style scoped>
.board { width: 320px; height: 200px; }
</style>
`,
    'src/ui/uis.ts': PLAYERS_GET_THE_TABLE,
  };
}

export function boardThatHangsWhenPressed(): Record<string, string> {
  return {
    'src/ui/components/GameTable.vue': `<script setup lang="ts">
function spin() {
  setTimeout(() => {
    for (;;) { /* never answers again */ }
  });
}
</script>

<template>
  <div class="board">
    <button type="button" @click="spin">Spin</button>
  </div>
</template>

<style scoped>
.board { width: 320px; height: 200px; }
</style>
`,
    'src/ui/uis.ts': PLAYERS_GET_THE_TABLE,
  };
}

const PLAYBACK_REASON = 'Buying waits until the battle playback ends.';

export function playbackGame(options: { cheer?: boolean } = {}): Record<string, string> {
  const cheer = options.cheer
    ? `
    Action.create('cheer')
      .prompt('Cheer')
      .disabled(() => game.stepOpenFor(60_000) && 'The battle has finished playing back.')
      .execute(() => ({ success: true })),`
    : '';
  const cheerStep = options.cheer ? ", 'cheer'" : '';
  return {
    'src/rules/game.ts': `import { Game, Player, type GameOptions } from 'boardsmith';
import { createGameFlow } from './flow.js';
import { createTurnActions } from './actions.js';

export class DevGamePlayer extends Player<DevGameGame, DevGamePlayer> {}

export class DevGameGame extends Game<DevGameGame, DevGamePlayer> {
  static PlayerClass = DevGamePlayer;

  levelUps = 0;

  constructor(options: GameOptions) {
    super(options);
    for (const action of createTurnActions(this)) this.registerAction(action);
    this.setFlow(createGameFlow(this));
  }
}
`,
    'src/rules/actions.ts': `import { Action, type ActionDefinition } from 'boardsmith';
import type { DevGameGame } from './game.js';

export function createTurnActions(game: DevGameGame): ActionDefinition[] {
  return [
    Action.create('levelUp')
      .prompt('Level up')
      .disabled(() => !game.stepOpenFor(60_000) && ${JSON.stringify(PLAYBACK_REASON)})
      .execute(() => {
        game.levelUps += 1;
        return { success: true };
      }),${cheer}
    Action.create('ready')
      .prompt('Ready')
      .execute(() => ({ success: true })),
  ];
}
`,
    'src/rules/flow.ts': `import { loop, eachPlayer, actionStep, type FlowDefinition } from 'boardsmith';
import type { DevGameGame } from './game.js';

export function createGameFlow(_game: DevGameGame): FlowDefinition {
  return {
    root: loop({
      maxIterations: 100,
      do: eachPlayer({ do: actionStep({ name: 'turn', actions: ['levelUp'${cheerStep}, 'ready'], timed: true }) }),
    }),
  };
}
`,
    'tests/game.test.ts': `import { describe, expect, it } from 'vitest';
import { DevGameGame } from '../src/rules/game.js';

describe('the playback game', () => {
  it('starts with no level-ups', () => {
    expect(new DevGameGame({ playerCount: 2, seed: 'test' }).levelUps).toBe(0);
  });
});
`,
  };
}

export function stashGame(): Record<string, string> {
  return {
    ...aceGame(),
    'src/rules/actions.ts': `import { Action, type ActionDefinition } from 'boardsmith';
import type { DevGameGame, DevGamePlayer } from './game.js';
import { Card } from './elements.js';

export function createTurnActions(game: DevGameGame): ActionDefinition[] {
  return [
    Action.create('explore')
      .prompt('Explore')
      .execute(() => ({ success: true, followUp: { action: 'collect' } })),
    Action.create('collect')
      .prompt('Collect from the stash')
      .chooseFrom('item', { prompt: 'Swap for', choices: () => ['rope', 'lamp'], optional: 'Done collecting' })
      .execute(({ item }) => ({ success: true, followUp: item ? { action: 'collect' } : undefined })),
    Action.create('draw')
      .prompt('Draw a card')
      .execute((_args, ctx) => {
        game.deck.first(Card)?.putInto((ctx.player as DevGamePlayer).hand);
        return { success: true };
      }),
  ];
}
`,
    'src/rules/flow.ts': `import { loop, eachPlayer, actionStep, type FlowDefinition } from 'boardsmith';
import type { DevGameGame } from './game.js';

export function createGameFlow(game: DevGameGame): FlowDefinition {
  return {
    root: loop({
      name: 'game-loop',
      while: () => !game.isFinished(),
      maxIterations: 100,
      do: eachPlayer({
        name: 'player-turns',
        do: actionStep({ name: 'turn', actions: ['explore', 'draw'], skipIf: () => game.isFinished() }),
      }),
    }),
  };
}
`,
  };
}

const HEADINGS = ['North', 'South', 'East'] as const;

export function harbourGame(options: { grouped?: boolean; anchored?: boolean } = {}): Record<string, string> {
  const group = options.grouped ? `, group: (heading) => (heading === 'North' ? [] : ['Warm waters'])` : '';
  const anchor = options.anchored ? `, boardRefs: (heading) => ({ refs: [{ ref: { notation: \`\${String(heading)[0].toLowerCase()}1\` }, role: 'target' }] })` : '';
  return {
    ...aceGame(),
    'src/rules/actions.ts': `import { Action, type ActionDefinition } from 'boardsmith';
import type { DevGameGame, DevGamePlayer } from './game.js';
import { Card } from './elements.js';

const AFTER: Record<string, string> = { East: 'sail', South: 'row' };

export function createTurnActions(game: DevGameGame): ActionDefinition[] {
  return [
    Action.create('choose')
      .prompt('Choose a heading')
      .chooseFrom('heading', { prompt: 'Heading', choices: () => ${JSON.stringify(HEADINGS)}${group}${anchor} })
      .execute(({ heading }) => ({ success: true, followUp: AFTER[heading as string] === undefined ? undefined : { action: AFTER[heading as string] } })),
    Action.create('sail').prompt('Sail east').execute(() => ({ success: true })),
    Action.create('row').prompt('Row south').chooseFrom('pace', { choices: () => ['steady'] }).execute(() => ({ success: true })),
    Action.create('draw')
      .prompt('Draw a card')
      .execute((_args, ctx) => {
        game.deck.first(Card)?.putInto((ctx.player as DevGamePlayer).hand);
        return { success: true };
      }),
  ];
}
`,
    'src/rules/flow.ts': `import { loop, eachPlayer, actionStep, type FlowDefinition } from 'boardsmith';
import type { DevGameGame } from './game.js';

export function createGameFlow(game: DevGameGame): FlowDefinition {
  return {
    root: loop({
      name: 'game-loop',
      while: () => !game.isFinished(),
      maxIterations: 100,
      do: eachPlayer({
        name: 'player-turns',
        do: actionStep({ name: 'turn', actions: ['choose', 'draw'], skipIf: () => game.isFinished() }),
      }),
    }),
  };
}
`,
  };
}

export function harbourSpec(inputs: string, seed: readonly string[]): string {
  return `import { defineSmokeTest } from 'boardsmith/testing/browser';

defineSmokeTest({
  actions: ['choose', 'draw', 'sail', 'row'],
  seed: ${JSON.stringify(seed)},
  steps: 12,
  inputs: ${inputs},
});
`;
}

export function boardThatSelectsACard({ shared }: { shared: boolean }): Record<string, string> {
  const choose = shared ? "props.actionController.select({ type: 'Cards', key: '7', label: 'Card 7' })" : "own.value = { type: 'Cards', key: '7' }";
  const marked = shared ? 'props.actionController.selection.value' : 'own';
  return {
    ...aceGame(),
    'src/ui/components/GameTable.vue': `<script setup lang="ts">
import { ref } from 'vue';
import { selectedAttrs, type TableBoardProps } from 'boardsmith/ui';

const props = defineProps<TableBoardProps>();
const own = ref<{ type: string; key: string } | null>(null);
function choose() {
  ${choose};
}
</script>

<template>
  <div class="board">
    <button type="button" v-bind="selectedAttrs(${marked})" @click="choose">Card 7</button>
  </div>
</template>

<style scoped>
.board { width: 320px; height: 200px; }
</style>
`,
    'src/ui/uis.ts': PLAYERS_GET_THE_TABLE,
    'tests/browser/smoke.spec.ts': smokeSpec(['draw', 'play'], undefined, { seed: ACE_SEEDS.WITHOUT, steps: 6 }),
  };
}

// Pasture keys hold a newline, which a selector must quote as CSS does, not as JSON does.
export function pastureGame({ bare, town = false, inputs }: { bare: boolean; town?: boolean; inputs?: SmokeInputs }): Record<string, string> {
  const actions = [...(bare ? [] : ['draw']), ...(town ? ['chat', 'gossip', 'fence'] : []), 'tend', 'harvest'];
  const inTown = town ? ".group('Town')" : '';
  const key = town ? "pasture + '\\nfield'" : 'pasture';
  const townActions = town ? `
    Action.create('chat').prompt('Chat').group('Town').condition(threeTaken).execute((_args, ctx) => draw(ctx.player)),
    Action.create('gossip').prompt('Gossip').group('Town').condition(threeTaken).execute((_args, ctx) => draw(ctx.player)),
    Action.create('fence')
      .prompt('Fence').group('Town')
      .chooseFrom('pasture', { prompt: 'Which pasture?', choices: ['north', 'south'], subject: PASTURES })
      .execute((_args, ctx) => draw(ctx.player)),` : '';
  return {
    ...aceGame(),
    'src/rules/actions.ts': `import { Action, subjectType, type ActionDefinition } from 'boardsmith';
import type { DevGameGame, DevGamePlayer } from './game.js';
import { Card } from './elements.js';

const PASTURES = subjectType<string>({ name: 'Pastures', onBoard: true, key: (pasture) => ${key}, label: (pasture) => pasture });

export function createTurnActions(game: DevGameGame): ActionDefinition[] {
  // Each action draws a card, so the deck counts the actions taken: the game is restored whole, never replayed.
  const draw = (player: unknown) => {
    game.deck.first(Card)?.putInto((player as DevGamePlayer).hand);
    return { success: true };
  };
  const threeTaken = { 'three actions taken': () => game.deck.count(Card) <= 52 - 10 - 3 };
  return [
    Action.create('draw').prompt('Draw a card').execute((_args, ctx) => draw(ctx.player)),${townActions}
    Action.create('tend')
      .prompt('Tend')${inTown}
      .chooseFrom('pasture', { prompt: 'Which pasture?', choices: ['north', 'south'], subject: PASTURES })
      .execute((_args, ctx) => draw(ctx.player)),
    Action.create('harvest')
      .prompt('Harvest')
      .chooseFrom('pasture', { prompt: 'Which pasture?', choices: ['north', 'south'], subject: PASTURES })
      .condition(threeTaken)
      .execute(() => ({ success: true })),
  ];
}
`,
    'src/rules/flow.ts': `import { loop, eachPlayer, actionStep, type FlowDefinition } from 'boardsmith';
import type { DevGameGame } from './game.js';

export function createGameFlow(game: DevGameGame): FlowDefinition {
  return {
    root: loop({
      name: 'game-loop',
      while: () => !game.isFinished(),
      maxIterations: 100,
      do: eachPlayer({
        name: 'player-turns',
        do: actionStep({ name: 'turn', actions: ${JSON.stringify(actions)}, skipIf: () => game.isFinished() }),
      }),
    }),
  };
}
`,
    'tests/browser/smoke.spec.ts': smokeSpec(actions, undefined, { seed: ACE_SEEDS.WITHOUT, steps: 30, inputs }),
  };
}

export function boardWithALog(table: 'tooWide' | 'fits' | 'pans' | 'map'): Record<string, string> {
  const pans = table === 'pans' ? ' data-bs-scrolls="x"' : '';
  const width = table === 'tooWide' || table === 'pans' ? ' min-width: 520px;' : '';
  const board = table === 'map' ? '' : ' width: 100cqw;';
  const map = table === 'map' ? '\n    <div class="map" data-bs-scrolls="x">The whole valley</div>' : '';
  return {
    'src/ui/components/GameTable.vue': `<template>
  <div class="board">${map}
    <div class="log" data-testid="game-log"${pans}>
      <table>
        <tr><td>Round 1</td><td>The first player drew a card.</td></tr>
      </table>
    </div>
  </div>
</template>

<style scoped>
.board {${board} }
.map { width: 900px; height: 40px; }
.log { overflow-x: auto; }
table {${width} }
</style>
`,
    'src/ui/uis.ts': PLAYERS_GET_THE_TABLE,
  };
}

export function closedBarGame(options: { boardStarts: readonly string[]; hiddenOnPhones?: boolean; decoys?: number }): Record<string, string> {
  const phones = options.hiddenOnPhones ? '\n@media (max-width: 500px) { .start { display: none; } }' : '';
  const ace = aceGame();
  return {
    ...ace,
    'src/rules/flow.ts': ace['src/rules/flow.ts'].replace("['draw', 'play', 'showAce']", "['draw', 'play']"),
    'tests/browser/smoke.spec.ts': smokeSpec(['draw', 'play'], undefined, { steps: 20 }),
    'src/ui/App.vue': `<script setup lang="ts">
import { GameShell, definePlayerPreferences } from 'boardsmith/ui';
import uis from './uis.js';

const preferences = definePlayerPreferences('dev-game', {});
</script>

<template>
  <GameShell :uis="uis" :preferences="preferences" action-bar-starts-collapsed />
</template>
`,
    'src/ui/components/GameTable.vue': `<script setup lang="ts">
import { computed } from 'vue';
import type { TableBoardProps } from 'boardsmith/ui';

const props = defineProps<TableBoardProps>();
const starts = computed(() => (props.isMyTurn ? props.availableActions.filter((name) => ${JSON.stringify(options.boardStarts)}.includes(name)) : []));
</script>

<template>
  <div class="board">
    <button v-for="n in ${options.decoys ?? 0}" :key="n" type="button">Look at card {{ n }}</button>
    <button v-for="name in starts" :key="name" type="button" class="start" @click="props.actionController.start(name)">Start {{ name }}</button>
  </div>
</template>

<style scoped>
.board { width: 100cqw; box-sizing: border-box; padding: 20px; display: flex; flex-wrap: wrap; gap: 8px; }${phones}
</style>
`,
    'src/ui/uis.ts': PLAYERS_GET_THE_TABLE,
  };
}

// Like MERC's deal (#2067): the card is placed in pixels measured as the deal starts, so the page resized under it leaves it where it was.
export function boardThatDealsInPixels({ barStartsClosed }: { barStartsClosed: boolean }): Record<string, string> {
  const ace = aceGame();
  const app: Record<string, string> = barStartsClosed ? { 'src/ui/App.vue': closedBarGame({ boardStarts: [] })['src/ui/App.vue'] } : {};
  return {
    ...ace,
    ...app,
    'src/rules/actions.ts': ace['src/rules/actions.ts'].replace(
      'game.deck.first(Card)?.putInto((ctx.player as DevGamePlayer).hand);',
      "game.deck.first(Card)?.putInto((ctx.player as DevGamePlayer).hand);\n        game.animate('deal', {});",
    ),
    'src/ui/components/GameTable.vue': `<script setup lang="ts">
import { shallowRef } from 'vue';
import { useAnimationEvents } from 'boardsmith/ui';

const dealt = shallowRef<number>();
useAnimationEvents()?.registerHandler('deal', async (_event, { signal }) => {
  dealt.value = window.innerWidth - 120;
  await new Promise<void>((done) => {
    const timer = setTimeout(done, 1500);
    signal.addEventListener('abort', () => { clearTimeout(timer); done(); }, { once: true });
  });
  dealt.value = undefined;
}, { skip: 'drop' });
</script>

<template>
  <div class="board">
    <div v-if="dealt !== undefined" class="card" :style="{ left: \`\${dealt}px\` }">A card</div>
  </div>
</template>

<style scoped>
.board { position: relative; width: 100cqw; height: 200px; }
.card { position: absolute; top: 20px; width: 80px; height: 110px; }
</style>
`,
    'src/ui/uis.ts': PLAYERS_GET_THE_TABLE,
  };
}
