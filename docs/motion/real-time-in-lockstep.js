(({ el, text, box, token, put, g }) => {
  const COLOURS = ['var(--seat-1)', 'var(--seat-2)', 'var(--back)'];
  // Where each seat's piece stands, by column and row, and the checksum of the whole board, after each step.
  const STEPS = {
    1: { spots: [[0, 1], [3, 2], [2, 0]], sum: 'A0E3' },
    2: { spots: [[1, 1], [3, 2], [2, 0]], sum: '4F7C' },
    3: { spots: [[1, 1], [3, 1], [2, 0]], sum: 'C81D' },
    4: { spots: [[1, 2], [2, 1], [1, 0]], sum: '9E52' },
  };
  const DRIFTED = { spots: [[1, 1], [2, 2], [2, 0]], sum: '5B09' };
  const LAST = 2;

  const wide = {
    relay: { x: 2, y: 2, w: 696, h: 40, words: 22, lane: 22 }, name: 17, label: 14, sum: 15, piece: 0.9, title: (n) => `Seat ${n}’s browser`,
    page: { y: 92, w: 224, h: 180, gap: 12 }, arena: { x: 12, y: 32, w: 50, h: 37 }, foot: 22,
    beats: {
      runs: { tip: { x: 114, y: 92 }, side: 'above', wrap: 200, mark: { x: 226, y: 92 } },
      relay: { tip: { x: 232, y: 42 }, side: 'below', wrap: 190, mark: { x: 104, y: 22 } },
      same: { tip: { x: 350, y: 92 }, side: 'above', wrap: 290, mark: { x: 436, y: 92 } },
      drift: { tip: { x: 586, y: 92 }, side: 'above', wrap: 220, mark: { x: 474, y: 92 } },
      sum: { tip: { x: 666, y: 240 }, side: 'above', wrap: 180, mark: { x: 622, y: 254 } },
      pause: { tip: { x: 232, y: 42 }, side: 'below', wrap: 190, mark: { x: 134, y: 22 } },
      given: { tip: { x: 474, y: 172 }, side: 'left', wrap: 190, mark: { x: 474, y: 172 } },
      on: { tip: { x: 622, y: 22 }, side: 'left', wrap: 400, mark: { x: 623, y: 22 } },
    },
  };
  const narrow = {
    relay: { x: 2, y: 2, w: 354, h: 56, words: 17, lane: 42 }, name: 13.3, label: 12.2, sum: 12.5, piece: 0.62, title: (n) => `Seat ${n}`,
    page: { y: 94, w: 114, h: 150, gap: 6 }, arena: { x: 7, y: 26, w: 25, h: 32 }, foot: 17,
    beats: {
      runs: { tip: { x: 59, y: 94 }, side: 'above', wrap: 200, mark: { x: 113, y: 94 } },
      relay: { tip: { x: 119, y: 58 }, side: 'below', gap: 56, wrap: 210, mark: { x: 88, y: 17 } },
      same: { tip: { x: 179, y: 94 }, side: 'above', wrap: 290, mark: { x: 206, y: 94 } },
      drift: { tip: { x: 299, y: 94 }, side: 'above', wrap: 240, mark: { x: 246, y: 94 } },
      sum: { tip: { x: 332, y: 218 }, side: 'above', wrap: 180, mark: { x: 318, y: 206 } },
      pause: { tip: { x: 119, y: 58 }, side: 'below', gap: 56, wrap: 230, mark: { x: 114, y: 17 } },
      given: { tip: { x: 242, y: 152 }, side: 'left', wrap: 190, mark: { x: 242, y: 152 } },
      on: { tip: { x: 288, y: 17 }, side: 'left', wrap: 200, mark: { x: 288, y: 17 } },
    },
  };

  function draw({ art, narrow: isNarrow, thing, beat, reset }) {
    const at = isNarrow ? narrow : wide;
    const { relay, page, arena } = at;
    const lay = (node, begin) => {
      art.append(node);
      return thing(node, begin);
    };
    // Several texts in one place, of which one shows at a time.
    const choice = (parent, words, look) => {
      const faces = new Map(words.map((one, i) => [one, look(one, i)]));
      parent.append(...faces.values());
      const shown = new Map(words.map((one, i) => [one, thing(faces.get(one), { o: i === 0 ? 1 : 0 })]));
      return (go, one) => shown.forEach((face, name) => go.cut(face, { o: name === one ? 1 : 0 }));
    };
    const middle = (i) => 2 + i * (page.w + page.gap) + page.w / 2;
    const [over, under] = [relay.lane, page.y];

    art.append(...[0, 1, 2].map((i) => el('path', { class: 'ink-line', d: `M${middle(i)} ${relay.y + relay.h}V${page.y}`, style: 'stroke-width:2' })));
    art.append(put(relay.x, relay.y, box(0, 0, relay.w, relay.h, 8, { class: 'sheet', 'stroke-width': 3 }), text(10, relay.words - relay.y + at.name * 0.36, at.name, 'The relay', 'strong')));
    const status = choice(art, ['Playing', 'Paused'], (words, i) => {
      const [w, h] = [at.label * 4.8, at.label * 1.7];
      return put(relay.x + relay.w - w - 8, relay.words - h / 2, box(0, 0, w, h, 5, { class: i ? 'inked' : 'sheet', 'stroke-width': 2 }), text(w / 2, h / 2 + at.label * 0.36, at.label, words, `strong ${i ? 'reverse' : ''}`, 'middle'));
    });

    const browsers = [0, 1, 2].map((i) => {
      const node = put(middle(i) - page.w / 2, page.y, box(0, 0, page.w, page.h, 8, { class: 'sheet', 'stroke-width': 2 }), text(arena.x, arena.y - at.name * 0.6, at.name, at.title(i + 1), 'strong'));
      art.append(node);
      const right = arena.x + arena.w * 4;
      const step = choice(node, [1, 2, 3, 4], (n) => text(right, arena.y - at.name * 0.6, at.label, `Step ${n}`, 'quiet', 'end'));
      const lattice = [1, 2, 3].map((n) => `M${arena.x + n * arena.w} ${arena.y}v${arena.h * 3}`).join('') + [1, 2].map((n) => `M${arena.x} ${arena.y + n * arena.h}h${arena.w * 4}`).join('');
      node.append(el('path', { class: 'rule', d: lattice }), box(arena.x, arena.y, arena.w * 4, arena.h * 3, 3, { class: 'ink-line', style: 'stroke-width:2' }));

      const foot = arena.y + arena.h * 3 + at.foot;
      node.append(text(arena.x, foot, at.label, 'Checksum', 'quiet'));
      const sum = choice(node, [...Object.values(STEPS), DRIFTED].map(({ sum }) => sum), (words) => text(right - at.sum * 1.5, foot, at.sum, words, 'strong mono', 'middle'));

      const spot = ([column, row]) => ({ x: arena.x + (column + 0.5) * arena.w, y: arena.y + (row + 0.5) * arena.h + at.piece * 20 });
      const pieces = COLOURS.map((colour, seat) => {
        const face = g(token('pawn', at.piece, colour));
        node.append(face);
        return thing(face, spot(STEPS[1].spots[seat]));
      });
      const place = (go, { spots, sum: words }, ms) => {
        go.together(...pieces.map((one, seat) => () => go.move(one, ms, spot(spots[seat]))));
        sum(go, words);
      };
      return { step, place, pieces, spot };
    });

    // The checksum that differs turns black.
    const plate = { w: at.sum * 3, h: at.sum * 1.6 };
    const wrong = lay(g(box(-plate.w / 2, -plate.h / 2, plate.w, plate.h, 4, { class: 'inked' }), text(0, at.sum * 0.36, at.sum, DRIFTED.sum, 'strong mono reverse', 'middle')), {
      x: middle(LAST) - page.w / 2 + arena.x + arena.w * 4 - plate.w / 2, y: page.y + arena.y + arena.h * 3 + at.foot - at.sum * 0.36, o: 0, s: 0.7,
    });

    const [w, h] = isNarrow ? [28, 24] : [34, 28];
    const key = () => g(box(-h / 2, -h / 2, h, h, 5, { class: 'inked' }), el('path', { d: `M${-h * 0.24} 0H${h * 0.22}M${h * 0.02} ${-h * 0.22}L${h * 0.24} 0L${h * 0.02} ${h * 0.22}`, style: 'fill:none;stroke:var(--paper);stroke-width:2.5' }));
    const pressed = lay(key(), { x: middle(0), y: under, o: 0 });
    const passed = [0, 1, 2].map((i) => lay(key(), { x: middle(i), y: over, o: 0 }));
    // A page's whole board, drawn small.
    const states = [0, 1, 2].map((i) => {
      const { spots } = i === LAST ? DRIFTED : STEPS[3];
      const dots = spots.map(([column, row], seat) => el('circle', { cx: (column - 1.5) * w * 0.2, cy: (row - 1) * h * 0.27, r: h * 0.12, style: `fill:${COLOURS[seat]}` }));
      return lay(g(box(-w / 2, -h / 2, w, h, 4, { class: 'sheet', 'stroke-width': 2 }), ...dots), { x: middle(i), y: under, o: 0 });
    });

    const play = (go, n, spare) => go.together(...browsers.map(({ step, place }, i) => () => {
      step(go, n);
      place(go, i === spare ? DRIFTED : STEPS[n], 500);
    }));
    const travel = (go, one, y) => {
      go.move(one, 150, { o: 1 }, 'even');
      go.move(one, 450, { y });
    };
    const fade = (go, one) => go.move(one, 150, { o: 0 }, 'even');
    const say = (name, words, action) => {
      const { tip, ...look } = at.beats[name];
      beat(tip, words, action, look);
    };

    say('runs', 'Each browser runs the whole game itself.', (go) => go.together(...browsers.map(({ pieces, spot }) => () => go.stagger(130, ...pieces.map((one, seat) => () => {
      const { y } = spot(STEPS[1].spots[seat]);
      go.move(one, 200, { y: y - 5 }, 'lift');
      go.move(one, 240, { y }, 'land');
    })))));
    say('relay', 'The relay passes on every input and runs no rules.', (go) => {
      travel(go, pressed, over);
      go.cut(pressed, { o: 0 });
      go.together(...passed.map((one) => () => { travel(go, one, under); fade(go, one); }));
    });
    say('same', 'Every browser runs the same step and gets the same result.', (go) => play(go, 2));
    say('drift', 'This browser drifts and gets a different result.', (go) => play(go, 3, LAST));
    say('sum', 'Its checksum does not match the others.', (go) => { go.cut(wrong, { o: 1 }); go.move(wrong, 350, { s: 1 }, 'land'); });
    say('pause', 'The relay pauses and takes the state most browsers agree on.', (go) => {
      status(go, 'Paused');
      go.together(...states.map((one) => () => travel(go, one, over)));
      go.wait(250);
      go.together(() => go.move(states[0], 400, { x: middle(1) }), () => fade(go, states[LAST]));
    });
    say('given', 'This browser is given that state.', (go) => {
      go.cut(states[1], { o: 0 });
      go.move(states[0], 400, { x: middle(LAST) });
      go.move(states[0], 400, { y: under });
      go.together(() => fade(go, states[0]), () => go.cut(wrong, { o: 0 }), () => browsers[LAST].place(go, STEPS[3], 400));
    });
    say('on', 'Play goes on with all three browsers in step.', (go) => { status(go, 'Playing'); play(go, 4); });

    reset((go) => go.together(
      () => play(go, 1),
      () => go.cut(pressed, { y: under }),
      () => go.cut(wrong, { s: 0.7 }),
      ...passed.map((one) => () => go.cut(one, { y: over })),
      ...states.map((one, i) => () => go.cut(one, { x: middle(i), y: under })),
    ));
  }

  bsm.film(document.querySelector('[data-film="real-time-in-lockstep"]'), { sizes: { wide: [700, 274], narrow: [358, 246] }, draw });
})(bsm);
