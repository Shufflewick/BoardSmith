(({ el, text, box, token, put, g }) => {
  const SEATS = ['var(--seat-1)', 'var(--seat-2)', 'var(--back)'];
  // The table game: three seats take turns to fill a board of three columns and two rows.
  const TURNS = [['house', 0, 0], ['tree', 2, 1], ['tower', 1, 0], ['tree', 0, 1], ['house', 2, 0], ['tree', 1, 1]];
  // The world's players: where each one stands across the panel, on which path, and the side it comes in and goes out by. The first three are there at the start.
  const PLAYERS = [
    { fill: SEATS[0], across: 0.3, path: 0, side: 0 }, { fill: SEATS[1], across: 0.74, path: 1, side: 1 }, { fill: SEATS[2], across: 0.48, path: 1, side: 0 },
    { fill: 'var(--red)', across: 0.6, path: 0, side: 1 }, { fill: 'var(--card)', across: 0.2, path: 1, side: 0 }, { fill: 'var(--wood)', across: 0.84, path: 0, side: 1 },
  ];
  const DAYS = [41, 42, 43, 44];
  // The real-time game: a lap for each of the three players and then the ball, as shares of the arena.
  const LAPS = [
    [[0.14, 0.4], [0.44, 0.62], [0.3, 0.96], [0.09, 0.75]],
    [[0.84, 0.96], [0.62, 0.7], [0.84, 0.4], [0.92, 0.7]],
    [[0.5, 0.34], [0.26, 0.34], [0.52, 0.45], [0.6, 0.94]],
    [[0.32, 0.6], [0.72, 0.86], [0.66, 0.14], [0.36, 0.4]],
  ];
  const LEG = 500;

  const wide = {
    rules: { x: 2, y: 2, w: 696, h: 36, words: 'The rules you write' }, lines: 'M114 38V54M350 38V54M586 38V54', name: 17, label: 14,
    panel: (i) => ({ x: 2 + i * 236, y: 54, w: 224, h: 200 }), counter: { x: 212, y: 23, anchor: 'end' },
    cell: { x: 12, y: 34, w: 62, h: 46, gap: 7 }, piece: 0.95, seat: (k) => ({ x: 52 + k * 60, y: 185 }), pawn: 0.95, over: { w: 150, h: 32, size: 15 },
    house: { x: 40, y: 82 }, trees: [{ x: 112, y: 82 }, { x: 184, y: 82 }], grown: 1.05, path: [134, 186],
    arena: { x: 12, y: 34, w: 200, h: 154 }, runner: 0.9, ball: 8,
    beats: {
      table: { tip: { x: 226, y: 130 }, side: 'right', wrap: 200, mark: { x: 226, y: 104 } },
      ends: { tip: { x: 226, y: 130 }, side: 'right', wrap: 200, mark: { x: 226, y: 137 } },
      world: { tip: { x: 462, y: 130 }, side: 'right', wrap: 200, mark: { x: 462, y: 104 } },
      goes: { tip: { x: 462, y: 130 }, side: 'right', wrap: 200, mark: { x: 462, y: 137 } },
      live: { tip: { x: 474, y: 130 }, side: 'left', wrap: 200, mark: { x: 698, y: 104 } },
      clock: { tip: { x: 670, y: 54 }, side: 'above', wrap: 480, mark: { x: 698, y: 137 } },
      all: { tip: { x: 170, y: 20 }, side: 'right', wrap: 520, mark: { x: 180, y: 20 } },
    },
  };
  const narrow = {
    rules: { x: 2, y: 2, w: 354, h: 30, words: 'Your rules' }, lines: 'M9 32V326M9 98H22M9 212H22M9 326H22', name: 14.4, label: 13,
    panel: (i) => ({ x: 22, y: 46 + i * 114, w: 334, h: 106 }), counter: { x: 10, y: 40, anchor: 'start' },
    cell: { x: 138, y: 10, w: 57, h: 40, gap: 7 }, piece: 0.8, seat: (k) => ({ x: 24 + k * 37, y: 94 }), pawn: 0.68, over: { w: 140, h: 30, size: 14 },
    house: { x: 166, y: 48 }, trees: [{ x: 230, y: 48 }, { x: 294, y: 48 }], grown: 0.92, path: [73, 100],
    arena: { x: 138, y: 9, w: 185, h: 88 }, runner: 0.58, ball: 6,
    beats: {
      table: { tip: { x: 189, y: 152 }, side: 'below', wrap: 230, mark: { x: 21, y: 98 } },
      ends: { tip: { x: 189, y: 152 }, side: 'below', wrap: 250, mark: { x: 21, y: 124 } },
      world: { tip: { x: 189, y: 266 }, side: 'below', wrap: 230, mark: { x: 21, y: 212 } },
      goes: { tip: { x: 189, y: 266 }, side: 'below', wrap: 230, mark: { x: 21, y: 238 } },
      live: { tip: { x: 189, y: 274 }, side: 'above', wrap: 230, mark: { x: 21, y: 326 } },
      clock: { tip: { x: 50, y: 274 }, side: 'above', wrap: 220, mark: { x: 21, y: 352 } },
      all: { tip: { x: 86, y: 17 }, side: 'right', wrap: 238, mark: { x: 104, y: 17 } },
    },
  };

  function draw({ art, narrow: isNarrow, thing, beat, reset }) {
    const at = isNarrow ? narrow : wide;
    const { rules, cell, arena, over } = at;
    art.append(el('path', { class: 'ink-line', d: at.lines, style: 'stroke-width:2' }));
    art.append(put(rules.x, rules.y, box(0, 0, rules.w, rules.h, 7, { class: 'inked' }), text(12, rules.h / 2 + at.name * 0.36, at.name, rules.words, 'strong reverse')));

    const panel = (i, name) => {
      const { x, y, w, h } = at.panel(i);
      const node = put(x, y, box(0, 0, w, h, 8, { class: 'sheet', 'stroke-width': 2 }), text(isNarrow ? 10 : 12, 22, at.name, name, 'strong'));
      art.append(node);
      return { w, lay: (face, begin) => { node.append(face); return thing(face, begin); }, draw: (...faces) => node.append(...faces) };
    };
    // The count beside a panel's name, one face for each thing it says.
    const counter = ({ lay }, says) => {
      const faces = says.map((words, i) => lay(text(at.counter.x, at.counter.y, at.label, words, 'quiet', at.counter.anchor), { o: i === 0 ? 1 : 0 }));
      return (go, shown) => faces.forEach((face, i) => go.cut(face, { o: i === shown ? 1 : 0 }));
    };

    const table = panel(0, 'A table game');
    const turn = counter(table, TURNS.map((_, i) => `Turn ${i + 1}`));
    const spaces = TURNS.map(([, column, row]) => ({ x: cell.x + column * (cell.w + cell.gap), y: cell.y + row * (cell.h + cell.gap) }));
    table.draw(...spaces.map(({ x, y }) => box(x, y, cell.w, cell.h, 5, { class: 'ink-line', style: 'stroke-width:2' })));
    SEATS.forEach((fill, k) => table.draw(put(at.seat(k).x, at.seat(k).y, token('pawn', at.pawn, fill))));
    const marker = table.lay(g(box(-15, 4, 30, 4, 2, { class: 'inked' })), at.seat(0));
    const pieces = TURNS.map(([shape], i) => {
      const { x, y } = at.seat(i % 3);
      const start = { x, y: y - at.pawn * 20, s: 0.3, o: 0 };
      return { start, face: table.lay(g(token(shape, at.piece, SEATS[i % 3])), start), home: { x: spaces[i].x + cell.w / 2, y: spaces[i].y + cell.h - 4, s: 1 } };
    });
    const ending = table.lay(g(box(-over.w / 2, -over.h / 2, over.w, over.h, 6, { class: 'inked' }), text(0, over.size * 0.36, over.size, 'The game is over.', 'strong reverse', 'middle')), { x: cell.x + cell.w * 1.5 + cell.gap, y: cell.y + cell.h + cell.gap / 2, o: 0, s: 0.7 });
    const takeTurn = (go, i) => {
      turn(go, i);
      go.move(marker, 140, at.seat(i % 3));
      go.cut(pieces[i].face, { o: 1 });
      go.move(pieces[i].face, 340, pieces[i].home);
    };
    const clear = (go, some) => go.together(...some.map(({ face, start }) => () => { go.move(face, 200, { o: 0 }, 'even'); go.cut(face, start); }));

    const world = panel(1, 'A world');
    const day = counter(world, DAYS.map((n) => `Day ${n}`));
    world.draw(put(at.house.x, at.house.y, token('house', at.grown, 'var(--wood)')));
    const trees = at.trees.map((spot) => world.lay(g(token('tree', at.grown, 'var(--back)')), { ...spot, s: 0.4 }));
    const players = PLAYERS.map(({ fill, across, path, side }, i) => {
      const [spot, edge] = [{ x: world.w * across, y: at.path[path] }, { x: side ? world.w - 14 : 14, y: at.path[path] }];
      const here = i < 3;
      return { spot, edge, face: world.lay(g(token('pawn', at.pawn, fill)), here ? spot : { ...edge, o: 0 }) };
    });
    const come = (go, { face, spot }) => go.together(() => go.move(face, 200, { o: 1 }, 'even'), () => go.move(face, 650, spot));
    const leave = (go, { face, edge }) => { go.move(face, 500, edge); go.move(face, 150, { o: 0 }, 'even'); };

    const live = panel(2, 'A real-time game');
    const clock = counter(live, [7, 8, 9, 10, 11, 12, 13].map((n) => `0:${String(n).padStart(2, '0')}`));
    live.draw(box(arena.x, arena.y, arena.w, arena.h, 5, { class: 'ink-line', style: 'stroke-width:2' }));
    const ball = el('circle', { class: 'piece', cy: -at.ball, r: at.ball, 'stroke-width': 2, style: 'fill:var(--red)' });
    const movers = LAPS.map((lap, i) => {
      const [first, ...rest] = lap.map(([u, v]) => ({ x: arena.x + arena.w * u, y: arena.y + arena.h * v }));
      return { face: live.lay(g(i === 3 ? ball : token('pawn', at.runner, SEATS[i])), first), legs: [...rest, first] };
    });
    // One lap takes two seconds, and the clock says so.
    const runLap = (go, from) => go.together(
      ...movers.map(({ face, legs }) => () => legs.forEach((spot) => go.move(face, LEG, spot, 'even'))),
      () => [1, 2].forEach((n) => { go.wait(LEG * 2); clock(go, from + n); }),
    );

    const say = (name, words, action) => {
      const { tip, ...look } = at.beats[name];
      beat(tip, words, action, look);
    };
    say('table', 'In a table game, a few seats take turns.', (go) => [0, 1, 2, 3].forEach((i) => takeTurn(go, i)));
    say('ends', 'A table game comes to an end.', (go) => {
      [4, 5].forEach((i) => takeTurn(go, i));
      go.together(() => go.move(ending, 300, { o: 1, s: 1 }, 'land'), () => go.move(marker, 200, { o: 0 }, 'even'));
    });
    say('world', 'In a world, many players come and go.', (go) => go.stagger(300, ...[[come, 3], [leave, 0], [come, 4], [leave, 1], [come, 5]].map(([act, i]) => () => act(go, players[i]))));
    say('goes', 'A world keeps going after its players leave.', (go) => {
      go.stagger(120, ...[4, 5, 2, 3].map((i) => () => leave(go, players[i])));
      go.together(
        ...trees.map((tree) => () => go.move(tree, 1200, { s: 1 }, 'even')),
        () => [1, 2, 3].forEach((n) => { go.wait(400); day(go, n); }),
      );
    });
    say('live', 'In a real-time game, everyone moves at once.', (go) => runLap(go, 0));
    say('clock', 'A real-time game runs on a clock instead of turns.', (go) => runLap(go, 2));
    say('all', 'All three run on your rules and are played in a browser.', (go) => go.together(
      () => {
        go.together(() => clear(go, pieces), () => go.move(ending, 200, { o: 0 }, 'even'), () => { go.cut(marker, at.seat(0)); go.move(marker, 200, { o: 1 }, 'even'); });
        [0, 1, 2].forEach((i) => takeTurn(go, i));
      },
      () => go.stagger(300, ...players.slice(0, 3).map((one) => () => come(go, one))),
      () => runLap(go, 4),
    ));

    reset((go) => go.together(
      () => { clear(go, pieces.slice(0, 3)); turn(go, 0); },
      () => go.move(marker, 200, at.seat(0)),
      () => go.cut(ending, { s: 0.7 }),
      () => { day(go, 0); go.together(...trees.map((tree) => () => go.move(tree, 300, { s: 0.4 }, 'lift'))); },
      () => clock(go, 0),
    ));
  }

  bsm.film(document.querySelector('[data-film="three-kinds-of-game"]'), { sizes: { wide: [700, 256], narrow: [358, 382] }, draw });
})(bsm);
