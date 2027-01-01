#!/usr/bin/env node
// A `boardsmith dev` tab that follows whose turn it is keeps its page as the turn passes, so what a board starts for a move, a sound or an animation, plays to its end (#2274).
import { assert, check, runBrowserRegression, summarise, waitUntil } from './browser-harness.mjs';

// Each seat holds a secret, and a move passes the turn: one names itself to the board in an event, the other in no event. A new game starts with a deal, which the board hears of too.
const RULES = `import { defineSchema, events, nextSeat, perSeat, rulesFor, value } from '@boardsmith/engine/stepped';

const schema = defineSchema({ stones: value<number>(), turn: value<number>(), dealt: value<boolean>(), secrets: perSeat(value<string>(), { see: 'owner' }) });
const rules = rulesFor(schema, events<{ type: 'knocked'; by: number } | { type: 'dealt'; by: number }>());

const take = rules.move({ label: 'Take a stone', who: (state) => state.turn }).apply(({ draft, seat, seats, log }) => {
  draft.stones -= 1;
  draft.turn = nextSeat(seat, seats);
  log(\`Only seat \${seat} reads this.\`, { to: [seat] });
});
const knock = rules.move({ label: 'Knock', who: (state) => state.turn }).apply(({ draft, seat, seats, emit }) => {
  emit({ type: 'knocked', by: seat });
  draft.turn = nextSeat(seat, seats);
});

export const game = rules.game({
  name: 'Stones',
  players: { min: 2, max: 2 },
  setup: ({ perSeat: each }) => ({ stones: 15, turn: 1, dealt: false, secrets: each((seat) => \`the secret of seat \${seat}\`) }),
  after: (draft, { emit }) => {
    if (!draft.dealt) emit({ type: 'dealt', by: 0 });
    draft.dealt = true;
  },
  moves: { take, knock },
});
`;

// What the board started and what ended is written on its window, which goes with the page if it is loaded again.
const BOARD = `<script setup lang="ts">
import { useTemplateRef, watch } from 'vue';
import { useSeat } from '@boardsmith/engine/stepped/ui';
import type { game } from '../rules/index.js';

const told: string[] = [];
Object.assign(window, { told });

// A second of a quiet tone, as a WAV file.
function tone(): string {
  const rate = 8000;
  const wav = new DataView(new ArrayBuffer(44 + rate));
  const text = (at: number, letters: string) => [...letters].forEach((letter, i) => wav.setUint8(at + i, letter.charCodeAt(0)));
  text(0, 'RIFF');
  wav.setUint32(4, 36 + rate, true);
  text(8, 'WAVEfmt ');
  wav.setUint32(16, 16, true);
  wav.setUint16(20, 1, true);
  wav.setUint16(22, 1, true);
  wav.setUint32(24, rate, true);
  wav.setUint32(28, rate, true);
  wav.setUint16(32, 1, true);
  wav.setUint16(34, 8, true);
  text(36, 'data');
  wav.setUint32(40, rate, true);
  for (let i = 0; i < rate; i++) wav.setUint8(44 + i, 128 + 8 * Math.sin(i / 3));
  return URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
}
const sound = tone();
const pile = useTemplateRef<HTMLElement>('pile');

const seat = useSeat<typeof game>();
watch(() => seat.view?.data.stones, (_, before) => {
  if (before === undefined) return;
  const playing = new Audio(sound);
  for (const type of ['playing', 'ended']) playing.addEventListener(type, () => told.push('sound ' + type));
  playing.play().catch((error: Error) => told.push('sound refused: ' + error.message));
});
seat.onEvent((event) => {
  told.push('event ' + event.type + ' by ' + event.by);
  // The deal comes with the first view, before the pile is drawn.
  if (event.type !== 'knocked') return;
  const shown = pile.value!.animate([{ opacity: 0 }, { opacity: 1 }], 1000);
  shown.onfinish = () => told.push('animation finished');
  shown.oncancel = () => told.push('animation cut off');
});
</script>

<template>
  <p
    v-if="seat.view !== null"
    ref="pile"
    data-testid="pile"
    :style="{ transition: 'translate 1s', translate: seat.view.data.stones * 10 + 'px' }"
    @transitionend="told.push('transition ended')"
    @transitioncancel="told.push('transition cut off')"
  >
    {{ seat.view.data.stones }} stones, {{ seat.view.data.secrets.mine }}
  </p>
</template>
`;
const UI = `import { defineUi } from '@boardsmith/engine/ui';
import type { game } from '../rules/index.js';
import Board from './Board.vue';

export default defineUi<typeof game>({ board: Board });
`;

const seatMenu = (page) => page.locator('[aria-controls="dev-seat-menu"]');
const tableOf = (page) => page.frameLocator('iframe');
const move = (page, name) => tableOf(page).locator('#bs-actionbar').getByRole('button', { name });
const told = (page) => tableOf(page).locator('body').evaluate(() => window.told.splice(0));

async function onSeat(page, label) {
  const shown = async () => (await seatMenu(page).textContent()).replace('▾', '').trim();
  const seen = await waitUntil(shown, (text) => text === label);
  assert(seen === label, `the seat menu reads ${JSON.stringify(seen)}, not ${JSON.stringify(label)}`);
  await move(page, 'Take a stone').and(tableOf(page).locator(':enabled')).waitFor();
}

// Everything the board told since it was last asked, once all of `wanted` has come.
async function toldAll(page, wanted) {
  const heard = [];
  await waitUntil(async () => heard.push(...(await told(page))), () => wanted.every((one) => heard.includes(one)));
  assert([...heard].sort().join(', ') === [...wanted].sort().join(', '), `the board told ${JSON.stringify(heard)}, not ${JSON.stringify(wanted)}`);
}

await runBrowserRegression({ script: 'stepped-follow-browser.mjs', stepped: { files: { 'src/rules/index.ts': RULES, 'src/ui/Board.vue': BOARD, 'src/ui/index.ts': UI } }, engines: ['chromium', 'webkit', 'firefox'] }, async ({ launch, hostUrl }) => {
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.addInitScript(() => {
      if (window === window.top) return;
      window.addEventListener('message', ({ data }) => {
        if (data.type === 'game_state') window.step = data.view.offers?.step;
      });
    });
    await page.goto(hostUrl);
    await check('a sound and a CSS transition a board starts from its view play to their end as the turn passes', async () => {
      await onSeat(page, 'Following · Seat 1');
      await toldAll(page, ['event dealt by 0']);
      await move(page, 'Take a stone').click();
      await toldAll(page, ['sound playing', 'sound ended', 'transition ended']);
      await onSeat(page, 'Following · Seat 2');
    });
    await check("the page then shows the new seat's view and log, and none of the last seat's", async () => {
      const pile = await tableOf(page).locator('[data-testid="pile"]').textContent();
      assert(pile.trim() === '14 stones, the secret of seat 2', `the board shows ${JSON.stringify(pile.trim())}`);
      const text = await tableOf(page).locator('body').innerText();
      assert(!text.includes('Only seat 1 reads this.'), "seat 2 is shown seat 1's own log line");
    });
    await check("an animation a board starts from a move's event plays to its end as the turn passes, and the event comes once", async () => {
      await move(page, 'Knock').click();
      await toldAll(page, ['event knocked by 2', 'animation finished']);
      await onSeat(page, 'Following · Seat 1');
    });
    await check('the new seat plays from the page it was given, and the turn comes back to the first', async () => {
      await move(page, 'Take a stone').click();
      await onSeat(page, 'Following · Seat 2');
      await move(page, 'Take a stone').click();
      await onSeat(page, 'Following · Seat 1');
      const pile = (await tableOf(page).locator('[data-testid="pile"]').textContent()).trim();
      assert(pile === '12 stones, the secret of seat 1', `the board shows ${JSON.stringify(pile)}`);
      const text = await tableOf(page).locator('body').innerText();
      assert(text.includes('Only seat 1 reads this.') && !text.includes('Only seat 2 reads this.'), "the log is not seat 1's own");
    });
    await check("a move the last seat's page was still sending as the turn passed is not made for the new seat", async () => {
      const made = () => page.getByRole('button', { name: /^Moves \(\d+\)$/ }).textContent();
      assert((await made()) === 'Moves (4)', `the bar reads ${await made()}`);
      await tableOf(page).locator('body').evaluate(() => {
        window.parent.postMessage({ boardsmith: 3, type: 'request', requestId: 'late', viewer: 2, op: 'play', payload: { move: 'knock', picks: {}, step: window.step } }, '*');
      });
      await move(page, 'Take a stone').click();
      await tableOf(page).locator('[data-testid="pile"]').filter({ hasText: '11 stones' }).waitFor();
      await onSeat(page, 'Following · Seat 2');
      assert((await made()) === 'Moves (5)', `one move was made, and the bar reads ${await made()}`);
    });
    await check('a new game begun from another seat than the one to start plays its deal once', async () => {
      await told(page);
      await page.getByRole('button', { name: 'New game' }).click();
      await page.getByRole('button', { name: 'Confirm new game?' }).click();
      await onSeat(page, 'Following · Seat 1');
      await move(page, 'Knock').click();
      await onSeat(page, 'Following · Seat 2');
      const events = (await told(page)).filter((one) => one.startsWith('event'));
      assert(events.join(', ') === 'event dealt by 0, event knocked by 1', `the board told ${JSON.stringify(events)}`);
    });
    await check('a seat chosen by hand loads the page again', async () => {
      await tableOf(page).locator('body').evaluate(() => Object.assign(window, { before: true }));
      await seatMenu(page).click();
      await page.locator('#dev-seat-menu').getByRole('button', { name: /^Seat 1/ }).click();
      const pile = tableOf(page).locator('[data-testid="pile"]');
      await pile.filter({ hasText: 'the secret of seat 1' }).waitFor();
      assert(!(await pile.evaluate(() => 'before' in window)), 'the page is the one from before the seat was chosen');
    });
  } finally {
    await browser.close();
  }
  return summarise("for a boardsmith dev tab that follows whose turn it is");
});
