(({ el, text, box, token, tick, put, g }) => {
  // Both paths have three steps of the same size, by hand first.
  const PATHS = [
    { name: 'By hand', steps: ['Write the rules', 'Play it', 'Add a board'] },
    { name: 'With AI help', steps: ['Approve the plan', 'Build it in pieces', 'Playtest it'] },
  ];
  const PIECES = [['house', 'var(--seat-1)'], ['tree', 'var(--seat-2)'], ['tower', 'var(--back)']];
  // Lines on a page, each as its indent and length.
  const RULES = [[0, 0.62], [0.08, 0.7], [0.08, 0.46], [0, 0.3]];
  const PLAN = [[0.1, 0.5], [0.1, 0.4], [0.1, 0.46]];

  const wide = {
    name: 17, label: 13.5,
    start: { x: 2, y: 37, w: 86, h: 170, book: { x: 43, y: 40 }, bookWords: { x: 43, y: 86, anchor: 'middle' }, bulb: { x: 43, y: 122 }, bulbWords: { x: 43, y: 158, anchor: 'middle' } },
    path: (k) => ({ x: 110, y: 2 + k * 128, w: 446, h: 112 }), step: (i) => ({ x: 76 + i * 147, y: 34 }), picture: { w: 128, h: 48 }, caption: 67,
    end: { x: 578, y: 37, w: 120, h: 170, name: { x: 60, y: 24, anchor: 'middle' }, board: { x: 60, y: 38, w: 102, h: 42 }, part: (i) => ({ x: 26, y: 108 + i * 24 }) },
    lines: 'M88 58H110M88 186H110M556 58H578M556 186H578', dot: (k) => ({ y: 58 + k * 128 }), out: ['x', 76, 122], in: ['x', 544, 590],
    beats: {
      start: { tip: { x: 88, y: 122 }, side: 'right', wrap: 200, mark: { x: 88, y: 141 } },
      hand: { tip: { x: 260, y: 114 }, side: 'below', wrap: 240, mark: { x: 260, y: 114 } },
      board: { tip: { x: 480, y: 114 }, side: 'below', wrap: 200, mark: { x: 534, y: 114 } },
      plan: { tip: { x: 186, y: 130 }, side: 'above', shift: 46, wrap: 240, mark: { x: 110, y: 186 } },
      grow: { tip: { x: 406, y: 130 }, side: 'above', wrap: 270, mark: { x: 406, y: 130 } },
      both: { tip: { x: 578, y: 122 }, side: 'left', wrap: 230, mark: { x: 578, y: 122 } },
      choice: { tip: { x: 172, y: 157 }, side: 'below', shift: 70, wrap: 300, mark: { x: 236, y: 146 } },
    },
  };
  const narrow = {
    name: 15, label: 12.8,
    start: { x: 2, y: 2, w: 354, h: 56, book: { x: 34, y: 28 }, bookWords: { x: 60, y: 33, anchor: 'start' }, bulb: { x: 226, y: 28 }, bulbWords: { x: 248, y: 33, anchor: 'start' } },
    path: (k) => ({ x: 2 + k * 182, y: 76, w: 172, h: 222 }), step: (i) => ({ x: 86, y: 30 + i * 64 }), picture: { w: 140, h: 42 }, caption: 56,
    end: { x: 2, y: 316, w: 354, h: 62, name: { x: 12, y: 24, anchor: 'start' }, board: { x: 282, y: 9, w: 124, h: 44 }, part: (i) => ({ x: 20 + i * 66, y: 46 }) },
    lines: 'M88 58V76M270 58V76M88 298V316M270 298V316', dot: (k) => ({ x: 88 + k * 182 }), out: ['y', 46, 88], in: ['y', 286, 328],
    beats: {
      start: { tip: { x: 179, y: 58 }, side: 'below', wrap: 140, mark: { x: 179, y: 58 } },
      hand: { tip: { x: 88, y: 76 }, side: 'above', wrap: 230, mark: { x: 130, y: 76 } },
      board: { tip: { x: 88, y: 298 }, side: 'below', wrap: 250, mark: { x: 146, y: 298 } },
      plan: { tip: { x: 270, y: 76 }, side: 'above', wrap: 230, mark: { x: 312, y: 76 } },
      grow: { tip: { x: 270, y: 298 }, side: 'below', wrap: 280, mark: { x: 326, y: 298 } },
      both: { tip: { x: 179, y: 316 }, side: 'above', wrap: 140, mark: { x: 179, y: 316 } },
      choice: { tip: { x: 240, y: 101 }, side: 'below', shift: 40, wrap: 140, mark: { x: 298, y: 94 } },
    },
  };

  function draw({ art, narrow: isNarrow, thing, beat, reset }) {
    const at = isNarrow ? narrow : wide;
    // What comes up during the film, and how it looks once it is there.
    const later = (parent, node, start, there) => {
      parent.append(node);
      const begin = { ...start, o: 0 };
      const face = thing(node, begin);
      return {
        face, y: start.y,
        show: (go, ms = 260) => go.move(face, ms, { ...there, o: 1 }, 'land'),
        hide: (go) => { go.move(face, 200, { o: 0 }, 'even'); go.cut(face, begin); },
      };
    };
    const each = (act) => (go, ...some) => go.together(...some.map((one) => () => one[act](go)));
    const [showAll, hideAll] = [each('show'), each('hide')];

    // The dots run under the panels, so they are seen only on the lines between them.
    art.append(el('path', { class: 'ink-line', d: at.lines, style: 'stroke-width:2' }));
    const dot = (k, [axis, from, to]) => {
      const node = g(el('circle', { r: 6, class: 'inked' }));
      art.append(node);
      const face = thing(node, { ...at.dot(k), [axis]: from });
      return { run: (go) => go.move(face, 500, { [axis]: to }), back: (go) => go.cut(face, { [axis]: from }) };
    };
    const [out, into] = [at.out, at.in].map((line) => PATHS.map((_, k) => dot(k, line)));

    const panel = ({ x, y, w, h }) => {
      const node = put(x, y, box(0, 0, w, h, 8, { class: 'sheet', 'stroke-width': 2 }));
      art.append(node);
      return node;
    };
    const words = (spot, size, says, look) => text(spot.x, spot.y, size, says, look, spot.anchor);

    const { start } = at;
    const first = panel(start);
    first.append(words(start.bookWords, at.label, 'A rulebook', 'strong'), words(start.bulbWords, at.label, 'or an idea', 'strong'));
    const line = (d) => el('path', { class: 'ink-line', d, style: 'stroke-width:2.5' });
    const book = g(box(-16, -20, 32, 40, 3, { class: 'piece', 'stroke-width': 2, style: 'fill:var(--back)' }), box(-7, -12, 16, 11, 1.5, { class: 'piece', 'stroke-width': 1.5, style: 'fill:var(--card)' }), el('path', { d: 'M-11 -20V20', style: 'stroke:var(--outline);stroke-width:2' }));
    const bulb = g(line('M-5 8C-5 3 -12 1 -12 -7A12 12 0 0 1 12 -7C12 1 5 3 5 8Z'), line('M-4.5 13H4.5M-2.5 18H2.5'));
    first.append(book, bulb);
    const sources = [[book, start.book], [bulb, start.bulb]].map(([node, spot]) => ({ face: thing(node, spot), y: spot.y }));
    const hop = (go, { face, y }) => { go.move(face, 170, { y: y - 5 }, 'lift'); go.move(face, 210, { y }, 'land'); };

    // The pictures a step may hold, each drawn from the middle of its top edge.
    const frame = (parent, { x, y, w, h }) => {
      const node = put(x, y, box(-w / 2, 0, w, h, 5, { class: 'sheet', 'stroke-width': 2 }));
      parent.append(node);
      return node;
    };
    const page = (parent, spot, rows) => {
      const node = frame(parent, spot);
      return rows.map(([indent, length], i) => later(node, g(box(0, -1.75, spot.w * length, 3.5, 1.75, { class: 'inked' })), { x: -spot.w / 2 + 12 + spot.w * indent, y: (spot.h * (i + 1)) / (rows.length + 1), sx: 0.1 }, { sx: 1 }));
    };
    const board = (parent, spot) => {
      const node = frame(parent, spot);
      node.append(el('path', { class: 'rule', d: [-1, 1].map((side) => `M${(side * spot.w) / 6} 1V${spot.h - 1}`).join('') }));
      return PIECES.map(([shape, fill], i) => later(node, g(token(shape, (spot.h - 14) / 40, fill)), { x: ((i - 1) * spot.w) / 3, y: spot.h - 6, s: 0.4 }, { s: 1 }));
    };
    // The table BoardSmith draws: what is shared in the middle, and a hand under it with a ring on each card that may be played.
    const table = (parent, spot) => {
      const node = frame(parent, spot);
      const [w, h] = [12, spot.h * 0.34];
      const plain = (...rest) => g(box(-w / 2, -h / 2, w, h, 2, { class: 'sheet', 'stroke-width': 1.5 }), box(-3, -1, 6, 2, 1, { class: 'inked' }), ...rest);
      const ring = () => box(-w / 2 - 1.5, -h / 2 - 1.5, w + 3, h + 3, 3, { style: 'fill:none;stroke:var(--back);stroke-width:2.5' });
      const [shared, own] = [spot.h * 0.27, spot.h * 0.73];
      const middle = later(node, g(box(-spot.w * 0.4, -h / 2 - 3, spot.w * 0.8, h + 6, 4, { class: 'rule', style: 'stroke-width:1.5' }), ...[-9, 9].map((x) => put(x, 0, plain()))), { x: 0, y: shared });
      const hand = [0, 1, 2, 3].map((i) => later(node, plain(...(i % 2 ? [] : [ring()])), { x: (i - 1.5) * 20, y: own }));
      return { all: [middle, ...hand], press: (go, i) => hop(go, hand[i * 2]) };
    };
    const [byHand, helped] = PATHS.map(({ name, steps }, k) => {
      const node = panel(at.path(k));
      node.append(text(12, 22, at.name, name, 'strong'));
      return steps.map((says, i) => {
        const { x, y } = at.step(i);
        node.append(text(x, y + at.caption, at.label, says, '', 'middle'));
        return { parent: node, spot: { x, y, ...at.picture } };
      });
    });
    const fill = ({ parent, spot }, picture, ...more) => picture(parent, spot, ...more);
    const rules = fill(byHand[0], page, RULES);
    const play = fill(byHand[1], table);
    const added = fill(byHand[2], board);
    const plan = fill(helped[0], page, PLAN);
    const { parent, spot } = helped[0];
    const approved = later(parent, g(tick(24)), { x: spot.x + spot.w * 0.33, y: spot.y + spot.h / 2, s: 0.4 }, { s: 1 });
    const grown = fill(helped[1], board);
    const playtest = fill(helped[2], table);

    const { end } = at;
    const last = panel(end);
    last.append(words(end.name, at.name, 'Your game', 'strong'));
    const finished = board(last, end.board);
    const parts = ['Rules', 'Tests', 'Board'].map((says, i) => {
      const { x, y } = end.part(i);
      last.append(text(x + 12, y, at.label, says));
      return later(last, g(tick(13)), { x, y: y - at.label * 0.36, s: 0.4 }, { s: 1 });
    });

    const inTurn = (go, gap, some) => go.stagger(gap, ...some.map((one) => () => one.show(go)));
    const write = (go) => {
      inTurn(go, 130, rules);
      showAll(go, ...play.all);
      [0, 1].forEach((i) => play.press(go, i));
    };
    const say = (name, says, action) => {
      const { tip, ...look } = at.beats[name];
      beat(tip, says, action, look);
    };
    say('start', 'You start with a rulebook, or only an idea.', (go) => {
      sources.forEach((one) => hop(go, one));
      go.together(...out.map(({ run }) => () => run(go)));
    });
    say('hand', 'By hand, you write the rules and play straight away.', write);
    say('board', 'You add a board when you like.', (go) => inTurn(go, 250, added));
    say('plan', 'With AI help, a plan is drafted for you to approve.', (go) => {
      inTurn(go, 250, plan);
      go.wait(300);
      approved.show(go);
    });
    say('grow', 'The game is built in pieces, and you playtest it along the way.', (go) => {
      grown[0].show(go);
      showAll(go, ...playtest.all);
      playtest.press(go, 0);
      inTurn(go, 300, grown.slice(1));
      playtest.press(go, 1);
    });
    say('both', 'Both paths end at a game with rules, tests and a board.', (go) => {
      go.together(...into.map(({ run }) => () => run(go)));
      go.together(() => inTurn(go, 200, parts), () => inTurn(go, 200, finished));
    });
    say('choice', 'AI is optional. You can make the whole game by hand.', (go) => {
      into[0].back(go);
      hideAll(go, ...rules, ...play.all, ...added);
      write(go);
      inTurn(go, 150, added);
      into[0].run(go);
      go.stagger(80, ...finished.map((one) => () => hop(go, one)));
    });

    reset((go) => go.together(
      () => hideAll(go, ...rules, ...play.all, ...added, ...plan, approved, ...grown, ...playtest.all, ...finished, ...parts),
      ...[...out, ...into].map(({ back }) => () => back(go)),
    ));
  }

  bsm.film(document.querySelector('[data-film="from-rulebook-to-game"]'), { sizes: { wide: [700, 244], narrow: [358, 380] }, draw });
})(bsm);
