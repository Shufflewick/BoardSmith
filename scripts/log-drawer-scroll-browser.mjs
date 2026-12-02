#!/usr/bin/env node
import { assert, check, onFreshPage, runBrowserRegression, summarise, waitForAction, waitUntil } from './browser-harness.mjs';

const LINES = 40;

const LONG_WORD = 'readTheInterestingTidbitsScreenAloudToEveryoneInTheTavernTonight';

const RULES = `import { Game, Player, Space } from 'boardsmith';
import type { GameElement, GameOptions } from 'boardsmith';
import type { GameDefinition } from 'boardsmith/session';
import { worldAction } from 'boardsmith/world';

class Room extends Space<Tavern> {}

export class Tavern extends Game<Tavern, Player> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Room]);
  }
}

const ROOM = 'room';

const chatter = worldAction<Tavern>('chatter')
  .prompt('Chatter')
  .needs(() => [ROOM])
  .execute((_args, ctx) => {
    ctx.world.emit(ROOM, {}, 'You ${LONG_WORD}.');
    for (let i = 1; i <= ${LINES}; i++) ctx.world.emit(ROOM, { line: i }, \`Line \${i} of the chatter.\`);
  });

export const gameDefinition: GameDefinition = {
  gameClass: Tavern,
  gameType: 'log-drawer-tavern',
  displayName: 'Log Drawer Tavern',
  world: {
    maxPlayers: 2,
    genesis: (game) => ({ [ROOM]: (game as Tavern).create(Room, 'room') as GameElement }),
    view: () => [ROOM],
    actions: [chatter, worldAction('leave').needs(() => []).execute(() => {})],
    vacate: 'leave',
  },
};
`;

const BOARD = `import { defineComponent, h } from 'vue';

export default defineComponent({
  name: 'TavernBoard',
  setup() {
    return () => h('div', { class: 'tavern-board' }, 'the tavern');
  },
});
`;

function newestLine(surface) {
  return surface.locator('[data-testid="bs-log"] .messages-container').evaluate((log) => {
    const lines = log.querySelectorAll('[data-testid="bs-log-line"]');
    const last = lines[lines.length - 1];
    if (!last) return { lines: 0, text: null, hidden: [] };
    const line = last.getBoundingClientRect();
    const inside = (box) => line.top >= box.top - 1 && line.bottom <= box.bottom + 1;
    const hidden = [];
    if (!inside(log.getBoundingClientRect())) hidden.push('the log');
    if (!inside(log.closest('.side-scroll').getBoundingClientRect())) hidden.push('the drawer');
    if (!inside({ top: 0, bottom: window.innerHeight })) hidden.push('the viewport');
    return { lines: lines.length, text: last.textContent, hidden };
  });
}

const SCENES = [
  { width: 390, height: 600, colorScheme: 'light' },
  { width: 390, height: 600, colorScheme: 'dark' },
  { width: 1440, height: 900, colorScheme: 'light' },
];

await runBrowserRegression(
  {
    script: 'log-drawer-scroll-browser.mjs',
    engines: ['chromium', 'webkit'],
    fixture: {
      slug: 'log-drawer-tavern',
      displayName: 'Log Drawer Tavern',
      gameClass: 'Tavern',
      rules: RULES,
      boardFile: 'TavernBoard',
      board: BOARD,
    },
  },
  async ({ launch, hostUrl }) => {
    const browser = await launch();
    try {
      for (const { width, height, colorScheme } of SCENES) {
        const viewport = { width, height };
        await onFreshPage(browser, hostUrl, { viewport, colorScheme }, (page) => waitForAction(page, 'chatter'), async (page, surface) => {
          const before = await surface.locator('[data-testid="bs-log-line"]').count();
          await surface.locator('[data-bs-action="chatter"]').click();
          await waitUntil(() => surface.locator('[data-testid="bs-log-line"]').count(), (n) => n >= before + LINES + 1);
          const phone = width < 640;
          if (phone) await surface.locator('.mobile-strip__toggle').click();
          const seen = await newestLine(surface);
          await check(`the newest log line is in view ${phone ? 'after opening the drawer' : 'in the sidebar'} at ${width}px ${colorScheme}`, async () => {
            assert(seen.text?.includes(`Line ${LINES} of the chatter.`), `the last log line read ${JSON.stringify(seen.text)}`);
            assert(seen.hidden.length === 0, `the newest line is outside ${seen.hidden.join(' and ')}`);
          });
          await check(`a long word wraps inside its log line at ${width}px ${colorScheme}`, async () => {
            const log = await surface.locator('[data-testid="bs-log"] .messages-container').evaluate((el, word) => {
              const line = [...el.querySelectorAll('[data-testid="bs-log-line"]')].find((l) => l.textContent.includes(word));
              const probe = document.createElement('span');
              probe.style.whiteSpace = 'nowrap';
              probe.textContent = word;
              line?.querySelector('.text').append(probe);
              const wordWidth = probe.getBoundingClientRect().width;
              probe.remove();
              return { found: Boolean(line), wordWidth, content: el.scrollWidth, box: el.clientWidth };
            }, LONG_WORD);
            assert(log.found, `no log line holds the long word ${LONG_WORD}, so there is nothing to wrap`);
            assert(log.wordWidth > log.box, `the long word is ${log.wordWidth}px wide in a ${log.box}px log, so it fits without wrapping; lengthen LONG_WORD`);
            assert(log.content <= log.box, `the log scrolls sideways: its content is ${log.content}px wide in a box ${log.box}px wide`);
          });
          if (!phone) {
            await check(`the log's screen-reader status is in the page but takes no space at ${width}px`, async () => {
              const status = surface.locator('[data-testid="bs-log"] .sr-only[role="status"]');
              await surface.locator('[data-testid="bs-log"] .history-copy').click();
              // Text and box in one read, so the status's 2-second reset cannot fall between them.
              const { text, box } = await waitUntil(
                () => status.evaluate((el) => {
                  const { width, height } = el.getBoundingClientRect();
                  return { text: el.textContent.trim(), box: { width, height } };
                }),
                (seen) => seen.text !== '',
              );
              assert(text !== '', 'copying the log never set its screen-reader status, so there was nothing to measure; check that the copy button still announces through the sr-only status');
              assert(box.width <= 1 && box.height <= 1, `the log's screen-reader status "${text}" took ${JSON.stringify(box)}`);
            });
          }
        });
      }
    } finally {
      await browser.close();
    }
    return summarise('in the log drawer in a real browser');
  },
);
