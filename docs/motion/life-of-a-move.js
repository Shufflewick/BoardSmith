(({ text, box, card, cardHeight, token, tick, cross, put, g }) => {
  const SEAT = { 1: 'var(--seat-1)', 2: 'var(--seat-2)' };
  const STEPS = ['Who', 'When', 'Picks', 'Check', 'Apply', 'After'];
  const [WHO, WHEN, PICKS, CHECK, APPLY, AFTER] = STEPS.keys();
  // Seat 2 holds a pair too, so it may start the move. It picks its first two cards, which are not that pair.
  const HANDS = { 1: ['7h', '7c', 'Qd'], 2: ['9s', '4h', '9d'] };
  const PLAYED = ['5s', '5d'];

  // The steps stand in a row over both seats and the board.
  const wide = {
    card: 44, carried: 0.56, pawn: 0.9, label: [12, 27, 17], stand: { x: 28, y: 95 }, hold: (k) => ({ x: 56 + k * 17, y: 78 }), result: { x: 83, y: 21 },
    step: (i) => ({ x: 42 + i * 111, y: 2, w: 100, h: 106 }), mark: { x: 50, y: 106 },
    seat: (seat) => ({ pawn: { x: 16 + (seat - 1) * 190, y: 302 }, name: [36 + (seat - 1) * 190, 294, 17], turn: { x: 124 + (seat - 1) * 190, y: 288 }, card: (i) => ({ x: 25 + (seat - 1) * 190 + i * 52, y: 208 }) }),
    turn: [54, 24, 14.5],
    board: { x: 390, y: 122, w: 307, h: 188 }, boardName: [406, 148, 17], played: (i) => ({ x: 436 + i * 52 + (i > 1 ? 70 : 0), y: 226 }),
    words: {
      steps: [0, 1, 2, 3].map(() => ({ side: 'right', gap: 9, wrap: 200 })).concat({ side: 'below', shift: -63, gap: 48, clear: { x: 406, y: 134, w: 78, h: 18 }, wrap: 160 }, { side: 'below', wrap: 140 }),
      told: { side: 'right', wrap: 210, mark: { x: 356, y: 288 } }, still: { side: 'left', wrap: 170 },
    },
    tip: [0, 0, 0, 0, { x: 18, w: 0 }, { x: 50, w: 0 }], told: { x: 280, y: 288 }, still: { x: 390, y: 228 }, stillMark: { x: 508, y: 142 },
  };
  // On a phone the steps run down the side.
  const narrow = {
    card: 34, carried: 0.59, pawn: 0.76, label: [12, 29, 16], stand: { x: 74, y: 40 }, hold: (k) => ({ x: 97 + k * 12, y: 24 }), result: { x: 134, y: 23 },
    step: (i) => ({ x: 2, y: 2 + i * 52, w: 150, h: 46 }), mark: { x: 78, y: 23 },
    seat: (seat) => ({ pawn: { x: 178, y: 30 + (seat - 1) * 97 }, name: [194, 24 + (seat - 1) * 97, 15], turn: { x: 272, y: 19 + (seat - 1) * 97 }, card: (i) => ({ x: 184 + i * 40, y: 64 + (seat - 1) * 97 }) }),
    turn: [46, 21, 13.3],
    board: { x: 164, y: 200, w: 192, h: 108 }, boardName: [176, 222, 15], played: (i) => ({ x: 190 + i * 37 + (i > 1 ? 24 : 0), y: 264 }),
    words: {
      steps: [0, 1, 2, 3].map(() => ({ side: 'below', shift: -20, gap: 13, wrap: 138 })).concat({ side: 'right', shift: -50, wrap: 170 }, { side: 'right', wrap: 165 }),
      told: { side: 'above', wrap: 168, gap: 14, mark: { x: 310, y: 116 } }, still: { side: 'above', wrap: 150 },
    },
    tip: [0, 0, 0, 0, { y: 6, h: 0 }, 0], told: { x: 216, y: 109 }, still: { x: 262, y: 200 }, stillMark: { x: 262, y: 217 },
  };

  function draw({ art, narrow: isNarrow, thing, beat, reset }) {
    const at = isNarrow ? narrow : wide;
    const within = (i, { x, y }) => ({ x: at.step(i).x + x, y: at.step(i).y + y });
    const seats = { 1: at.seat(1), 2: at.seat(2) };

    // Each step shows what it said: a tick, or a cross that ends the move.
    const steps = STEPS.map((name, i) => {
      const { x, y, w, h } = at.step(i);
      const [yes, no] = [put(at.result.x, at.result.y, tick(16)), put(at.result.x, at.result.y, cross(13))];
      art.append(put(x, y, box(0, 0, w, h, 8, { class: 'sheet', 'stroke-width': 2 }), text(...at.label, name, 'strong'), g(yes), g(no)));
      return { passed: thing(yes.parentNode, { o: 0 }), stopped: thing(no.parentNode, { o: 0 }) };
    });
    art.append(
      box(at.board.x, at.board.y, at.board.w, at.board.h, 10, { class: 'sheet', 'stroke-width': 2.5 }),
      text(...at.boardName, 'The board', 'strong'),
      ...[1, 2].map((seat) => text(...seats[seat].name, `Seat ${seat}`, 'strong')),
    );
    const [turnWide, turnHigh, turnSize] = at.turn;
    const turnNode = g(box(-turnWide / 2, -turnHigh / 2, turnWide, turnHigh, 5, { class: 'inked' }), text(0, turnSize * 0.35, turnSize, 'Turn', 'strong reverse', 'middle'));
    const settled = g(...PLAYED.map((name, i) => put(at.played(i).x, at.played(i).y, card(name, at.card))));
    art.append(turnNode, settled);
    const [turn, table] = [thing(turnNode, seats[1].turn), thing(settled)];

    const lay = (node, begin) => {
      art.append(node);
      return thing(node, begin);
    };
    const players = Object.fromEntries([1, 2].map((seat) => {
      const cards = HANDS[seat].map((name, i) => lay(g(card(name, at.card)), seats[seat].card(i)));
      return [seat, { picked: cards.slice(0, 2), pawn: lay(g(token('pawn', at.pawn, SEAT[seat])), seats[seat].pawn) }];
    }));

    // The seat's pawn takes its move from step to step, with whatever it has picked.
    const enter = (go, { pawn, picked }, i, carrying = false, ms = 450) => go.together(
      () => go.move(pawn, ms, within(i, at.stand)),
      ...(carrying ? picked.map((one, k) => () => go.move(one, ms, within(i, at.hold(k)))) : []),
    );
    const pass = (go, i) => go.move(steps[i].passed, 180, { o: 1 }, 'even');
    const pick = (go, { picked }) => go.stagger(160, ...picked.map((one, k) => () => go.move(one, 600, { ...within(PICKS, at.hold(k)), s: at.carried })));

    const { 1: first, 2: second } = players;
    // By way of the step before, so as not to pass under the words about the last one.
    const goHome = (go) => { go.move(first.pawn, 180, within(APPLY, at.stand), 'fall'); go.move(first.pawn, 370, seats[1].pawn, 'land'); };
    const onStep = (i, words, action, cue) => beat({ ...at.step(i), ...within(i, { x: at.tip[i].x ?? 0, y: at.tip[i].y ?? 0 }), ...sized(at.tip[i]) }, words, action, { ...at.words.steps[i], mark: within(i, at.mark), cue });
    const sized = ({ w, h }) => ({ ...(w === undefined ? {} : { w }), ...(h === undefined ? {} : { h }) });

    onStep(WHO, 'Who says whose move this is.', (go) => { enter(go, first, WHO); pass(go, WHO); });
    onStep(WHEN, 'When says if they may make it now.', (go) => { enter(go, first, WHEN); pass(go, WHEN); });
    onStep(PICKS, 'Picks are what the player chooses.', (go) => { go.stagger(150, () => enter(go, first, PICKS), () => pick(go, first)); pass(go, PICKS); });
    onStep(CHECK, 'Check looks at the picks together.', (go) => { enter(go, first, CHECK, true); pass(go, CHECK); });
    onStep(APPLY, 'Apply then changes the board.', (go) => {
      enter(go, first, APPLY, true);
      go.stagger(120, ...first.picked.map((one, k) => () => go.move(one, 600, { ...at.played(k + 2), s: 1 })));
      pass(go, APPLY);
    });
    onStep(AFTER, 'After passes the turn by itself.', (go) => {
      enter(go, first, AFTER);
      go.together(() => go.move(turn, 600, seats[2].turn), () => pass(go, AFTER));
    });

    onStep(PICKS, 'Seat\u00a02’s picks do not match.', (go) => {
      enter(go, second, WHO, false, 350);
      pass(go, WHO);
      enter(go, second, WHEN, false, 350);
      pass(go, WHEN);
      go.stagger(150, () => enter(go, second, PICKS, false, 350), () => pick(go, second));
      pass(go, PICKS);
    }, (go) => go.together(() => goHome(go), ...steps.map(({ passed }) => () => go.move(passed, 200, { o: 0 }, 'even'))));
    onStep(CHECK, 'Check stops the move there.', (go) => { enter(go, second, CHECK, true); go.move(steps[CHECK].stopped, 180, { o: 1 }, 'even'); });
    beat(at.told, 'Seat\u00a02 is told “Choose two cards of the same rank”.', (go) => go.together(
      () => go.move(second.pawn, 700, seats[2].pawn),
      ...second.picked.map((one, i) => () => go.move(one, 700, { ...seats[2].card(i), s: 1 })),
    ), at.words.told);
    beat(at.still, 'The board stays as it was.', (go) => {
      go.move(table, 250, { y: -6 }, 'lift');
      go.move(table, 300, { y: 0 }, 'land');
    }, { ...at.words.still, mark: at.stillMark });

    reset((go) => go.together(
      () => go.move(turn, 500, seats[1].turn),
      ...first.picked.map((one, i) => () => go.move(one, 500, seats[1].card(i))),
      ...steps.flatMap(({ passed, stopped }) => [passed, stopped]).map((one) => () => go.move(one, 200, { o: 0 }, 'even')),
    ));
  }

  bsm.film(document.querySelector('[data-film="life-of-a-move"]'), { sizes: { wide: [700, 312], narrow: [358, 310] }, draw });
})(bsm);
