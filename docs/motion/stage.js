const bsm = (() => {
  const NS = 'http://www.w3.org/2000/svg';
  function el(tag, attributes = {}, ...children) {
    const node = document.createElementNS(NS, tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    node.append(...children);
    return node;
  }
  const g = (...children) => el('g', {}, ...children);
  const put = (x, y, ...children) => el('g', { transform: `translate(${x} ${y})` }, ...children);

  // How wide each character is in the Mac's own font at 15 units, in hundredths of its size. Pictures are laid out by these, and words drawn to fit them, so that a picture is the same in whatever font a system has.
  const byCharacter = (widths) => new Map(Object.entries(widths).flatMap(([width, characters]) => [...characters].map((one) => [one, Number(width)])));
  const WIDTHS = {
    400: byCharacter({
      24: 'ijl', 26: ' \u00a0I', 28: '.,:;/’', 30: '!', 34: 'ft', 36: '()r', 44: '1“”', 46: '-', 50: '?sx', 52: 'Jkvyz', 54: 'ac', 56: '7FLenu', 58: '2Eho',
      60: '5bdgpq', 62: '+034689PST', 64: 'BKRYZ', 66: 'AVX', 70: '&C', 72: 'DHNU', 74: 'G', 76: 'OQw', 86: 'Mm', 90: '%', 96: 'W',
    }),
    600: byCharacter({
      26: ' \u00a0ijl', 28: 'I', 30: '/', 32: '!.,:;’', 38: 'ft', 40: '()r', 46: '-', 48: '1', 50: '“”', 52: '?', 54: 'sxz', 56: 'Jackvy', 58: '7FLe', 60: 'Ehnou',
      62: '2bdgpq', 64: '+35PST', 66: '04689BRZ', 68: 'KVY', 70: 'AX', 72: '&CD', 74: 'GNU', 76: 'HOQ', 80: 'w', 88: 'M', 90: 'm', 98: '%W',
    }),
  };
  // The font spaces small words out a little and draws large ones together, and leans letters into each other as it goes.
  const spacing = (size) => (14.2 - size) * 0.45;
  function widthOf(words, size, weight) {
    const hundredths = [...words].map((character) => {
      const width = WIDTHS[weight].get(character);
      if (width === undefined) throw new Error(`The films have no width for "${character}". Add it to WIDTHS in docs/motion/stage.js, as wide as the Mac's own font draws it.`);
      return width + spacing(size);
    });
    return (hundredths.reduce((sum, width) => sum + width, 0) / 100) * size;
  }
  function text(x, y, size, words, look = '', anchor = 'start') {
    const node = el('text', { x, y, class: look, 'font-size': size, 'text-anchor': anchor }, words);
    if (/serif|mono/.test(look)) return node;
    node.setAttribute('textLength', widthOf(words, size, look.includes('strong') ? 600 : 400));
    node.setAttribute('lengthAdjust', 'spacingAndGlyphs');
    return node;
  }
  const lines = (x, y, size, rows, look, anchor, leading = size * 1.35) => g(...rows.map((row, i) => text(x, y + i * leading, size, row, look, anchor)));
  const box = (x, y, width, height, rx, attributes) => el('rect', { x, y, width, height, rx, ...attributes });

  // Yes and no, drawn around their own centres.
  const tick = (size) => el('path', { class: 'ink-line', d: `M${-size / 2} 0L${-size * 0.14} ${size * 0.4}L${size / 2} ${-size * 0.45}`, style: `stroke-width:${size * 0.21}` });
  const cross = (size) => el('path', { class: 'ink-line', d: `M${-size / 2} ${-size / 2}L${size / 2} ${size / 2}M${size / 2} ${-size / 2}L${-size / 2} ${size / 2}`, style: `stroke-width:${size * 0.25}` });

  const SUITS = {
    hearts: { red: true, d: 'M0 9.5C-3.5 6-10 1.6-10-3.6C-10-7-7.6-9-5-9C-2.8-9-.9-7.8 0-5.6C.9-7.8 2.8-9 5-9C7.6-9 10-7 10-3.6C10 1.6 3.5 6 0 9.5Z' },
    diamonds: { red: true, d: 'M0-10C2-6.2 4.6-2.6 7.6 0C4.6 2.6 2 6.2 0 10C-2 6.2-4.6 2.6-7.6 0C-4.6-2.6-2-6.2 0-10Z' },
    spades: { red: false, d: 'M0-10C3.5-6 9.5-2.4 9.5 2.6C9.5 5.4 7.4 7 5.2 7C3.3 7 1.8 6 .9 4.6C1 7 1.8 8.8 3.4 10H-3.4C-1.8 8.8-1 7-.9 4.6C-1.8 6-3.3 7-5.2 7C-7.4 7-9.5 5.4-9.5 2.6C-9.5-2.4-3.5-6 0-10Z' },
    clubs: { red: false, d: 'M0-9.8A4.6 4.6 0 0 1 4.1-3.1A4.6 4.6 0 1 1 1 4.6C1.1 7 1.9 8.9 3.4 10H-3.4C-1.9 8.9-1.1 7-1 4.6A4.6 4.6 0 1 1-4.1-3.1A4.6 4.6 0 0 1 0-9.8Z' },
  };
  const LETTERS = { h: 'hearts', d: 'diamonds', s: 'spades', c: 'clubs' };
  function suit(letter, x, y, size, fill) {
    const { red, d } = SUITS[LETTERS[letter]];
    return el('path', { d, transform: `translate(${x} ${y}) scale(${size / 20})`, style: `fill:${fill ?? (red ? 'var(--red)' : 'var(--outline)')}` });
  }
  const cardHeight = (w) => w * 1.4;
  // A card is named by rank and suit letter: 'Kh' is the king of hearts. It is drawn around its own centre.
  function card(name, w) {
    const h = cardHeight(w);
    const rank = Math.max(w * 0.42, w < 40 ? 14.1 : 15);
    const colour = SUITS[LETTERS[name[1]]].red ? 'var(--red)' : 'var(--outline)';
    return g(
      box(-w / 2, -h / 2, w, h, w * 0.1, { class: 'piece', 'stroke-width': w > 40 ? 2 : 1.5, style: 'fill:var(--card)' }),
      el('text', { x: -w / 2 + w * 0.11, y: -h / 2 + rank * 0.98, 'font-size': rank, class: 'serif', style: `fill:${colour}` }, name[0]),
      suit(name[1], w * 0.14, h * 0.2, w * 0.52),
    );
  }
  function cardBack(w) {
    const h = cardHeight(w);
    const m = w * 0.12;
    const [a, b] = [w / 2 - m, h / 2 - m];
    return g(
      box(-w / 2, -h / 2, w, h, w * 0.1, { class: 'piece', 'stroke-width': w > 40 ? 2 : 1.5, style: 'fill:var(--back)' }),
      el('path', { d: `M${-a} ${-b}H${a}V${b}H${-a}ZM0 ${-b}L${a} 0L0 ${b}L${-a} 0ZM0 ${-b * 0.45}L${a * 0.45} 0L0 ${b * 0.45}L${-a * 0.45} 0Z`, style: 'fill:none;stroke:var(--card)', 'stroke-width': Math.max(1, w * 0.03), 'stroke-linejoin': 'round' }),
    );
  }
  // Pieces stand on y = 0 and are 40 units tall at size 1.
  const SHAPES = {
    house: 'M0-37L20-21V0H-20V-21L-15-25V-39H-8V-30.6Z',
    tree: 'M0-40L13-25H8L18-9H4V0H-4V-9H-18L-8-25H-13Z',
    tower: 'M-14 0V-20L-17-23V-38H-9.5V-32H-3.7V-38H3.7V-32H9.5V-38H17V-23L14-20V0Z',
    pawn: 'M-6-22C-6-14-13-10-13 0H13C13-10 6-14 6-22A9.5 9.5 0 1 0-6-22Z',
  };
  const token = (shape, size, fill) => el('path', { class: 'piece', d: SHAPES[shape], transform: `scale(${size})`, 'stroke-width': 2 / size, style: `fill:${fill}` });
  const ghost = (shape, size) => el('path', { class: 'ghost', d: SHAPES[shape], transform: `scale(${size})`, style: `stroke-width:${2 / size};stroke-dasharray:${4 / size} ${5 / size}` });

  // Narrower than this, the wide picture would shrink its smallest words below 12px.
  const NARROW_BELOW = 680;
  // Pacing, in milliseconds. A film says how long its movements take. It never says when words come or go.
  const PACE = { swap: 120, lead: 1000, settle: 400, base: 1000, perWord: 250, finale: 1400, restart: 500 };
  // What the engine says is quoted whole, so words with a quote may be longer than the rest.
  const MOST_WORDS = { written: 14, quoted: 20 };
  const wordCount = (words) => words.trim().split(/\s+/).length;

  const EASE = {
    move: 'cubic-bezier(.45,0,.15,1)',
    lift: 'cubic-bezier(.2,.6,.4,1)',
    fall: 'cubic-bezier(.55,0,.85,.45)',
    land: 'cubic-bezier(.2,.8,.3,1)',
    even: 'linear',
  };
  const TRACKS = {
    translate: { keys: ['x', 'y'], css: (v) => `${v.x}px ${v.y}px` },
    rotate: { keys: ['r'], css: (v) => `${v.r}deg` },
    scale: { keys: ['sx', 'sy'], css: (v) => `${v.sx} ${v.sy}` },
    opacity: { keys: ['o'], css: (v) => String(v.o) },
  };
  const REST = { x: 0, y: 0, r: 0, sx: 1, sy: 1, o: 1 };
  const spread = ({ s, ...rest }) => (s === undefined ? rest : { ...rest, sx: s, sy: s });

  // The timed form of one thing. Films hold only an opaque handle to it, so a time can only come from the running order below.
  class Actor {
    constructor(node, start = {}) {
      this.node = node;
      this.start = { ...REST, ...spread(start) };
      this.tracks = {};
    }
    to(at, ms, goal, ease = 'move') {
      const want = spread(goal);
      for (const [name, { keys }] of Object.entries(TRACKS)) {
        const mine = keys.filter((key) => key in want);
        if (mine.length === 0) continue;
        const track = (this.tracks[name] ??= [{ at: 0, value: this.start, ease: 'even' }]);
        const last = track[track.length - 1];
        if (at < last.at) throw new Error(`Two ${name} moves of one thing overlap: one starts ${last.at - at}ms before the other ends.`);
        const value = { ...last.value };
        for (const key of mine) value[key] = want[key];
        track.push({ at, value: last.value, ease }, { at: at + ms, value, ease: 'even' });
      }
    }
    animate(length) {
      for (const [name, { css }] of Object.entries(TRACKS)) this.node.style[name] = css(this.start);
      return Object.entries(this.tracks).map(([name, track]) => {
        const { css, keys } = TRACKS[name];
        const last = track[track.length - 1];
        if (keys.some((key) => Math.abs(last.value[key] - this.start[key]) > 0.01)) throw new Error(`A ${name} track ends at ${css(last.value)} but starts at ${css(this.start)}, so the loop would jump. Put it back in reset().`);
        const frames = [...track, { at: length, value: last.value, ease: 'even' }];
        return this.node.animate(
          frames.map(({ at, value, ease }) => ({ [name]: css(value), offset: at / length, easing: EASE[ease] })),
          { duration: length, iterations: Infinity, fill: 'both' },
        );
      });
    }
  }

  // The running order. A beat is words and the motion they are about, and the words are up from before the motion starts until after it ends.
  function runningOrder({ art, narrow, width, height }) {
    const actors = [];
    const byHandle = new Map();
    const steps = [];
    const marks = [];
    const callouts = el('g', { class: 'bsm-callouts' });
    let clock = 0;
    let building = false;
    let showing;
    let still;

    const track = (node, start) => {
      const actor = new Actor(node, start);
      actors.push(actor);
      return actor;
    };
    const thing = (node, start) => {
      const handle = Object.freeze({});
      byHandle.set(handle, track(node, start));
      return handle;
    };
    const ready = (kind) => {
      if (building) throw new Error(`${kind}() was called inside another beat. Finish that beat first.`);
      if (still !== undefined) throw new Error(`${kind}() was called after reset(), which must come last.`);
    };

    // Lays out one stretch of motion from the given time and returns when the last of it ends.
    function motion(from, build) {
      let at = from;
      let furthest = from;
      let open = true;
      const step = (ms) => {
        if (!open) throw new Error('This beat has already been laid out. Move things only inside the beat they belong to.');
        at += ms;
        furthest = Math.max(furthest, at);
      };
      const branch = (starts, parts) => {
        const base = at;
        let end = base;
        parts.forEach((part, i) => {
          at = base + starts(i);
          part();
          end = Math.max(end, at);
        });
        at = end;
      };
      const go = {
        move(handle, ms, goal, ease) {
          byHandle.get(handle).to(at, ms, goal, ease);
          step(ms);
        },
        cut: (handle, goal) => go.move(handle, 0, goal),
        wait: (ms) => step(ms),
        together: (...parts) => branch(() => 0, parts),
        stagger: (gap, ...parts) => branch((i) => i * gap, parts),
      };
      building = true;
      build(go);
      building = false;
      open = false;
      if (furthest === from) throw new Error('Nothing moves in this beat. Give it motion, or fold its words into another beat.');
      return furthest;
    }

    // The new callout comes up over the old one, which goes only once the new one is there, so there is always something to read.
    function show(next) {
      next.to(clock, PACE.swap, { o: 1 }, 'even');
      showing?.to(clock + PACE.swap, 0, { o: 0 });
      showing = next;
    }

    // Words about one subject, with `target` on that subject, up from before `action` starts until it has settled. `cue` is a small motion that brings them on, such as a button press, and `clear` is what else the callout must leave in sight.
    function beat(target, words, action, { cue, mark, clear, side = 'above', shift = 0, gap = narrow ? 9 : 10, wrap = narrow ? 210 : 230 } = {}) {
      ready('beat');
      const count = wordCount(words);
      const most = MOST_WORDS[/“.*”/.test(words) ? 'quoted' : 'written'];
      if (count > most) throw new Error(`This callout has ${count} words and may have ${most}: "${words}"`);
      if (cue) {
        if (!showing) throw new Error('The first beat cannot have a cue, because no words are up yet.');
        clock = motion(clock, cue);
      }
      const { x, y, w = 0, h = 0 } = target;
      const tip = { above: { x: x + w / 2, y }, below: { x: x + w / 2, y: y + h }, left: { x, y: y + h / 2 }, right: { x: x + w, y: y + h / 2 } }[side];
      const node = g(callout(words, tip, { side, shift, gap, wrap, narrow, width, height }));
      callouts.append(node);
      marks.push(mark ?? tip);
      const from = clock;
      show(track(node, { o: 0 }));
      const start = from + PACE.lead;
      const end = motion(start, action);
      clock = Math.max(end + PACE.settle, from + PACE.base + PACE.perWord * count);
      steps.push({ words, target, clear, tip, side, from, start, end, to: clock });
    }
    // The last step: hold the finished picture and its words, then put everything back where it began.
    function reset(action) {
      ready('reset');
      if (!showing) throw new Error('A film needs at least one beat before reset().');
      clock += PACE.finale;
      still = clock - 1;
      showing.to(clock, PACE.swap, { o: 0 }, 'even');
      const from = clock;
      clock = motion(from, action) + PACE.restart;
      steps.push({ from, start: from, end: clock - PACE.restart, to: clock });
    }

    function finish() {
      if (still === undefined) throw new Error('A film must end with reset().');
      art.append(numbers(marks, narrow, width), callouts);
      return { actors, steps, still, length: clock };
    }
    return { stage: { art, narrow, thing, beat, reset }, finish };
  }

  // Shortest box that holds the words in as few lines as the width allows.
  function wrapped(words, size, most) {
    const wideness = (row) => widthOf(row, size, 600);
    const fill = (limit) => words.split(' ').reduce((rows, word) => {
      const longer = rows.length > 0 ? `${rows[rows.length - 1]} ${word}` : word;
      if (rows.length > 0 && wideness(longer) <= limit) return [...rows.slice(0, -1), longer];
      return [...rows, word];
    }, []);
    const count = fill(most).length;
    let limit = most;
    while (limit > 40 && fill(limit - 4).length === count) limit -= 4;
    const rows = fill(limit);
    return { rows, wide: Math.max(...rows.map(wideness)) };
  }

  const keep = (value, least, most) => Math.min(Math.max(value, least), most);
  // Where a callout of this size goes so that it lies on the given side of its tip and stays on the picture.
  function besideTip(tip, side, { w, h }, { shift, gap, width, height }) {
    const x = keep(tip.x - w / 2 + shift, 1, width - w - 1);
    const y = keep(tip.y - h / 2 + shift, 1, height - h - 1);
    return { above: { x, y: tip.y - gap - h }, below: { x, y: tip.y + gap }, left: { x: tip.x - gap - w, y }, right: { x: tip.x + gap, y } }[side];
  }
  function tailTo(tip, side, { x, y, w, h }) {
    const half = 7;
    const across = keep(tip.x, x + half + 6, x + w - half - 6);
    const down = keep(tip.y, y + half + 6, y + h - half - 6);
    const upright = (edge) => `M${across - half} ${edge}L${tip.x} ${tip.y}L${across + half} ${edge}Z`;
    const level = (edge) => `M${edge} ${down - half}L${tip.x} ${tip.y}L${edge} ${down + half}Z`;
    return { above: upright(y + h - 1), below: upright(y + 1), left: level(x + w - 1), right: level(x + 1) }[side];
  }

  function callout(words, tip, { side, shift, gap, wrap, narrow, width, height }) {
    const size = narrow ? 16 : 17;
    const pad = narrow ? { x: 11, y: 8 } : { x: 13, y: 9 };
    const leading = size * 1.28;
    const { rows, wide } = wrapped(words, size, wrap);
    const w = wide + pad.x * 2;
    const h = rows.length * leading + pad.y * 2;
    const { x, y } = besideTip(tip, side, { w, h }, { shift, gap, width, height });
    if (x < 0 || y < 0 || x + w > width || y + h > height) throw new Error(`The callout "${words}" does not fit ${side} its target on a ${narrow ? 'narrow' : 'wide'} page. Give it another side or shift it over something idle.`);
    const tail = tailTo(tip, side, { x, y, w, h });
    // The same shape in paper colour goes under it, a little larger, to set it off from the picture it floats over.
    const shape = (look) => [box(x, y, w, h, 7, { class: look }), el('path', { d: tail, class: look })];
    return el('g', { class: 'callout' }, ...shape('halo'), ...shape('blue'), lines(x + pad.x, y + pad.y + size * 0.98, size, rows, 'strong on-blue', 'start', leading));
  }

  // For the still: a number where each callout pointed, matching the list below the picture.
  function numbers(marks, narrow, width) {
    const r = narrow ? 10 : 12;
    const placed = [];
    return el('g', { class: 'bsm-marks' }, ...marks.map(({ x, y }, i) => {
      const spot = { x: keep(x, r + 2, width - r - 2), y: Math.max(y, r + 2) };
      const step = spot.x > width - r * 6 ? -(r * 2 + 3) : r * 2 + 3;
      while (placed.some((other) => Math.hypot(other.x - spot.x, other.y - spot.y) < r * 2 + 2)) spot.x += step;
      placed.push(spot);
      return g(el('circle', { cx: spot.x, cy: spot.y, r, class: 'number' }), text(spot.x, spot.y + r * 0.44, narrow ? 13.3 : 14.5, String(i + 1), 'strong on-blue', 'middle'));
    }));
  }

  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  // How fast every film on the page runs, where 1 is the pace it was made at.
  let speed = 1;

  // Only one film plays at a time: the one most in view, or the topmost when tied. Using a film's button or timeline gives it the turn instead, until less than half of it is on screen, or less than there was then.
  const IN_VIEW = 0.5;
  const turns = (() => {
    const players = new Map();
    let chosen;
    let least;

    // Compared in tenths, so that films a few pixels apart count as tied.
    const tenths = ({ share }) => Math.round(share * 10);
    const mostInView = () => [...players.values()].filter(({ share }) => share >= IN_VIEW).sort((a, b) => tenths(b) - tenths(a) || a.top() - b.top())[0];
    function give() {
      if (chosen?.share < least) chosen = undefined;
      const turn = chosen ?? (calm.matches ? undefined : mostInView());
      players.forEach((player) => player.run(player === turn));
    }
    const watcher = new IntersectionObserver((entries) => {
      for (const { target, intersectionRatio } of entries) players.get(target).share = intersectionRatio;
      give();
    }, { threshold: Array.from({ length: 21 }, (_, i) => i / 20) });
    calm.addEventListener('change', () => {
      chosen = undefined;
      players.forEach((player) => (player.held = false));
      give();
    });

    // Keys still reach the controls of a film that has left the screen, but it may not take the turn from there.
    function choose(player) {
      if (player.share === 0) return false;
      chosen = player;
      least = Math.min(IN_VIEW, player.share);
      return true;
    }

    return {
      join(figure, player) {
        players.set(figure, player);
        watcher.observe(figure);
      },
      press(player) {
        if (!choose(player)) return;
        player.held = player.on;
        give();
      },
      scrub(player, dragged) {
        if (!choose(player)) return false;
        player.held = !player.on;
        player.dragged = dragged;
        give();
        return true;
      },
      release(player) {
        player.dragged = false;
        give();
      },
      hold(player) {
        player.held = true;
        give();
      },
      pace(rate) {
        speed = rate;
        players.forEach((player) => player.pace());
      },
    };
  })();

  const ICONS = { Pause: 'M1 0H4.5V12H1ZM7.5 0H11V12H7.5Z', Play: 'M1.5 0L11.5 6L1.5 12Z' };
  // Room around the picture, so that no border is cut by its edge.
  const MARGIN = 2;

  function film(figure, { sizes, draw }) {
    const art = figure.querySelector('.bsm-art');
    const captions = figure.querySelector('.bsm-captions');
    const scrub = figure.querySelector('.bsm-scrub');
    const button = figure.querySelector('.bsm-play');
    const speeds = figure.querySelectorAll('.bsm-speeds input');
    const title = figure.querySelector('.bsm-title').textContent;
    let animations = [];
    let order;
    let shape;
    let frame;
    let moving = false;
    let press;

    // Rounding can leave an animation that has just started a hair under zero.
    const now = () => Math.max(0, animations[0]?.currentTime ?? 0) % order.length;
    // Start times, not play() and pause(): WebKit loses its place when an animation is moved before its pause() has settled.
    function seek(ms) {
      const began = moving ? document.timeline.currentTime - ms / speed : null;
      for (const animation of animations) {
        animation.playbackRate = speed;
        animation.startTime = began;
        if (!moving) animation.currentTime = ms;
      }
      showTime();
    }
    // The timeline ends on the finished picture. While everything is being put back for the next round, the thumb waits there.
    function showTime() {
      const at = Math.min(now(), order.still);
      scrub.value = at;
      scrub.style.setProperty('--at', at / order.still);
      const { words } = order.steps.findLast((step) => step.words && step.from <= at);
      if (scrub.getAttribute('aria-valuetext') !== words) scrub.setAttribute('aria-valuetext', words);
    }
    function follow() {
      showTime();
      frame = requestAnimationFrame(follow);
    }

    function pace() {
      for (const choice of speeds) choice.checked = Number(choice.value) === speed;
      seek(now());
    }

    function build() {
      animations.forEach((animation) => animation.cancel());
      const [width, height] = sizes[shape];
      art.setAttribute('viewBox', [-MARGIN, -MARGIN, width + MARGIN * 2, height + MARGIN * 2].join(' '));
      art.dataset.shape = shape;
      art.replaceChildren();
      const running = runningOrder({ art, narrow: shape === 'narrow', width, height });
      draw(running.stage);
      order = running.finish();
      scrub.max = order.still;
      captions.replaceChildren(...order.steps.filter(({ words }) => words).map(({ words }) => Object.assign(document.createElement('li'), { textContent: words })));
      animations = order.actors.flatMap((actor) => actor.animate(order.length));
    }

    const player = { held: false, dragged: false, on: false, share: 0, top: () => figure.getBoundingClientRect().top, run, pace };
    // With reduced motion, a film without the turn shows its still.
    const modeFor = (turn) => (calm.matches && !turn ? 'still' : 'motion');
    function showButton() {
      const word = player.on ? 'Pause' : 'Play';
      if (button.textContent === word) return;
      button.setAttribute('aria-label', `${word} ${title}`);
      button.replaceChildren(el('svg', { viewBox: '0 0 12 12', 'aria-hidden': 'true' }, el('path', { d: ICONS[word] })), Object.assign(document.createElement('span'), { textContent: word }));
    }
    // A film that is on stays on while its timeline is dragged, and only waits.
    function run(turn) {
      player.on = turn && !player.held;
      const at = now();
      const wasMoving = moving;
      moving = player.on && !player.dragged;
      const mode = modeFor(turn);
      if (mode !== figure.dataset.mode) {
        figure.dataset.mode = mode;
        seek(mode === 'still' ? order.still : 0);
      } else if (moving !== wasMoving) seek(at);
      cancelAnimationFrame(frame);
      if (moving) follow();
      showButton();
    }

    // Where each beat begins, then the finished picture and the end.
    const bounds = () => [...order.steps.slice(0, -1).map(({ from }) => from), order.still, order.length];
    const fits = () => (figure.clientWidth < NARROW_BELOW ? 'narrow' : 'wide');
    shape = fits();
    build();
    run(false);
    button.addEventListener('click', () => turns.press(player));
    for (const choice of speeds) choice.addEventListener('change', () => turns.pace(Number(choice.value)));

    function scrubTo(at, dragged) {
      if (turns.scrub(player, dragged)) seek(at);
      else showTime();
    }
    scrub.addEventListener('input', () => {
      const at = Number(scrub.value);
      if (!press?.waiting) return scrubTo(at, press !== undefined);
      press.at = at;
      showTime();
    });
    // A finger may only be starting to scroll the page, so a touch waits until it slides along the line or lifts.
    scrub.addEventListener('pointerdown', (down) => {
      if (down.button !== 0 || press) return;
      press = { waiting: down.pointerType === 'touch' };
      if (!press.waiting) scrubTo(Number(scrub.value), true);
      const listening = new AbortController();
      const during = (type, act) => addEventListener(type, (event) => event.pointerId === down.pointerId && act(event), { signal: listening.signal });
      const letGo = () => {
        listening.abort();
        press = undefined;
        turns.release(player);
      };
      during('pointermove', ({ clientX, clientY }) => {
        const [along, across] = [Math.abs(clientX - down.clientX), Math.abs(clientY - down.clientY)];
        if (along > Math.max(3, across)) press.waiting = false;
      });
      during('pointerup', () => {
        const { waiting, at } = press;
        letGo();
        if (waiting && at !== undefined) scrubTo(at, false);
      });
      during('pointercancel', letGo);
    });
    // The range's own step is one millisecond, for smooth dragging.
    scrub.addEventListener('keydown', (event) => {
      const way = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key];
      if (!way || event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      scrubTo(keep(Number(scrub.value) + way * 1000, 0, order.still), false);
    });

    // Redrawing changes the figure's height, so it waits for the frame after the one being measured.
    new ResizeObserver(() => requestAnimationFrame(() => {
      if (fits() === shape) return;
      const [at, was] = [now(), bounds()];
      shape = fits();
      build();
      // A beat may last longer in one shape than in the other, so the film goes on from as far into the same beat.
      const beat = was.findLastIndex((from) => from <= at);
      const [from, to] = bounds().slice(beat);
      seek(from + ((at - was[beat]) * (to - from)) / (was[beat + 1] - was[beat]));
    })).observe(figure);
    turns.join(figure, player);

    figure.film = { order: () => order, now, seek: (ms) => { turns.hold(player); seek(ms); } };
  }

  return { film, el, g, put, text, lines, box, tick, cross, suit, card, cardBack, cardHeight, token, ghost };
})();
