(({ el, text, box, card, cardBack, cardHeight, token, put, g }) => {
  // The table is the one BoardSmith draws, in its own words and order, for a game of matching suit or rank. The pile starts with the seven of hearts, and seat 1's hand lies in the order below.
  const RULES = ['Hands are secret', 'Match suit or rank', 'Take turns', 'First to run out wins'];
  const HAND = ['9h', '4c', '7c', 'Ks'];
  const [NINE, FOUR, SEVEN, KING] = HAND.keys();
  // The hand and what may be played from it, each time seat 1's turn comes round, and what seat 2 played just before.
  const TURNS = [{ left: [NINE, FOUR, SEVEN, KING], open: [NINE, SEVEN] }, { left: [FOUR, SEVEN, KING], open: [KING], from2: '9s' }, { left: [FOUR, SEVEN], open: [FOUR], from2: '4s' }];
  const RANKS = { K: 'King' };
  const SUITS = { h: 'hearts', c: 'clubs', s: 'spades' };

  const wide = {
    name: [14, 24, 17], rules: { x: 2, y: 2, w: 190, h: 154 }, rule: (i) => ({ x: 16, y: 56 + i * 27 }), ruleSize: 14.5,
    slot: { x: 2, y: 168, w: 190, h: 170 }, plan: { x: 95, y: 100, w: 142, h: 104, s: 1 }, game: { x: 204, y: 2, w: 494, h: 336 }, middle: 451,
    seat2: 44, plate: { y: 108, w: 440, h: 108 }, bar: 230, own: 246, hand: 293, piles: [-62, 14],
    beats: {
      rules: { tip: { x: 192, y: 78 }, side: 'right', wrap: 200, mark: { x: 178, y: 22 } },
      draws: { tip: { x: 204, y: 252 }, side: 'left', wrap: 160, mark: { x: 320, y: 22 } },
      ring: { tip: { x: 324, y: 292 }, side: 'left', wrap: 170, mark: { x: 393, y: 246 } },
      plays: { tip: { x: 204, y: 252 }, side: 'left', wrap: 160, mark: { x: 346, y: 22 } },
      adds: { tip: { x: 192, y: 226 }, side: 'right', wrap: 130, mark: { x: 178, y: 190 } },
      grows: { tip: { x: 204, y: 80 }, side: 'left', wrap: 170, mark: { x: 372, y: 22 } },
      same: { tip: { x: 491, y: 150 }, side: 'right', shift: -34, wrap: 170, mark: { x: 491, y: 128 } },
      still: { tip: { x: 192, y: 78 }, side: 'right', wrap: 130, mark: { x: 178, y: 48 } },
    },
  };
  const narrow = {
    name: [10, 19, 15], rules: { x: 2, y: 2, w: 188, h: 106 }, rule: (i) => ({ x: 12, y: 41 + i * 18.5 }), ruleSize: 13.3,
    slot: { x: 198, y: 2, w: 158, h: 106 }, plan: { x: 79, y: 64, w: 116, h: 66, s: 0.7 }, game: { x: 2, y: 118, w: 354, h: 318 }, middle: 179,
    seat2: 144, plate: { y: 208, w: 334, h: 108 }, bar: 330, own: 346, hand: 393, piles: [-78, -4],
    beats: {
      rules: { tip: { x: 100, y: 108 }, side: 'below', wrap: 200, mark: { x: 176, y: 16 } },
      draws: { tip: { x: 100, y: 118 }, side: 'above', wrap: 170, mark: { x: 104, y: 134 } },
      ring: { tip: { x: 100, y: 118 }, side: 'above', wrap: 170, mark: { x: 121, y: 346 } },
      plays: { tip: { x: 100, y: 118 }, side: 'above', wrap: 170, mark: { x: 127, y: 134 } },
      adds: { tip: { x: 277, y: 108 }, side: 'below', wrap: 200, mark: { x: 344, y: 16 } },
      grows: { tip: { x: 100, y: 118 }, side: 'above', wrap: 180, mark: { x: 150, y: 134 } },
      same: { tip: { x: 201, y: 266 }, side: 'right', shift: -30, gap: 34, wrap: 100, mark: { x: 201, y: 242 } },
      still: { tip: { x: 100, y: 108 }, side: 'below', wrap: 230, mark: { x: 176, y: 40 } },
    },
  };
  const SMALL = 12.6;

  function draw({ art, narrow: isNarrow, thing, beat, reset }) {
    const at = isNarrow ? narrow : wide;
    const { middle, plate } = at;
    const lay = (node, begin) => {
      art.append(node);
      return thing(node, begin);
    };
    const sheet = ({ x, y, w, h }, name) => art.append(put(x, y, box(0, 0, w, h, 9, { class: 'sheet', 'stroke-width': 2 }), text(...at.name, name, 'strong')));
    const nod = (go, one, y = 0) => { go.move(one, 200, { y: y - 4 }, 'lift'); go.move(one, 240, { y }, 'land'); };
    const fade = (go, one, o, ms = 200) => go.move(one, ms, { o }, 'even');

    sheet(at.rules, 'Your rules');
    const rules = RULES.map((words, i) => {
      const { x, y } = at.rule(i);
      return lay(text(at.rules.x + x, at.rules.y + y, at.ruleSize, words));
    });
    sheet(at.game, 'Your game');

    // The place kept for a board of the maker's own, and the board once it is there.
    const { slot, plan } = at;
    art.append(put(slot.x, slot.y, box(1, 1, slot.w - 2, slot.h - 2, 9, { class: 'ghost' }), text(slot.w / 2, slot.h / 2 + 5, at.ruleSize, 'No board yet', 'quiet', 'middle')));
    const wood = (w, h) => box(-w / 2, -h / 2, w, h, 10, { class: 'piece', 'stroke-width': 2, style: 'fill:var(--wood)' });
    const added = lay(g(box(-slot.w / 2, -slot.h / 2, slot.w, slot.h, 9, { class: 'sheet', 'stroke-width': 2 }), text(at.name[0] - slot.w / 2, at.name[1] - slot.h / 2, at.name[2], 'Your board', 'strong'),
      put(plan.x - slot.w / 2, plan.y - slot.h / 2, wood(plan.w, plan.h), put(-20 * plan.s, 0, cardBack(32 * plan.s)), put(20 * plan.s, 0, card('9h', 32 * plan.s)))),
    { x: slot.x + slot.w / 2, y: slot.y + slot.h / 2, o: 0, s: 0.8 });

    // The table as BoardSmith draws it: plain cards that say their names, and counts for what is hidden.
    const [cardWide, cardHigh, pitch] = [54, 68, 63];
    const edges = (w, h) => [4, 2].map((off) => box(-w / 2 + off, -h / 2 + off, w, h, 5, { class: 'sheet', 'stroke-width': 1.2 }));
    const face = (w, h) => box(-w / 2, -h / 2, w, h, 5, { class: 'sheet', 'stroke-width': 1.5 });
    const named = ([rank, suit]) => g(face(cardWide, cardHigh), text(0, -2, SMALL, `${RANKS[rank] ?? rank} of`, 'strong', 'middle'), text(0, 13, SMALL, SUITS[suit], 'strong', 'middle'));
    const stripes = (w, h) => {
      const rows = Array.from({ length: Math.ceil((w + h) / 7) - 1 }, (_, i) => (i + 1) * 7);
      return el('path', { class: 'rule', style: 'stroke-width:1.5', d: rows.map((c) => `M${Math.max(0, c - h) - w / 2} ${Math.min(c, h) - h / 2}L${Math.min(c, w) - w / 2} ${Math.max(0, c - w) - h / 2}`).join('') });
    };
    const count = (n, size) => text(0, size * 0.36, size, String(n), 'strong', 'middle');
    const part = (...nodes) => g(...nodes);
    const label = (x, y, words, look = 'quiet') => text(x, y, SMALL, words, look, 'middle');

    const [stockX, pileX, turnX, cards] = [middle - 72, middle + 8, middle + 82, plate.y + 52];
    const other = part(
      put(middle - 31, at.seat2 + 2, token('pawn', 0.5, 'var(--seat-2)')), text(middle - 17, at.seat2, 15, 'Seat 2', 'strong'), label(middle, at.seat2 + 15, 'Hand'),
      put(middle, at.seat2 + 38, ...edges(28, 34), face(28, 34), stripes(23, 29)),
    );
    const shared = part(
      box(middle - plate.w / 2, plate.y, plate.w, plate.h, 12, { class: 'rule' }),
      label(stockX, plate.y + 14, 'Stock'), label(pileX, plate.y + 14, 'Pile'), label(turnX, cards - 6, 'Turn'),
      put(stockX, cards, ...edges(cardWide, cardHigh), face(cardWide, cardHigh), stripes(cardWide - 6, cardHigh - 6), count(43, 17)),
    );
    const [otherSeat, common] = [other, shared].map((node) => lay(node, { o: 0, y: 10 }));
    // One face for each number shown.
    const choice = (parent, faces) => {
      parent.append(...faces);
      const shown = faces.map((one, i) => thing(one, { o: i === 0 ? 1 : 0 }));
      return (go, on) => shown.forEach((one, i) => go.cut(one, { o: i === on ? 1 : 0 }));
    };
    const held = choice(other, [4, 3].map((n) => put(middle, at.seat2 + 38, count(n, 14))));
    const turn = choice(shared, [1, 2].map((n) => text(turnX, cards + 13, 15, String(n), 'strong', 'middle')));
    const under = g(put(pileX, cards, ...edges(cardWide, cardHigh)));
    shared.append(under, put(pileX, cards, named('7h')));
    const pileUnder = thing(under, { o: 0 });
    const all = choice(shared, [g(), ...[2, 3].map((n) => g(label(pileX, plate.y + 101, `See all ${n}`), el('path', { class: 'ghost', style: 'stroke-width:1.2;stroke-dasharray:none', d: `M${pileX - 23} ${plate.y + 103.5}H${pileX + 23}` })))]);

    const mine = lay(label(middle, at.own, 'Your hand'), { o: 0, y: 10 });
    const [move, asks] = [text(0, 0, 14.5, 'Play a card', 'strong'), text(0, 0, 14.5, ': choose a ringed piece')];
    const [moveWide, asksWide] = [move, asks].map((words) => Number(words.getAttribute('textLength')));
    move.setAttribute('x', middle - (moveWide + asksWide) / 2);
    asks.setAttribute('x', middle - (moveWide + asksWide) / 2 + moveWide);
    [move, asks].forEach((words) => words.setAttribute('y', at.bar));
    const line = lay(g(move, asks), { o: 0, y: 0 });

    // Where a card lies in a hand from which only some are left.
    const place = (left, i, step, y) => ({ x: middle + (left.indexOf(i) - (left.length - 1) / 2) * step, y });
    const LIFT = 4;
    const plain = HAND.map((name, i) => {
      const ring = box(-cardWide / 2 - 1, -cardHigh / 2 - 1, cardWide + 2, cardHigh + 2, 6, { style: 'fill:none;stroke:var(--back);stroke-width:4' });
      const node = g(named(name), ring);
      const home = place(TURNS[0].left, i, pitch, at.hand);
      return { home, lit: thing(ring, { o: 0 }), body: lay(node, { ...home, y: home.y + 10, o: 0 }) };
    });
    const fromSeat2 = lay(named(TURNS[1].from2), { x: middle, y: at.seat2 + 38, o: 0, s: 0.5 });
    const onPile = { x: pileX, y: cards, s: 1 };
    const offer = (go, { left, open }) => go.together(
      () => fade(go, line, 1),
      ...left.map((i) => () => go.move(plain[i].body, 250, place(left, i, pitch, at.hand - (open.includes(i) ? LIFT : 0)))),
      ...open.map((i) => () => fade(go, plain[i].lit, 1)),
    );

    // The maker's own board lies over all of that.
    const [boardWide, boardHigh, w] = [at.game.w - 16, at.game.h - 42, 48];
    const top = at.game.y + 34;
    const boardAt = { x: at.game.x + at.game.w / 2, y: top + boardHigh / 2 };
    const pretty = g();
    art.append(pretty);
    const board = thing(pretty);
    const onBoard = (node, begin) => {
      pretty.append(node);
      return thing(node, begin);
    };
    const ground = onBoard(g(wood(boardWide, boardHigh), box(-boardWide / 2 + 7, -boardHigh / 2 + 7, boardWide - 14, boardHigh - 14, 6, { style: 'fill:none;stroke:var(--outline);stroke-width:1.5' })), { ...boardAt, o: 0, s: 0.06 });
    const [farY, midY, nearY] = [top + 46, top + 124, at.hand - 8];
    const pop = (node, spot) => ({ spot, body: onBoard(node, { ...spot, o: 0, s: 0.4 }) });
    const boardPile = { x: middle + at.piles[1], y: midY, s: 1, r: 0 };
    const scenery = [
      pop(g(token('pawn', 0.95, 'var(--seat-2)')), { x: middle - 92, y: farY + 18 }), pop(g(token('pawn', 0.95, 'var(--seat-1)')), { x: middle - 128, y: nearY + 18 }),
      ...[8, 4, 0].map((off) => pop(g(cardBack(w)), { x: middle + at.piles[0] + off / 2, y: midY + off - 4 })),
      pop(g(card('9s', w)), boardPile),
    ];
    const backs = [-1, 0, 1].map((i) => pop(g(cardBack(38)), { x: middle + i * 30, y: farY + Math.abs(i) * 3, r: i * 7 }));
    const glow = (width) => box(-width / 2 - 5, -cardHeight(width) / 2 - 5, width + 10, cardHeight(width) + 10, width * 0.1 + 5, { style: 'fill:var(--seat-1);stroke:var(--outline);stroke-width:1.5' });
    const drawn = HAND.map((name, i) => {
      if (i === NINE) return undefined;
      const light = glow(w);
      const spot = place(TURNS[1].left, i, 58, nearY);
      return { ...pop(g(light, card(name, w)), spot), lit: thing(light, { o: 0 }) };
    });
    const fourOfSpades = onBoard(g(card(TURNS[2].from2, w)), { ...backs[1].spot, r: 0, o: 0, s: 0.8 });
    const popUp = (go, some) => go.stagger(70, ...some.map(({ body }) => () => go.together(() => fade(go, body, 1, 120), () => go.move(body, 320, { s: 1 }, 'land'))));
    const light = (go, i, y) => go.together(() => fade(go, drawn[i].lit, 1), () => go.move(drawn[i].body, 250, { y: y - 8 }, 'land'));

    const say = (name, words, action) => {
      const { tip, ...look } = at.beats[name];
      beat(tip, words, action, look);
    };
    say('rules', 'At first, you write only the rules.', (go) => go.stagger(170, ...rules.map((one) => () => nod(go, one))));
    say('draws', 'BoardSmith draws a table from them.', (go) => {
      const arrive = (one, y) => go.move(one, 320, { o: 1, y }, 'land');
      go.stagger(260, () => arrive(common, 0), () => arrive(otherSeat, 0), () => go.together(() => arrive(mine, 0), ...plain.map(({ body, home }) => () => arrive(body, home.y))));
      offer(go, TURNS[0]);
    });
    say('ring', 'A ring marks each card you may play.', (go) => go.stagger(250, ...TURNS[0].open.map((i) => () => nod(go, plain[i].body, at.hand - LIFT))));
    say('plays', 'You can play the game already.', (go) => {
      go.together(() => fade(go, line, 0), ...TURNS[0].open.map((i) => () => fade(go, plain[i].lit, 0)), () => go.move(plain[SEVEN].body, 200, { y: at.hand }), () => go.move(plain[NINE].body, 600, onPile));
      go.together(() => go.cut(pileUnder, { o: 1 }), () => all(go, 1), () => turn(go, 1), ...TURNS[1].left.map((i) => () => go.move(plain[i].body, 300, place(TURNS[1].left, i, pitch, at.hand))));
      go.wait(350);
      go.cut(fromSeat2, { o: 1 });
      held(go, 1);
      go.move(fromSeat2, 600, onPile);
      go.together(() => all(go, 2), () => turn(go, 0), () => offer(go, TURNS[1]));
    });
    say('adds', 'When you like, you add a board of your own.', (go) => go.together(() => fade(go, added, 1, 150), () => go.move(added, 400, { s: 1 }, 'land')));
    say('grows', 'It takes the table’s place, and the same game goes on.', (go) => {
      go.together(() => fade(go, ground, 1, 100), () => fade(go, otherSeat, 0), () => go.move(ground, 800, { s: 1 }));
      popUp(go, [...scenery, ...backs, ...drawn.filter(Boolean)]);
      light(go, KING, nearY);
    });
    say('same', 'The rules still say what you may play.', (go) => {
      go.together(() => fade(go, drawn[KING].lit, 0), () => go.move(drawn[KING].body, 650, boardPile));
      go.together(...TURNS[2].left.map((i) => () => go.move(drawn[i].body, 300, place(TURNS[2].left, i, 58, nearY))));
      go.wait(300);
      go.together(() => go.cut(fourOfSpades, { o: 1 }), () => go.cut(backs[1].body, { o: 0 }));
      go.move(fourOfSpades, 650, boardPile);
      light(go, FOUR, nearY);
    });
    say('still', 'You have not changed a single rule.', (go) => go.stagger(170, ...rules.map((one) => () => nod(go, one))));

    reset((go) => {
      // Under the board, the table is taken away, so the board leaves an empty page behind.
      go.together(
        () => go.cut(common, { o: 0, y: 10 }), () => go.cut(otherSeat, { y: 10 }), () => go.cut(mine, { o: 0, y: 10 }), () => go.cut(line, { o: 0 }), () => go.cut(pileUnder, { o: 0 }),
        () => all(go, 0), () => turn(go, 0), () => held(go, 0), () => go.cut(fromSeat2, { x: middle, y: at.seat2 + 38, o: 0, s: 0.5 }),
        ...plain.map(({ body, lit, home }) => () => { go.cut(lit, { o: 0 }); go.cut(body, { ...home, y: home.y + 10, o: 0 }); }),
      );
      go.together(() => fade(go, board, 0, 350), () => { go.move(added, 120, { o: 0 }, 'even'); go.cut(added, { s: 0.8 }); });
      go.together(
        () => go.cut(ground, { o: 0, s: 0.06 }), () => go.cut(fourOfSpades, { ...backs[1].spot, r: 0, o: 0, s: 0.8 }),
        ...drawn.filter(Boolean).map(({ lit }) => () => go.cut(lit, { o: 0 })),
        ...[...scenery, ...backs, ...drawn.filter(Boolean)].map(({ body, spot }) => () => go.cut(body, { ...spot, o: 0, s: 0.4 })),
      );
      go.cut(board, { o: 1 });
    });
  }

  bsm.film(document.querySelector('[data-film="playable-before-its-pretty"]'), { sizes: { wide: [700, 340], narrow: [358, 438] }, draw });
})(bsm);
