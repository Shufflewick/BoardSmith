(({ el, text, box, token, ghost, put, g }) => {
  // The rooms lie on a grid. The Square and the Well take four cells each. The last rooms are added as the world grows.
  const wide = {
    grid: { x: 3, y: 28, w: 70, h: 50, gap: 8, columns: 9, rows: 4 }, square: [2, 1], well: [4, 1], added: ([column]) => column > 5, nods: ([column, row]) => row === 3 && column < 6,
    head: 17, name: 15, label: 13, small: 0.8, pawn: 0.95, floor: 96, fire: { x: 34, s: 1.05 }, clock: { x: 76, y: 50, r: 13, digits: 79 }, stand: 121, visit: 30, other: 74, shaft: { x: 119, s: 1 },
    beats: {
      room: { tip: { x: 38, y: 202 }, side: 'above', wrap: 200, mark: { x: 64, y: 210 } },
      walk: { tip: { x: 389, y: 86 }, side: 'above', wrap: 240, mark: { x: 368, y: 99 } },
      grow: { tip: { x: 198, y: 12 }, side: 'right', wrap: 220, mark: { x: 212, y: 11 } },
      log: { tip: { x: 169, y: 177 }, side: 'left', gap: 20, wrap: 125, mark: { x: 175, y: 156 } },
      clock: { tip: { x: 235, y: 122 }, side: 'above', wrap: 200, mark: { x: 235, y: 136 } },
      out: { tip: { x: 169, y: 177 }, side: 'left', gap: 20, wrap: 125, mark: { x: 204, y: 156 } },
      back: { tip: { x: 280, y: 184 }, side: 'below', gap: 20, clear: { x: 167, y: 93, w: 58, h: 16 }, wrap: 330, mark: { x: 292, y: 126 } },
    },
  };
  const narrow = {
    grid: { x: 2, y: 26, w: 54, h: 42, gap: 6, columns: 6, rows: 6 }, square: [0, 2], well: [2, 2], added: ([, row]) => row > 3, nods: ([, row]) => row === 0,
    head: 15, name: 13.3, label: 12.3, small: 0.68, pawn: 0.8, floor: 81, fire: { x: 24, s: 0.85 }, clock: { x: 59, y: 41, r: 10.5, digits: 66 }, stand: 94, visit: 24, other: 57, shaft: { x: 91, s: 0.8 },
    beats: {
      room: { tip: { x: 89, y: 68 }, side: 'below', wrap: 340, mark: { x: 110, y: 32 } },
      walk: { tip: { x: 179, y: 122 }, side: 'above', wrap: 240, mark: { x: 172, y: 135 } },
      grow: { tip: { x: 90, y: 20 }, side: 'below', wrap: 240, mark: { x: 190, y: 11 } },
      log: { tip: { x: 26, y: 205 }, side: 'below', gap: 15, wrap: 230, mark: { x: 16, y: 182 } },
      clock: { tip: { x: 61, y: 151 }, side: 'above', gap: 34, wrap: 230, mark: { x: 61, y: 163 } },
      out: { tip: { x: 26, y: 205 }, side: 'below', gap: 15, wrap: 230, mark: { x: 40, y: 182 } },
      back: { tip: { x: 96, y: 205 }, side: 'below', gap: 15, clear: { x: 10, y: 129, w: 54, h: 16 }, wrap: 230, mark: { x: 108, y: 155 } },
    },
  };
  const SHAPES = ['tree', 'house', 'tree', 'tower', 'tree', 'tree', 'house'];

  function draw({ art, narrow: isNarrow, thing, beat, reset }) {
    const at = isNarrow ? narrow : wide;
    const { grid } = at;
    const lay = (node, begin) => {
      art.append(node);
      return thing(node, begin);
    };
    const corner = ([column, row]) => ({ x: grid.x + column * (grid.w + grid.gap), y: grid.y + row * (grid.h + grid.gap) });
    const big = { w: grid.w * 2 + grid.gap, h: grid.h * 2 + grid.gap };

    // Every other room, stored and still.
    const covers = ([left, top]) => ([column, row]) => column - left >= 0 && column - left < 2 && row - top >= 0 && row - top < 2;
    const cells = Array.from({ length: grid.columns * grid.rows }, (_, i) => [i % grid.columns, Math.floor(i / grid.columns)]).filter((cell) => !covers(at.square)(cell) && !covers(at.well)(cell));
    const rooms = cells.map((cell, i) => {
      const { x, y } = corner(cell);
      const added = at.added(cell);
      if (added) art.append(put(x, y, box(1, 1, grid.w - 2, grid.h - 2, 6, { class: 'ghost' })));
      const inside = g(box(-grid.w / 2, -grid.h / 2, grid.w, grid.h, 6, { class: 'sheet', 'stroke-width': 1.5 }), put(0, at.small * 20, token(SHAPES[i % SHAPES.length], at.small, 'var(--line)')));
      const middle = { x: x + grid.w / 2, y: y + grid.h / 2 };
      return { added, nods: at.nods(cell), y: middle.y, face: lay(inside, { ...middle, ...(added ? { o: 0, s: 0.6 } : {}) }) };
    });
    const old = rooms.filter(({ added }) => !added).length + 2;
    const [before, after] = [old, rooms.length + 2].map((count, i) => lay(text(grid.x, at.head * 0.95, at.head, `The world has ${count} rooms`, 'strong'), { o: 1 - i }));

    // The two rooms a move touches. A black border and a tag show the ones that are loaded.
    const chip = { w: at.label * 4.2, h: at.label * 1.5 };
    const room = (cell, name) => {
      const { x, y } = corner(cell);
      art.append(put(x, y, box(0, 0, big.w, big.h, 7, { class: 'sheet', 'stroke-width': 1.5 }), text(8, at.name + 4, at.name, name, 'strong')));
      return {
        x, y,
        loaded: lay(g(box(0, 0, big.w, big.h, 7, { class: 'ink-line', style: 'stroke-width:5' }), put(big.w - chip.w, 0, box(0, 0, chip.w, chip.h, 4, { class: 'inked' }), text(chip.w / 2, chip.h * 0.5 + at.label * 0.35, at.label, 'Loaded', 'strong reverse', 'middle'))), { x, y, o: 0 }),
      };
    };
    const square = room(at.square, 'Square');
    const well = room(at.well, 'Well');
    const line = (d) => el('path', { class: 'ink-line', d, style: 'stroke-width:2' });
    const piece = (d, fill) => el('path', { class: 'piece', d, 'stroke-width': 2, style: `fill:${fill}` });
    lay(g(piece('M-14 0V-15H14V0Z', 'var(--wood)'), line('M-11 -15V-34M11 -15V-34'), piece('M-18 -33L0 -46L18 -33Z', 'var(--wood)')), { x: well.x + at.shaft.x, y: well.y + at.floor, s: at.shaft.s });

    const hearth = { x: square.x + at.fire.x, y: square.y + at.floor, s: at.fire.s };
    const flame = lay(g(piece('M0 -10C-17 -10 -17 -25 -8 -33C-7 -28 -4 -28 -3 -31C-2 -38 2 -43 6 -47C5 -38 16 -32 15 -21C14 -13 8 -10 0 -10Z', 'var(--red)')), { ...hearth, o: 0, s: 0.3 });
    const log = lay(g(box(-14, -15, 28, 9, 4, { class: 'piece', 'stroke-width': 2, style: 'fill:var(--wood)' })), { ...hearth, x: square.x + at.stand, o: 0 });
    lay(g(...[-15, -5, 5, 15].map((x) => el('circle', { class: 'piece', cx: x, cy: -5, r: 5, 'stroke-width': 2, style: 'fill:var(--card)' }))), hearth);

    const { clock } = at;
    const dial = { x: square.x + clock.x, y: square.y + clock.y };
    const hand = g(line(`M0 0V${-clock.r * 0.68}`));
    const digits = ['0:30', '0:20', '0:10', '0:00'].map((words) => text(0, clock.digits - clock.y, at.label, words, 'strong', 'middle'));
    const timer = lay(g(el('circle', { r: clock.r, class: 'sheet', 'stroke-width': 2 }), hand, ...digits), { ...dial, o: 0 });
    const turn = thing(hand);
    const times = digits.map((one, i) => thing(one, { o: i === 0 ? 1 : 0 }));

    const pawn = (seat, x) => {
      const [away, face] = [g(ghost('pawn', at.pawn)), g(token('pawn', at.pawn, `var(--seat-${seat})`))];
      return { whole: lay(g(away, face), { x, y: square.y + at.floor }), online: thing(face), offline: thing(away, { o: 0 }) };
    };
    const second = pawn(2, well.x + at.other);
    const first = pawn(1, square.x + at.stand);

    const load = (go, o, ...some) => go.together(...some.map(({ loaded }) => () => go.move(loaded, 200, { o }, 'even')));
    const walk = (go, x) => {
      load(go, 1, square, well);
      go.wait(150);
      go.move(first.whole, 700, { x });
      go.wait(200);
      load(go, 0, square, well);
    };
    const sign = (go, { online, offline }, on) => go.together(() => go.move(online, 300, { o: on }, 'even'), () => go.move(offline, 300, { o: 1 - on }, 'even'));
    const hop = (go, one, y) => { go.move(one, 200, { y: y - 6 }, 'lift'); go.move(one, 240, { y }, 'land'); };
    const say = (name, words, action) => {
      const { tip, ...look } = at.beats[name];
      beat(tip, words, action, look);
    };

    say('room', 'Each room of the world is stored on its own.', (go) => go.stagger(120, ...rooms.filter(({ nods }) => nods).map(({ face, y }) => () => hop(go, face, y))));
    say('walk', 'Walking here loads only the two rooms it touches.', (go) => walk(go, well.x + at.visit));
    say('grow', 'The world can grow without a move getting slower.', (go) => {
      go.together(() => go.stagger(50, ...rooms.filter(({ added }) => added).map(({ face }) => () => go.move(face, 250, { o: 1, s: 1 }, 'land'))), () => { go.cut(before, { o: 0 }); go.cut(after, { o: 1 }); });
      walk(go, square.x + at.stand);
    });
    say('log', 'This fire burns for 30 seconds on each log.', (go) => {
      go.cut(log, { o: 1 });
      go.move(log, 450, { x: hearth.x });
      go.together(() => go.move(flame, 300, { o: 1, s: hearth.s }, 'land'), () => go.move(timer, 300, { o: 1 }, 'even'));
    });
    say('clock', 'This clock runs on when nobody is online.', (go) => {
      go.together(...[first, second].map((one) => () => sign(go, one, 0)));
      go.together(() => go.move(turn, 1500, { r: 360 }, 'even'), () => [1, 2, 3].forEach((i) => { go.wait(500); go.cut(times[i - 1], { o: 0 }); go.cut(times[i], { o: 1 }); }));
    });
    say('out', 'This fire goes out on its own when the time is up.', (go) => {
      load(go, 1, square);
      go.wait(150);
      go.together(...[flame, log].map((one) => () => go.move(one, 450, { o: 0, s: 0.3 }, 'lift')), () => go.move(timer, 300, { o: 0 }, 'even'));
      go.wait(200);
      load(go, 0, square);
    });
    say('back', 'Seat\u00a01 comes back and finds the fire out.', (go) => { sign(go, first, 1); hop(go, first.whole, square.y + at.floor); });

    reset((go) => go.together(
      () => sign(go, second, 1),
      () => go.cut(turn, { r: 0 }),
      () => { go.cut(times[3], { o: 0 }); go.cut(times[0], { o: 1 }); },
      () => { go.cut(after, { o: 0 }); go.cut(before, { o: 1 }); },
      () => go.cut(log, { x: square.x + at.stand, s: hearth.s }),
      ...rooms.filter(({ added }) => added).map(({ face }) => () => go.move(face, 250, { o: 0, s: 0.6 }, 'lift')),
    ));
  }

  bsm.film(document.querySelector('[data-film="a-world-that-never-stops"]'), { sizes: { wide: [700, 254], narrow: [358, 310] }, draw });
})(bsm);
