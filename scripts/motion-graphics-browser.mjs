#!/usr/bin/env node
// Every film docs/motion/pages.mjs builds: its words are up for the whole of the motion they are about, cover neither it nor what they point at, and are left pointing at something, nothing is cut off or too small to read, its button, timeline and speeds say what it is really doing, and only one film plays at a time, whatever font and control styles a system brings.
import { readFileSync } from 'node:fs';
import { assert, check, runBrowserRegression, summarise, waitUntil } from './browser-harness.mjs';

// The narrowest page that gets the wide picture, where its words are smallest, and a phone.
const WIDEST_NARROW = 711;
const WIDTHS = [WIDEST_NARROW + 1, 390];
const SMALLEST_TEXT = 12;
// What the pages ask for, and fonts that other systems may give them instead: about as wide, wider and narrower.
const OWN_FACE = 'system-ui, sans-serif';
const FACES = ['Arial', 'Verdana', 'Arial Narrow'];
// Controls as a phone's browser draws them before the page's own styles, in a layer so that any of those wins.
const BROWSER_STYLES = `@layer browser {
  input[type="radio"] { box-sizing: border-box; width: 16px; height: 16px; margin: 3px; border: 1px solid #4C4C4C; border-radius: 50%; background: #FFFFFF; }
  input[type="range"] { margin: 2px; border: 1px solid #4C4C4C; border-radius: 4px; }
  input[type="range"]::-webkit-slider-thumb { border: 1px solid #4C4C4C; border-radius: 50%; box-shadow: 0 0 4px #4C4C4C; }
  button { margin: 2px; border-radius: 12px; }
}`;

// Runs in the page: steps through its film and returns what is wrong, each fault once, at the time it is first seen.
function inspectFilm(smallestText) {
  const STEP_MS = 25;
  // A new callout comes up over the old one in this long.
  const SWAP_MS = 150;
  const { film } = document.querySelector('.bsm');
  const art = document.querySelector('.bsm-art');
  const { steps, length } = film.order();
  const beats = steps.filter((step) => step.words);
  const reset = steps.at(-1);
  const faults = new Map();
  const fault = (what, at) => faults.has(what) || faults.set(what, `${what} at ${at}ms`);

  const frame = art.getBoundingClientRect();
  const view = art.viewBox.baseVal;
  const scale = frame.width / view.width;
  const onPage = ({ x, y, w = 0, h = 0 }) => new DOMRect(frame.left + (x - view.x) * scale, frame.top + (y - view.y) * scale, w * scale, h * scale);
  const overlap = (a, b, slack) => a.left < b.right - slack && b.left < a.right - slack && a.top < b.bottom - slack && b.top < a.bottom - slack;
  const within = (inner, margin) => inner.left - margin >= frame.left && inner.top - margin >= frame.top && inner.right + margin <= frame.right && inner.bottom + margin <= frame.bottom;

  const shown = (node) => ({ rect: node.getBoundingClientRect(), opacity: Number(getComputedStyle(node).opacity) });
  const callouts = [...art.querySelectorAll('.bsm-callouts > g')];
  const calloutsUp = () => callouts.map((node, i) => ({ i, box: node.querySelector('rect.blue').getBoundingClientRect(), opacity: shown(node).opacity })).filter(({ opacity }) => opacity > 0.02);
  // Fades nest, so a shape shows only when everything it is in does.
  const visible = (node) => node === art || (shown(node).opacity > 0.02 && visible(node.parentNode));
  const actors = [...new Set(art.getAnimations({ subtree: true }).map((animation) => animation.effect.target))].filter((node) => !node.closest('.bsm-callouts'));
  const moved = (a, b) => ['left', 'top', 'right', 'bottom'].some((side) => Math.abs(a.rect[side] - b.rect[side]) > 0.05) || Math.abs(a.opacity - b.opacity) > 0.005;

  const paintOf = (node) => {
    const { fill, fillOpacity } = getComputedStyle(node);
    return fillOpacity > 0 && !/none|, 0\)$/.test(fill) ? fill : undefined;
  };
  const inSight = (node) => paintOf(node) !== undefined && node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const squeezed = (words) => words.replace(/\s/g, '');
  function inspectLook(callout, words) {
    const [texts, pointer] = [[...callout.querySelectorAll('text')], callout.querySelector('path.blue')];
    return squeezed(callout.textContent) === squeezed(words) && texts.every((row) => inSight(row) && paintOf(row) !== blue) && inSight(pointer) && paintOf(pointer) === blue;
  }
  function inspectWords(up, at) {
    const now = beats.findIndex((beat) => at > beat.from + SWAP_MS && at < beat.to);
    if (now < 0) return;
    if (up.length !== 1 || up[0].i !== now || up[0].opacity < 0.99) return fault(`callout ${now + 1} is not the one that is up`, at);
    if (!within(up[0].box, 0)) fault(`callout ${now + 1} runs off the picture`, at);
    const { words, target, clear = target } = beats[now];
    if ([target, clear].some((area) => overlap(up[0].box, onPage(area), 0))) fault(`callout ${now + 1} covers what it is about`, at);
    if (!inspectLook(callouts[now], words)) fault(`callout ${now + 1} does not show its words and pointer`, at);
  }
  const reading = (at) => beats.findIndex((beat) => at - STEP_MS >= beat.from && at < beat.start);
  function inspectMotion(moving, up, at) {
    if (moving.length > 0 && reading(at) >= 0) fault(`something moves before callout ${reading(at) + 1} has had its second alone`, at);
    for (const { i, box } of up) if (moving.some(({ rect, opacity }) => opacity > 0.02 && overlap(box, rect, 1))) fault(`callout ${i + 1} covers something that is moving`, at);
  }
  // Once a beat's motion is over, its pointer has to be on a drawn thing or a sheet's edge, not on the bare inside of a sheet or the page.
  const [REACH, BESIDE] = [8, 4];
  const ONWARD = { above: [0, 1], below: [0, -1], left: [1, 0], right: [-1, 0] };
  // Where a callout's pointer is drawn to: the middle point of its path.
  function drawnTip(callout) {
    const pointer = callout.querySelector('path.blue');
    const [, x, y] = pointer.getAttribute('d').match(/L(\S+) ([^L]+)L/);
    return new DOMPoint(x, y).matrixTransform(pointer.getScreenCTM());
  }
  const isDrawn = (node) => art.contains(node) && node !== art && !node.closest('.bsm-callouts') && !node.matches('.rule') && visible(node);
  function inspectPointer(at) {
    const now = beats.findIndex((beat) => at >= beat.end && at < beat.to);
    if (now < 0) return;
    const [tip, meant] = [drawnTip(callouts[now]), onPage(beats[now].tip)];
    if (Math.hypot(tip.x - meant.x, tip.y - meant.y) > 1) fault(`callout ${now + 1} does not reach the spot it is meant to point at`, at);
    const [across, down] = ONWARD[beats[now].side].map((way) => way * scale);
    const spots = Array.from({ length: BESIDE + REACH + 1 }, (_, i) => i - BESIDE).flatMap((on) => [-BESIDE, 0, BESIDE].map((off) => ({ x: tip.x + across * on + down * off, y: tip.y + down * on + across * off })));
    const met = spots.map(({ x, y }) => document.elementsFromPoint(x, y).find(isDrawn));
    if (new Set(met).size === 1 && (met[0]?.matches('.sheet') ?? true)) fault(`callout ${now + 1} is left pointing at an empty spot`, at);
  }
  function inspectBorders(at) {
    for (const shape of art.querySelectorAll('.sheet, .ink-line')) {
      const border = shown(shape);
      if (overlap(border.rect, frame, 0) && !within(border.rect, (parseFloat(getComputedStyle(shape).strokeWidth) / 2) * scale)) fault(`a border is cut off by the edge of the picture`, at);
    }
  }

  // At the very start no callout is up yet, so whatever covers a label here covers it for good.
  film.seek(0);
  const paints = [...art.querySelectorAll('rect, path')].filter((shape) => visible(shape) && getComputedStyle(shape).fill !== 'none');
  function inspectLabel(words) {
    const box = words.getBoundingClientRect();
    if (paints.some((shape) => words.compareDocumentPosition(shape) & Node.DOCUMENT_POSITION_FOLLOWING && overlap(box, shape.getBoundingClientRect(), 1))) fault(`"${words.textContent}" is partly covered`, 0);
  }
  // A card's rank sits against its own suit, so what is printed on a piece is not a label.
  const isLabel = (words) => !words.parentNode.querySelector(':scope > .piece');
  function inspectSize(words) {
    const size = parseFloat(getComputedStyle(words).fontSize) * scale;
    if (size < smallestText) fault(`"${words.textContent}" is ${size.toFixed(1)}px, under ${smallestText}px,`, 0);
  }
  const blue = getComputedStyle(art.querySelector('.bsm-callouts .blue')).fill;
  function inspectColour(node) {
    const { fill, stroke } = getComputedStyle(node);
    if (!node.closest('.bsm-callouts, .bsm-marks') && [fill, stroke].includes(blue)) fault('something other than a callout is in the callouts’ blue', 0);
  }
  [...art.querySelectorAll('text')].filter((words) => visible(words) && isLabel(words)).forEach(inspectLabel);
  art.querySelectorAll('text').forEach(inspectSize);
  art.querySelectorAll('*').forEach(inspectColour);
  if (callouts.length !== beats.length) fault(`${callouts.length} callouts for ${beats.length} beats`, 0);
  let before;
  for (let at = 0; at < length; at += STEP_MS) {
    film.seek(at);
    const [now, up] = [actors.map(shown), calloutsUp()];
    if (before && at <= reset.from) inspectMotion(now.filter((actor, i) => moved(actor, before[i])), up, at);
    if (at > SWAP_MS && at < reset.from && !up.some(({ opacity }) => opacity > 0.99)) fault('no words are up', at);
    inspectWords(up, at);
    inspectPointer(at);
    if (at % 500 === 0) inspectBorders(at);
    before = now;
  }
  return [...faults.values()];
}

// Runs in the page: what is wrong with a film's words and its length.
function inspectScript() {
  const [SHORTEST_MS, LONGEST_MS] = [20_000, 31_000];
  const UNSAID = /\bhosts?\b|\b(?:AI|LLMs?|npx?)\b|boardsmith\/|\w\.(?:ts|js|vue|json)\b|\w\(/i;
  // The only ways a film may speak of AI: what a bot is not, and the help that a maker may take or leave.
  const ALLOWED = /not an AI model|With AI help|AI is optional/g;
  const figure = document.querySelector('.bsm');
  const { steps, length } = figure.film.order();
  const faults = steps.filter(({ words }) => words && !/^[“A-Z].*[.?!]”?$/.test(words)).map(({ words }) => `"${words}" is not a full sentence`);
  const [unsaid] = figure.textContent.replaceAll(ALLOWED, '').match(UNSAID) ?? [];
  if (unsaid) faults.push(`"${unsaid}" is not a word for a viewer`);
  if (length < SHORTEST_MS || length > LONGEST_MS) faults.push(`it lasts ${length / 1000}s, not about 20 to 30`);
  return faults;
}

// Runs in the page: what each film shows and whether it really moves from one frame to the next.
async function readFilms() {
  // Each frame is asked for between two others, after a playing film has asked for its own, so that its thumb and words are already set for the frame they are read in.
  const frames = async (count) => {
    for (let i = 0; i < count; i++) await new Promise((done) => setTimeout(() => requestAnimationFrame(done)));
  };
  const figures = [...document.querySelectorAll('.bsm')];
  await frames(2);
  const before = figures.map((figure) => figure.film.now());
  await frames(3);
  const clock = document.timeline.currentTime;
  return figures.map((figure, i) => {
    const [now, { steps, still }] = [figure.film.now(), figure.film.order()];
    const [button, line] = [figure.querySelector('.bsm-play'), figure.querySelector('.bsm-scrub')];
    const up = [...figure.querySelectorAll('.bsm-callouts > g')].filter((callout) => Number(getComputedStyle(callout).opacity) > 0.5);
    return {
      // How far along the timeline the middle of each beat is, away from the moment one callout takes over from another.
      middles: steps.filter((step) => step.words).map(({ from, to }) => (from + to) / 2 / still),
      name: figure.dataset.film, title: figure.querySelector('.bsm-title').textContent, clock, now, still, playing: now !== before[i],
      button: button.textContent, buttonLabel: button.getAttribute('aria-label'),
      line: Number(line.value), end: Number(line.max), lineLabel: line.getAttribute('aria-label'), lineSays: line.getAttribute('aria-valuetext'),
      words: steps.findLast((step) => step.words && step.from <= now).words, wordsUp: up.map((callout) => callout.textContent),
      speed: Number(figure.querySelector('.bsm-speeds :checked')?.value),
      rates: [...new Set(figure.querySelector('.bsm-art').getAnimations({ subtree: true }).map(({ playbackRate }) => playbackRate))],
      drawnFor: figure.querySelector('.bsm-art').dataset.shape, mode: figure.dataset.mode, numbers: figure.querySelectorAll('.bsm-marks > g').length, list: figure.querySelectorAll('.bsm-captions > li').length,
    };
  });
}

const read = (page) => page.evaluate(readFilms);
const readOne = async (page) => (await read(page))[0];
const playing = (films) => films.findIndex((film) => film.playing);
// Presses a film's button, and returns where that leaves the film and the page's clock.
const press = (page, i = 0) =>
  page.locator('.bsm-play').nth(i).evaluate((button) => {
    button.click();
    return { now: button.closest('.bsm').film.now(), clock: document.timeline.currentTime };
  });
const line = (page, i = 0) => page.locator('.bsm-scrub').nth(i);
// Chooses a speed on one film, and returns how far that moves the first film's picture.
const choose = (page, speed, i = 0) =>
  page.locator('.bsm-speeds').nth(i).locator(`[value="${speed}"]`).evaluate((radio) => {
    const { film } = document.querySelector('.bsm');
    const before = film.now();
    radio.click();
    return film.now() - before;
  });

// The button, its label, the timeline and the chosen speed agree with the film, whose every part runs at one rate.
function assertHonest(films) {
  assert(films.filter((film) => film.playing).length <= 1, `${films.filter((film) => film.playing).map(({ name }) => name).join(' and ')} play at once`);
  for (const film of films) {
    const word = film.playing ? 'Pause' : 'Play';
    assert(film.button === word && film.buttonLabel === `${word} ${film.title}`, `${film.name}: its button says "${film.button}" (${film.buttonLabel}) while the film ${film.playing ? 'plays' : 'is stopped'}`);
    assert(film.end === film.still && Math.abs(film.line - Math.min(film.now, film.still)) < 1, `${film.name}: its thumb is at ${film.line} of ${film.end}, and the film at ${film.now} of ${film.still}`);
    assert(film.lineSays === film.words && film.lineLabel.includes(film.title), `${film.name}: its timeline, "${film.lineLabel}", says "${film.lineSays}" during "${film.words}"`);
    assert(film.rates.length === 1 && film.rates[0] === film.speed, `${film.name}: its speed says ${film.speed}, and it runs at ${film.rates.join(' and ')}`);
  }
}

// Where the thumb's centre is when the film is this far along.
const spot = (page, share, i) =>
  line(page, i).evaluate((input, at) => {
    const { left, top, width, height } = input.getBoundingClientRect();
    const grip = parseFloat(getComputedStyle(input).getPropertyValue('--grip'));
    return [left + grip / 2 + (width - grip) * (at ?? input.value / input.max), top + height / 2];
  }, share);
const grab = async (page, i) => {
  await page.mouse.move(...(await spot(page, undefined, i)));
  await page.mouse.down();
};
const dragTo = async (page, share, i) => page.mouse.move(...(await spot(page, share, i)), { steps: 5 });

const squeezed = (text) => text.replace(/\s/g, '');
function assertStandsAt(film, share) {
  const wanted = share * film.still;
  assert(!film.playing, `the film runs on from ${wanted}`);
  assert(Math.abs(film.now - wanted) <= film.still * 0.012, `the film is at ${film.now}, not ${wanted}`);
  assert(Math.abs(film.line - film.now) < 1 && film.lineSays === film.words, `the thumb is at ${film.line} and says "${film.lineSays}", with the film at ${film.now} on "${film.words}"`);
  assert(film.wordsUp.length === 1 && squeezed(film.wordsUp[0]) === squeezed(film.words), `the callouts up are ${JSON.stringify(film.wordsUp)}, not "${film.words}"`);
}
// Between two reads a film that plays moves on by no more than the page's own clock did.
function assertCarriedOn(before, after, from = before.now) {
  const [ran, passed] = [after.now - from, after.clock - before.clock];
  assert(after.playing && ran > 0 && ran <= passed + 50, `the film went from ${from} to ${after.now} while ${passed}ms passed, and ${after.playing ? 'plays' : 'is stopped'}`);
}

// The film's clock and the page's are read in the same frame, so the one is an exact share of the other.
function assertRunsAt(speed, before, after) {
  const [ran, passed] = [after.now - before.now, after.clock - before.clock];
  assert(after.playing && passed > 0 && Math.abs(ran - passed * speed) < 1, `at ${speed} the film runs ${ran}ms while ${passed}ms pass, and ${after.playing ? 'plays' : 'is stopped'}`);
}

async function assertNoSidewaysScroll(page) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert(wide <= 0, `the page scrolls sideways by ${wide}px`);
}

async function checkFilm(page, name) {
  await check(`${name}: plays by itself, and every callout is up for its motion, clear of it and of its target, and whole`, async () => {
    const film = await waitUntil(() => readOne(page), ({ playing: plays }) => plays);
    assert(film.playing, 'it does not start when it is in view');
    assertHonest([film]);
    const faults = [...await page.evaluate(inspectScript), ...await page.evaluate(inspectFilm, SMALLEST_TEXT)];
    assert(faults.length === 0, faults.join('\n        '));
    await assertNoSidewaysScroll(page);
  });
  await check(`${name}: dragging the timeline holds the film under the thumb, and letting go carries on only if it was playing`, async () => {
    const { middles } = await readOne(page);
    await press(page);
    await grab(page);
    for (const share of [middles[1], middles[4], middles[2]]) {
      await dragTo(page, share);
      assertStandsAt(await readOne(page), share);
    }
    const held = await readOne(page);
    await page.mouse.up();
    assertCarriedOn(held, await readOne(page));
    await press(page);
    await grab(page);
    await dragTo(page, middles[3]);
    await page.mouse.up();
    const released = await readOne(page);
    assertStandsAt(released, middles[3]);
    assertHonest([released]);
  });
  await check(`${name}: the far end of the timeline is the finished picture with its last words, not the start of the next round`, async () => {
    await grab(page);
    await dragTo(page, 1.5);
    const end = await readOne(page);
    await page.mouse.up();
    assertStandsAt(end, 1);
  });
  await check(`${name}: a page that changes width keeps a stopped film at the same words, and a finished picture finished`, async () => {
    const { width, height } = page.viewportSize();
    const { middles } = await readOne(page);
    for (const share of [middles[2], 1]) {
      await grab(page);
      await dragTo(page, share);
      await page.mouse.up();
      const { words } = await readOne(page);
      for (const other of [WIDEST_NARROW, ...WIDTHS.filter((one) => one !== width), width]) {
        await page.setViewportSize({ width: other, height });
        const shape = other <= WIDEST_NARROW ? 'narrow' : 'wide';
        const film = await waitUntil(() => readOne(page), ({ drawnFor }) => drawnFor === shape);
        assert(film.drawnFor === shape, `at ${other}px it shows the ${film.drawnFor} picture, not the ${shape} one`);
        assertStandsAt(film, share === 1 ? 1 : film.now / film.still);
        assert(film.words === words, `at ${other}px it goes from "${words}" to "${film.words}"`);
      }
    }
  });
  await check(`${name}: the arrow keys move a second, and pause and play keep the place`, async () => {
    await line(page).focus();
    for (const [key, by] of [['ArrowLeft', -1000], ['ArrowDown', -1000], ['ArrowRight', 1000]]) {
      const from = await readOne(page);
      await page.keyboard.press(key);
      const to = await readOne(page);
      assert(Math.abs(to.now - from.now - by) <= 1, `${key} goes from ${from.now} to ${to.now}`);
    }
    await page.keyboard.press('Home');
    const start = await readOne(page);
    assert(start.now === 0, `Home goes to ${start.now}`);
    // WebKit once jumped ahead by as long as a film had been stopped.
    const resumed = await press(page);
    const plays = await readOne(page);
    assert(resumed.now < 1, `pressing Play takes the film from 0 to ${resumed.now}`);
    assertRunsAt(1, resumed, plays);
    await press(page);
    const paused = await readOne(page);
    assert(paused.now >= plays.now && !paused.playing, `pausing takes the film from ${plays.now} to ${paused.now}`);
    assertHonest([paused]);
  });
}

async function checkFaces(open, name, width) {
  await check(`${name}: starts, and shows all it should, in ${FACES.join(', ')} too`, async () => {
    const found = await Promise.all(FACES.map(async (face) => {
      const page = await open(name, { viewport: { width, height: 900 }, face });
      const faults = await page.evaluate(inspectFilm, SMALLEST_TEXT);
      await page.close();
      return faults.map((fault) => `${face}: ${fault}`);
    }));
    assert(found.flat().length === 0, found.flat().join('\n        '));
  });
}

async function checkTurns(page, names, width) {
  const plays = async (i) => {
    const films = await waitUntil(() => read(page), (seen) => playing(seen) === i);
    assert(playing(films) === i, `it is the turn of ${names[i]}, and ${names[playing(films)] ?? 'none'} plays`);
    assertHonest(films);
  };
  const firstPlays = async () => {
    await page.evaluate(() => scrollTo(0, 0));
    await plays(0);
  };
  await check('all films: as the page scrolls each one plays when it is the one in view, and never two', async () => {
    const depth = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
    for (let y = 0; y < depth; y += 200) {
      await page.evaluate((to) => scrollTo(0, to), y);
      assertHonest(await read(page));
    }
    for (const i of names.keys()) {
      await page.locator('.bsm-art').nth(i).evaluate((art) => art.scrollIntoView({ block: 'start' }));
      await plays(i);
    }
  });
  await check('all films: a paused film keeps the next one waiting only while at least half of it is in view', async () => {
    const leave = (share) => page.locator('.bsm').first().evaluate((figure, left) => {
      const { bottom, height } = figure.getBoundingClientRect();
      scrollBy(0, bottom - height * left);
    }, share);
    await firstPlays();
    await press(page);
    await leave(0.55);
    const waiting = await read(page);
    assert(playing(waiting) === -1, `${names[playing(waiting)]} plays while more than half of ${names[0]} is in view`);
    await leave(0.45);
    await plays(1);
  });
  await check('all films: a film started from its controls, with its picture out of view, gives up its turn once they are gone too', async () => {
    const scrollPast = (part) => page.locator(part).first().evaluate((gone) => scrollBy(0, gone.getBoundingClientRect().bottom));
    await scrollPast('.bsm-art');
    await waitUntil(() => read(page), (films) => playing(films) !== 0);
    await press(page);
    assert(playing(await read(page)) === 0, `pressing Play on ${names[0]} does not start it`);
    await scrollPast('.bsm');
    await plays(1);
  });
  await check('all films: keys that still reach a film out of view leave it where it is, and the one in view plays on', async () => {
    const show = (i) => page.locator('.bsm').nth(i).evaluate((figure) => figure.scrollIntoView({ block: 'start' }));
    for (const [control, key] of [['.bsm-play', 'Space'], ['.bsm-scrub', 'ArrowRight'], ['.bsm-scrub', 'End']]) {
      await page.locator(control).first().focus();
      await show(1);
      const [before] = await waitUntil(() => read(page), (films) => playing(films) === 1);
      await page.keyboard.press(key);
      const films = await read(page);
      assertHonest(films);
      assert(playing(films) === 1 && films[0].now === before.now, `${key} takes ${names[0]} from ${before.now} to ${films[0].now}, and ${names[playing(films)] ?? 'none'} plays`);
    }
  });
  await check('all films: Play or the timeline of another film stops the first where it is', async () => {
    await page.setViewportSize({ width, height: 1300 });
    await firstPlays();
    await press(page, 1);
    const second = await read(page);
    assertHonest(second);
    assert(playing(second) === 1, `pressing Play on ${names[1]} leaves ${names[playing(second)] ?? 'none'} playing`);
    await grab(page, 0);
    const [{ middles }] = second;
    await dragTo(page, middles[2], 0);
    await page.mouse.up();
    const first = await read(page);
    assertHonest(first);
    assertStandsAt(first[0], middles[2]);
    assert(playing(first) === -1, `dragging the timeline of ${names[0]} leaves ${names[playing(first)]} playing`);
  });
}

// Runs in the page: what is wrong with where each film's controls are.
function inspectControls(oneRow) {
  const TOUCH = 44;
  const beside = (one, next) => Math.abs(one.top + one.bottom - next.top - next.bottom) < 2 && next.left > one.right - 1;
  const inRow = (row) => row.every((one, i) => i === 0 || beside(row[i - 1], one));
  const stacked = (timeline, buttons, figure) => inRow(buttons) && timeline.bottom <= buttons[0].top && timeline.width >= figure.clientWidth;
  return [...document.querySelectorAll('.bsm')].flatMap((figure) => {
    const controls = [...figure.querySelectorAll('.bsm-foot :is(input, button)')].map((control) => control.getBoundingClientRect());
    const [timeline, ...buttons] = controls;
    const ink = getComputedStyle(figure).color;
    const edges = (node) => Object.values(node.getBoundingClientRect().toJSON()).join();
    const filled = ({ parentNode: label, nextElementSibling: face }) => edges(face) === edges(label) && getComputedStyle(face).backgroundColor === ink;
    const wanted = {
      'it lacks a button and three speeds after its timeline': buttons.length === 4,
      'a control is too small to touch': controls.every(({ width, height }) => Math.min(width, height) >= TOUCH),
      'the chosen speed, and no other, is not filled from edge to edge': [...figure.querySelectorAll('.bsm-speeds input')].every((radio) => filled(radio) === radio.checked),
      'a control runs off the page': controls.every(({ left, right }) => left >= 0 && right <= innerWidth),
      [`its timeline and buttons are not ${oneRow ? 'on one row' : 'on a row each'}`]: oneRow ? inRow(controls) : stacked(timeline, buttons, figure),
    };
    return Object.keys(wanted).filter((fault) => !wanted[fault]).map((fault) => `${figure.dataset.film}: ${fault}`);
  });
}

async function checkSpeeds(page, width) {
  await check('all films: the timeline, the button and the speeds fit, on one row when there is room', async () => {
    const faults = await page.evaluate(inspectControls, width > WIDEST_NARROW);
    assert(faults.length === 0, faults.join('\n        '));
  });
  await check('all films: a film that has only just started is at its start, not a hair before it', async () => {
    const at = await page.evaluate(() => {
      const figure = document.querySelector('.bsm');
      for (const animation of figure.querySelector('.bsm-art').getAnimations({ subtree: true })) animation.startTime = document.timeline.currentTime + 1e-9;
      return figure.film.now();
    });
    assert(at === 0, `it is at ${at}`);
  });
  await check('all films: a speed chosen on one film runs every film at that rate, from the very place it has reached', async () => {
    const start = await read(page);
    assert(start.every(({ speed }) => speed === 1), 'the films do not start at 1×');
    for (const speed of [0.5, 1.5, 1]) {
      const jump = await choose(page, speed, 1);
      assert(Math.abs(jump) < 1, `choosing ${speed} moves the picture by ${jump}ms`);
      const films = await read(page);
      assertHonest(films);
      assert(films.every((film) => film.speed === speed), `choosing ${speed} on one film leaves the others at ${films.map((film) => film.speed).join(', ')}`);
      assertRunsAt(speed, films[0], await readOne(page));
    }
  });
  await check('all films: a stopped film stays stopped when the arrow keys change the speed, and its timeline drags as before', async () => {
    await press(page);
    const stopped = await readOne(page);
    await page.locator('.bsm-speeds :checked').first().focus();
    await page.keyboard.press('ArrowRight');
    const faster = await read(page);
    assertHonest(faster);
    assert(faster[0].speed === 1.5 && playing(faster) === -1 && faster[0].now === stopped.now, `the film goes from ${stopped.now} at 1 to ${faster[0].now} at ${faster[0].speed}, and ${faster[playing(faster)]?.name ?? 'none'} plays`);
    await grab(page);
    await dragTo(page, stopped.middles[2]);
    await page.mouse.up();
    assertStandsAt(await readOne(page), stopped.middles[2]);
    await press(page);
    assertRunsAt(1.5, await readOne(page), await readOne(page));
  });
  await check('all films: the controls look the same whatever a browser draws its own like', async () => {
    await press(page);
    const controls = page.locator('.bsm-foot').first();
    const before = await controls.screenshot();
    await page.addStyleTag({ content: BROWSER_STYLES });
    assert(before.equals(await controls.screenshot()), 'styles of the browser’s own show through');
  });
}

async function checkReducedMotion(page) {
  await check('all films: with reduced motion each shows its numbered still until its button or timeline is used, one at a time', async () => {
    const isStill = (film) => film.mode === 'still' && film.now === film.still && film.numbers === film.list && film.list > 1;
    const films = await read(page);
    assertHonest(films);
    assert(films.every((film) => isStill(film) && !film.playing), `not every film shows its still: ${JSON.stringify(films.map(({ name, mode, now }) => [name, mode, now]))}`);
    await choose(page, 0.5);
    assert((await read(page)).every((film) => isStill(film) && film.speed === 0.5), 'choosing a speed does not leave every still as it is');
    await grab(page, 0);
    const [{ middles }] = films;
    await dragTo(page, middles[2], 0);
    await page.mouse.up();
    const scrubbed = await read(page);
    assertStandsAt(scrubbed[0], middles[2]);
    assert(scrubbed[0].mode === 'motion' && scrubbed.slice(1).every(isStill), 'dragging one timeline does not swap only its still for the frame');
    await press(page, 1);
    const played = await read(page);
    assertHonest(played);
    assert(playing(played) === 1 && isStill(played[0]), `pressing Play on the second plays ${played[playing(played)]?.name ?? 'none'}, and the first is in ${played[0].mode}`);
  });
}

async function checkBrokenFilm(page, url, names) {
  await check('all films: one that cannot start leaves the others to play', async () => {
    await page.addInitScript((name) => {
      const { animate } = Element.prototype;
      Element.prototype.animate = function (...given) {
        if (this.closest(`[data-film="${name}"]`)) throw new Error('This film is broken on purpose.');
        return animate.apply(this, given);
      };
    }, names[0]);
    await page.goto(url);
    const started = await page.evaluate(() => [...document.querySelectorAll('.bsm')].filter(({ film }) => film).map(({ dataset }) => dataset.film));
    assert(started.join() === names.slice(1).join(), `only ${started.join(', ') || 'none'} started`);
  });
}

// Only Chromium takes a finger's path, over its own protocol; Playwright can only tap in WebKit.
async function checkFinger(page) {
  const protocol = await page.context().newCDPSession(page);
  const swipe = async ([x, y], [across, down]) => {
    const touch = (type, ...touchPoints) => protocol.send('Input.dispatchTouchEvent', { type, touchPoints });
    await touch('touchStart', { x, y });
    for (let i = 1; i <= 10; i++) {
      await touch('touchMove', { x: x + (across * i) / 10, y: y + (down * i) / 10 });
      await page.evaluate(() => new Promise(requestAnimationFrame));
    }
    await touch('touchEnd');
  };
  await check('a finger drags the timeline along, and a swipe up that begins on it only scrolls the page', async () => {
    await press(page);
    const { middles } = await readOne(page);
    const [[from, y], [to]] = [await spot(page), await spot(page, middles[4])];
    await swipe([from, y], [to - from, 3]);
    const dragged = await readOne(page);
    assertStandsAt(dragged, middles[4]);
    await swipe(await spot(page, 0.2), [4, -200]);
    const scrolled = await waitUntil(() => page.evaluate(() => scrollY), (top) => top > 0);
    assert(scrolled > 0, 'the swipe did not scroll the page');
    const after = await readOne(page);
    assert(after.now === dragged.now, `the swipe moved the film from ${dragged.now} to ${after.now}`);
  });
}

await runBrowserRegression({ script: 'motion-graphics-browser.mjs', motionGraphics: true, engines: ['chromium', 'webkit'] }, async ({ launch, engine, hostUrl }) => {
  const browser = await launch();
  const address = (file) => new URL(`${file}.html`, hostUrl);
  // Opens a page, in another font if one is given, and waits for the first film to play by itself, unless motion is reduced.
  const open = async (file, { face, ...options } = {}) => {
    const page = await browser.newPage(options);
    page.on('pageerror', (error) => check(`${file} runs without an error in ${face ?? 'its own font'}`, () => Promise.reject(error)));
    if (face) await page.setContent(readFileSync(address(file), 'utf8').replaceAll(OWN_FACE, face));
    else await page.goto(address(file).href);
    if (options.reducedMotion !== 'reduce') await waitUntil(() => readOne(page), ({ playing: plays }) => plays);
    return page;
  };
  try {
    const cover = await open('review');
    const names = (await read(cover)).map(({ name }) => name);
    await check(`${FACES.join(', ')} are on this machine to try the films in, and the pages ask for ${OWN_FACE}`, async () => {
      const [asked, ...missing] = await cover.evaluate(([own, ...faces]) => {
        const ruler = document.createElement('canvas').getContext('2d');
        const wide = (face) => (ruler.font = `72px ${face}`) && ruler.measureText('Seat 1').width;
        return [getComputedStyle(document.querySelector('.bsm-art text.strong')).fontFamily === own, ...faces.filter((face) => wide(`${face}, monospace`) === wide('monospace'))];
      }, [OWN_FACE, ...FACES]);
      assert(asked && missing.length === 0, asked ? `install ${missing.join(' and ')}` : 'they ask for another font');
    });
    await cover.close();
    for (const width of WIDTHS) {
      console.log(` ${width}px wide:`);
      for (const name of names) {
        const page = await open(name, { viewport: { width, height: 900 } });
        await checkFilm(page, name);
        await page.close();
        await checkFaces(open, name, width);
      }
      const all = await open('review', { viewport: { width, height: 700 } });
      await checkTurns(all, names, width);
      await all.close();
      const paced = await open('review', { viewport: { width, height: 900 } });
      await checkSpeeds(paced, width);
      await paced.close();
      // A finger's grip is wider than a mouse's, and this page has no room at its sides.
      const framed = await open('thread', { viewport: { width, height: 900 }, hasTouch: true, isMobile: true });
      await check('all films: the page for showing inside another page does not scroll sideways', () => assertNoSidewaysScroll(framed));
      await framed.close();
      const reduced = await open('review', { viewport: { width, height: 2600 }, reducedMotion: 'reduce' });
      await checkReducedMotion(reduced);
      await reduced.close();
    }
    const broken = await browser.newPage();
    await checkBrokenFilm(broken, address('review').href, names);
    await broken.close();
    if (engine === 'chromium') {
      const phone = await open('review', { viewport: { width: 390, height: 900 }, hasTouch: true, isMobile: true });
      await checkFinger(phone);
      await phone.close();
    }
  } finally {
    await browser.close();
  }
  return summarise('for the motion graphics');
});
