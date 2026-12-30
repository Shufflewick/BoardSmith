// Plays a page's films as a visitor does, for the browser regressions.
import { assert } from '../../scripts/browser-harness.mjs';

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

export const read = (page) => page.evaluate(readFilms);
export const readOne = async (page) => (await read(page))[0];
export const playing = (films) => films.findIndex((film) => film.playing);
// Presses a film's button, and returns where that leaves the film and the page's clock.
export const press = (page, i = 0) =>
  page.locator('.bsm-play').nth(i).evaluate((button) => {
    button.click();
    return { now: button.closest('.bsm').film.now(), clock: document.timeline.currentTime };
  });
export const line = (page, i = 0) => page.locator('.bsm-scrub').nth(i);
// Chooses a speed on one film, and returns how far that moves the first film's picture.
export const choose = (page, speed, i = 0) =>
  page.locator('.bsm-speeds').nth(i).locator(`[value="${speed}"]`).evaluate((radio) => {
    const { film } = document.querySelector('.bsm');
    const before = film.now();
    radio.click();
    return film.now() - before;
  });

// The button, its label, the timeline and the chosen speed agree with the film, whose every part runs at one rate.
export function assertHonest(films) {
  assert(films.filter((film) => film.playing).length <= 1, `${films.filter((film) => film.playing).map(({ name }) => name).join(' and ')} play at once`);
  for (const film of films) {
    const word = film.playing ? 'Pause' : 'Play';
    assert(film.button === word && film.buttonLabel === `${word} ${film.title}`, `${film.name}: its button says "${film.button}" (${film.buttonLabel}) while the film ${film.playing ? 'plays' : 'is stopped'}`);
    assert(film.end === film.still && Math.abs(film.line - Math.min(film.now, film.still)) < 1, `${film.name}: its thumb is at ${film.line} of ${film.end}, and the film at ${film.now} of ${film.still}`);
    assert(film.lineSays === film.words && film.lineLabel.includes(film.title), `${film.name}: its timeline, "${film.lineLabel}", says "${film.lineSays}" during "${film.words}"`);
    assert(film.rates.length === 1 && film.rates[0] === film.speed, `${film.name}: its speed says ${film.speed}, and it runs at ${film.rates.join(' and ')}`);
  }
}

// Where the thumb's centre is when the film is this far along. It stays in the window, since Firefox hears nothing of a test's mouse outside it.
export const spot = (page, share, i) =>
  line(page, i).evaluate((input, at) => {
    const { left, top, width, height } = input.getBoundingClientRect();
    const grip = parseFloat(getComputedStyle(input).getPropertyValue('--grip'));
    return [Math.min(left + grip / 2 + (width - grip) * (at ?? input.value / input.max), innerWidth - 1), top + height / 2];
  }, share);
export const grab = async (page, i) => {
  await page.mouse.move(...(await spot(page, undefined, i)));
  await page.mouse.down();
};
export const dragTo = async (page, share, i) => page.mouse.move(...(await spot(page, share, i)), { steps: 5 });

const squeezed = (text) => text.replace(/\s/g, '');
export function assertStandsAt(film, share) {
  const wanted = share * film.still;
  assert(!film.playing, `the film runs on from ${wanted}`);
  assert(Math.abs(film.now - wanted) <= film.still * 0.012, `the film is at ${film.now}, not ${wanted}`);
  assert(Math.abs(film.line - film.now) < 1 && film.lineSays === film.words, `the thumb is at ${film.line} and says "${film.lineSays}", with the film at ${film.now} on "${film.words}"`);
  assert(film.wordsUp.length === 1 && squeezed(film.wordsUp[0]) === squeezed(film.words), `the callouts up are ${JSON.stringify(film.wordsUp)}, not "${film.words}"`);
}
// Between two reads a film that plays moves on by no more than the page's own clock did.
export function assertCarriedOn(before, after, from = before.now) {
  const [ran, passed] = [after.now - from, after.clock - before.clock];
  assert(after.playing && ran > 0 && ran <= passed + 50, `the film went from ${from} to ${after.now} while ${passed}ms passed, and ${after.playing ? 'plays' : 'is stopped'}`);
}

// The film's clock and the page's are read in the same frame, so the one is an exact share of the other.
export function assertRunsAt(speed, before, after) {
  const [ran, passed] = [after.now - before.now, after.clock - before.clock];
  assert(after.playing && passed > 0 && Math.abs(ran - passed * speed) < 1, `at ${speed} the film runs ${ran}ms while ${passed}ms pass, and ${after.playing ? 'plays' : 'is stopped'}`);
}

export async function assertNoSidewaysScroll(page) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert(wide <= 0, `the page scrolls sideways by ${wide}px`);
}
