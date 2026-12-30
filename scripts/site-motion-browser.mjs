#!/usr/bin/env node
// Every film on boardsmith.dev, on its own page as Cloudflare serves it: it loads as it comes near, takes no room it did not already hold, breaks no security rule, does what its controls say, and leaves its story where it cannot play.
import { assertHonest, assertNoSidewaysScroll, assertRunsAt, assertStandsAt, choose, dragTo, grab, press, read } from '../docs/motion/drive.mjs';
import { assert, check, runBrowserRegression, summarise, waitUntil } from './browser-harness.mjs';

const PAGES = {
  '': ['write-a-move-once', 'playable-before-its-pretty', 'from-rulebook-to-game', 'three-kinds-of-game'],
  'docs/rules': ['life-of-a-move', 'two-players-at-once', 'hidden-information', 'undo-and-its-limits'],
  'docs/getting-started': ['edit-while-you-play'],
  'docs/ui': ['board-and-panel-in-sync'],
  'docs/testing': ['catching-a-leak'],
  'docs/bots': ['how-a-bot-thinks'],
  'docs/persistent-worlds': ['a-world-that-never-stops'],
  'docs/realtime-games': ['real-time-in-lockstep'],
};
const LOOKS = [{ viewport: { width: 1440, height: 900 }, colorScheme: 'light' }, { viewport: { width: 390, height: 844 }, colorScheme: 'dark', hasTouch: true }];
const FILM = /\/motion\/([a-z-]+)\.js$/;

// Runs in the page: where each film's parts are, and how long the page is.
const layout = () => {
  const box = (node) => { const { left, top, width, height } = node.getBoundingClientRect(); return [left, top + scrollY, width, height].map(Math.round).join(' '); };
  return [document.documentElement.scrollHeight, ...[...document.querySelectorAll('.bsm')].flatMap((figure) => [figure, ...figure.querySelectorAll('.bsm-art, .bsm-scrub, .bsm-play, .bsm-captions')].map(box))].join('\n');
};
const started = (page) => page.evaluate(() => [...document.querySelectorAll('.bsm')].filter(({ film }) => film).map(({ dataset }) => dataset.film));
const show = (page, i) => page.locator('.bsm').nth(i).evaluate((figure) => figure.scrollIntoView({ block: 'center' }));

async function checkPage(open, path, names) {
  const at = `/${path}`;
  const { page, faults, asked, release } = await open(path, { held: true });
  await check(`${at}: holds each film's place before it loads, and loads only its own, each as it comes near`, async () => {
    const before = await page.evaluate(layout);
    await page.evaluate(() => scrollTo(0, 0));
    release();
    for (const [i, name] of names.entries()) {
      const near = await page.locator('.bsm').nth(i).evaluate((figure) => figure.getBoundingClientRect().top < innerHeight * 2);
      assert(near || !asked.includes(name), `${name} loads while it is more than a screen away`);
      await show(page, i);
      const running = await waitUntil(() => started(page), (films) => films.includes(name));
      assert(running.includes(name), `${name} does not start when it is reached`);
    }
    assert([...asked].sort().join() === ['stage', ...names].sort().join(), `it loads ${asked.join(', ')}`);
    await page.evaluate(() => scrollTo(0, 0));
    const after = await page.evaluate(layout);
    assert(after === before, `the page changes shape as its films load, from\n${before}\nto\n${after}`);
    await assertNoSidewaysScroll(page);
  });
  for (const [i, name] of names.entries()) {
    const one = async () => (await read(page))[i];
    await check(`${at}: ${name} plays, pauses, scrubs and changes speed, and is told in words`, async () => {
      await show(page, i);
      // Two may be in view, and then only the upper one plays by itself.
      const films = await waitUntil(() => read(page), (all) => all.some(({ playing }) => playing));
      assert(films.some(({ playing }) => playing), 'nothing plays when it is in view');
      if (!films[i].playing) await press(page, i);
      const film = await one();
      assert(film.playing, 'it does not play');
      const heard = await page.locator('.bsm').nth(i).ariaSnapshot();
      for (const part of [`figure "${film.title}"`, `slider "${film.title} timeline"`, `button "Pause ${film.title}"`, 'radiogroup "Playback speed"', 'radio "1×" [checked]']) assert(heard.includes(part), `a screen reader is not told of ${part}:\n${heard}`);
      const story = await page.locator('.bsm-words').nth(i).textContent();
      assert(story.length > 200 && heard.replace(/\s+/g, ' ').includes(story.slice(0, 40)), `a screen reader is not told the story:\n${heard}`);
      const captions = await page.locator('.bsm').nth(i).evaluate((figure) => [figure.film.order().steps.flatMap(({ words }) => words ?? []).join('\n'), [...figure.querySelectorAll('.bsm-captions > li')].map((caption) => caption.textContent).join('\n')]);
      assert(captions[0] === captions[1], `the list of its steps is not what it says:\n${captions.join('\nand\n')}`);
      await page.locator('.bsm-play').nth(i).click();
      const paused = await one();
      assert(!paused.playing && paused.button === 'Play', 'its button does not pause it');
      await grab(page, i);
      for (const share of [paused.middles[1], paused.middles[3]]) {
        await dragTo(page, share, i);
        assertStandsAt(await one(), share);
      }
      await page.mouse.up();
      assertStandsAt(await one(), paused.middles[3]);
      await press(page, i);
      for (const speed of [0.5, 1.5, 1]) {
        await choose(page, speed, i);
        assertRunsAt(speed, await one(), await one());
      }
      assertHonest(await read(page));
    });
  }
  await check(`${at}: runs without an error, and asks for nothing its security policy blocks`, () => assert(faults.length === 0, faults.join('\n        ')));
  await page.close();
}

async function checkReducedMotion(open, path, names) {
  const { page, release } = await open(path, { held: true, reducedMotion: 'reduce' });
  await check(`/${path}: with reduced motion each film stays a numbered still, in the place held for it, until it is used`, async () => {
    const before = await page.evaluate(layout);
    release();
    for (const i of names.keys()) {
      await show(page, i);
      await waitUntil(() => started(page), (films) => films.includes(names[i]));
    }
    const films = await read(page);
    assertHonest(films);
    for (const film of films) assert(!film.playing && film.mode === 'still' && film.now === film.still && film.numbers === film.list, `${film.name} does not show its still`);
    await page.evaluate(() => scrollTo(0, 0));
    const after = await page.evaluate(layout);
    assert(after === before, `the page changes shape as its films load, from\n${before}\nto\n${after}`);
  });
  await page.close();
}

// A figure a hair narrower than the wide picture needs, as browser zoom can leave one.
async function checkBetweenPixels(open) {
  await check('a picture is drawn for the very width its place is shaped for, whole pixels or not', async () => {
    const { page } = await open('docs/rules');
    await show(page, 0);
    await waitUntil(() => started(page), (films) => films.length > 0);
    for (const [width, shape] of [[679.6, 'narrow'], [680, 'wide']]) {
      const seen = await waitUntil(() => page.evaluate((to) => {
        const figure = [...document.querySelectorAll('.bsm')].find(({ film }) => film);
        figure.style.width = `${to}px`;
        const art = figure.querySelector('.bsm-art');
        const [box, view] = [art.getBoundingClientRect(), art.viewBox.baseVal];
        return { shape: art.dataset.shape, fits: Math.abs(box.width / box.height - view.width / view.height) < 0.01 };
      }, width), (now) => now.shape === shape);
      assert(seen.shape === shape && seen.fits, `at ${width}px the ${seen.shape} picture is drawn, and ${seen.fits ? 'fits' : 'does not fit'} its place`);
    }
    await page.close();
  });
}

// What is on show of each film: its story, or its picture and controls.
const onShow = (page) => page.locator('.bsm').evaluateAll((figures) => figures.map((figure) => ({ name: figure.dataset.film, story: figure.querySelector('.bsm-words').getBoundingClientRect().height > 20, picture: figure.querySelector('.bsm-art').getBoundingClientRect().height > 0, controls: figure.querySelector('.bsm-foot').getBoundingClientRect().height > 0 })));

async function checkStories(open) {
  await check('without scripts, each film is its story, with no picture and no control that does nothing', async () => {
    const { page } = await open('', { javaScriptEnabled: false });
    const wrong = (await onShow(page)).filter(({ story, picture, controls }) => !story || picture || controls);
    assert(wrong.length === 0, JSON.stringify(wrong));
    await page.close();
  });
  for (const lost of ['write-a-move-once', 'stage']) {
    await check(`when ${lost}.js does not arrive, what it was needed for is a story instead`, async () => {
      const { page } = await open('', { lost });
      const names = PAGES[''].filter((name) => lost === 'stage' || name === lost);
      for (const [i, name] of PAGES[''].entries()) {
        await show(page, i);
        const seen = await waitUntil(() => onShow(page), (films) => films[i].story === names.includes(name));
        assert(seen[i].story === names.includes(name) && seen[i].picture !== seen[i].story, `${name}: ${JSON.stringify(seen[i])}`);
      }
      await page.close();
    });
  }
}

await runBrowserRegression({ script: 'site-motion-browser.mjs', site: true, engines: ['chromium', 'webkit', 'firefox'] }, async ({ launch, hostUrl }) => {
  const browser = await launch();
  // Opens a page, holding its films' scripts back until they are released, or losing one of them.
  const opener = (look) => async (path, { held = false, lost, ...options } = {}) => {
    const page = await browser.newPage({ ...look, ...options });
    const [faults, asked] = [[], []];
    page.on('pageerror', (error) => faults.push(error.message));
    page.on('console', (said) => said.type() === 'error' && faults.push(said.text()));
    let release;
    const released = held ? new Promise((done) => (release = done)) : undefined;
    await page.route(FILM, async (route) => {
      const [, name] = FILM.exec(route.request().url());
      asked.push(name);
      await released;
      await (name === lost ? route.abort() : route.continue());
    });
    await page.goto(new URL(path, hostUrl).href, { waitUntil: 'domcontentloaded' });
    return { page, faults, asked, release };
  };
  try {
    await checkStories(opener(LOOKS[0]));
    await checkBetweenPixels(opener(LOOKS[0]));
    for (const look of LOOKS) {
      console.log(` ${look.viewport.width}px wide, ${look.colorScheme}:`);
      const open = opener(look);
      for (const [path, names] of Object.entries(PAGES)) {
        await checkPage(open, path, names);
        await checkReducedMotion(open, path, names);
      }
    }
  } finally {
    await browser.close();
  }
  return summarise('for the motion graphics on boardsmith.dev');
});
