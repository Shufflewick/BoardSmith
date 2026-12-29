(({ text, lines, box, card, cardBack, token, tick, cross, put, g }) => {
  const PAWN = { 1: 'var(--seat-1)', 2: 'var(--seat-2)' };
  const OWN = ['9h', '7c', '2d'];
  // The test swaps the first of seat 2's cards with the second of the deck's.
  const THEIRS = ['9s', '4h', 'Jc'];
  const DECK = ['Kd', '2s'];
  const RANKS = OWN.map(([rank]) => rank);

  const wide = {
    size: 17, name: [14, 24], card: 42, pawn: 0.85, pawnAt: { x: 30, y: 17 }, deckName: [13, 5],
    rule: { x: 3, y: 3, w: 198, h: 82, line: 4 }, says: { x: 17, y: 29, size: 18, rows: ['Ask for any rank', 'you hold'] }, secret: { x: 11, y: 58.5, w: 145, h: 22, words: [7, 16.5, 16] },
    hidden: { x: 2, y: 95, w: 200, h: 194 }, sees: { x: 212, y: 2, w: 200, h: 287 }, offered: { x: 422, y: 2, w: 276, h: 287 },
    own: (i) => ({ x: 294 + i * 46, y: 73 }), backs: (i) => ({ x: 294 + i * 46, y: 159 }), pile: (i) => ({ x: 294 + i * 46, y: 241 }),
    theirs: (i) => ({ x: 84 + i * 46, y: 159 }), deck: (i) => ({ x: 84 + i * 46, y: 241 }),
    column: (k) => ({ x: 434 + k * 130, name: 58 }), button: { w: 122, h: 38, y: (i) => 70 + i * 46 }, head: 14.5,
    verdict: { x: 436, y: 250, size: 20, sign: 176 },
    words: {
      hidden: { side: 'above', wrap: 180, mark: { x: 178, y: 214 } }, swap: { side: 'above', wrap: 180, mark: { x: 178, y: 241 } }, again: { side: 'above', wrap: 180, mark: { x: 178, y: 268 } },
      rule: { side: 'below', wrap: 190, mark: { x: 178, y: 24 } }, secret: { side: 'right', wrap: 190, mark: { x: 178, y: 66 } },
      sees: { side: 'left', wrap: 170, mark: { x: 338, y: 20 } }, pass: { side: 'left', wrap: 200, mark: { x: 645, y: 243 } }, fail: { side: 'left', wrap: 230, mark: { x: 672, y: 243 } },
    },
    tip: { rule: { x: 102, y: 85 }, secret: { x: 202, y: 67 }, sees: { x: 212, y: 44 }, verdict: { x: 433, y: 243 } },
  };
  const narrow = {
    size: 13.3, name: [10, 19], card: 28, pawn: 0.62, pawnAt: { x: 20, y: 12 }, deckName: [9, 5],
    rule: { x: 3, y: 3, w: 352, h: 36, line: 4 }, says: { x: 13, y: 26, size: 15, rows: ['Ask for any rank you hold'] }, secret: { x: 212, y: 11, w: 134, h: 20, words: [7, 15, 15] },
    hidden: { x: 2, y: 48, w: 173, h: 118 }, sees: { x: 183, y: 48, w: 173, h: 118 }, offered: { x: 2, y: 175, w: 354, h: 160 },
    own: (i) => ({ x: 236 + i * 34, y: 94 }), backs: (i) => ({ x: 236 + i * 20, y: 140 }), pile: (i) => ({ x: 326 + i * 6, y: 140 }),
    theirs: (i) => ({ x: 62 + i * 34, y: 94 }), deck: (i) => ({ x: 62 + i * 34, y: 140 }),
    column: (k) => ({ x: 12 + k * 172, name: 219 }), button: { w: 162, h: 30, y: (i) => 227 + i * 35 }, head: 13.3,
    verdict: { x: 184, y: 196, size: 15, sign: 128 },
    words: {
      hidden: { side: 'below', wrap: 160, mark: { x: 157, y: 62 } }, swap: { side: 'below', wrap: 160, mark: { x: 130, y: 140 } }, again: { side: 'below', wrap: 160, mark: { x: 154, y: 140 } },
      rule: { side: 'below', wrap: 150, mark: { x: 179, y: 42 } }, secret: { side: 'below', wrap: 145, mark: { x: 202, y: 42 } },
      sees: { side: 'below', wrap: 160, mark: { x: 290, y: 62 } }, pass: { side: 'above', wrap: 190, mark: { x: 138, y: 191 } }, fail: { side: 'above', wrap: 210, mark: { x: 161, y: 191 } },
    },
    tip: { rule: { x: 90, y: 39 }, secret: { x: 279, y: 39 }, sees: { x: 269, y: 166 }, verdict: { x: 214, y: 181 } },
  };

  function draw({ art, narrow: isNarrow, thing, beat, reset }) {
    const at = isNarrow ? narrow : wide;
    const sheet = ({ x, y, w, h }, name) => art.append(put(x, y, box(0, 0, w, h, 8, { class: 'sheet', 'stroke-width': 2 }), text(...at.name, at.size, name, 'strong')));
    const lay = (node, begin) => {
      art.append(node);
      return thing(node, begin);
    };
    const pawnBy = (seat, { x, y }) => put(x - at.own(0).x + at.sees.x + at.pawnAt.x, y + at.pawnAt.y, token('pawn', at.pawn, PAWN[seat]));

    const { rule, says, secret } = at;
    const secretNode = g(put(secret.x, secret.y, box(0, 0, secret.w, secret.h, 4, { class: 'inked' }), text(...secret.words, 'and seat\u00a02 holds', 'strong reverse')));
    art.append(box(rule.x, rule.y, rule.w, rule.h, 8, { class: 'sheet', 'stroke-width': rule.line }), lines(says.x, says.y, says.size, says.rows, 'strong'), secretNode);
    const look = thing(secretNode, { o: 0 });

    // What seat 1 may not see lies level with the backs it sees instead.
    sheet(at.hidden, 'Hidden from seat\u00a01');
    sheet(at.sees, 'Seat\u00a01 sees');
    sheet(at.offered, 'Seat\u00a01 is offered');
    const deckName = ({ x, y }) => text(x + at.deckName[0], y + at.deckName[1], at.size, 'Deck', 'strong');
    art.append(
      put(at.hidden.x + at.pawnAt.x, at.theirs(0).y + at.pawnAt.y, token('pawn', at.pawn, PAWN[2])),
      deckName({ x: at.hidden.x, y: at.deck(0).y }),
      pawnBy(1, at.own(0)), pawnBy(2, at.backs(0)),
      ...(isNarrow ? [] : [deckName({ x: at.sees.x, y: at.pile(0).y })]),
    );
    const placed = (names, spot) => names.map((name, i) => lay(g(card(name, at.card)), spot(i)));
    const [theirs, deck] = [placed(THEIRS, at.theirs), placed(DECK, at.deck)];
    const view = lay(g(...OWN.map((name, i) => put(at.own(i).x, at.own(i).y, card(name, at.card))), ...[[THEIRS, at.backs], [DECK, at.pile]].flatMap(([cards, spot]) => cards.map((_, i) => put(spot(i).x, spot(i).y, cardBack(at.card))))));

    // The moves offered before and after the swap, one row to each rank.
    const { w, h, y: rowAt } = at.button;
    const columns = ['Before the swap', 'After the swap'].map((name, k) => {
      const { x, name: down } = at.column(k);
      art.append(text(x, down, at.head, name, 'quiet'));
      return Object.fromEntries(RANKS.map((rank, i) => [rank, lay(g(put(x, rowAt(i), box(0, 0, w, h, 6, { class: 'sheet', 'stroke-width': 2 }), text(w / 2, h / 2 + 5.3, 15, `Ask for a ${rank}`, 'strong', 'middle'))), { o: 0, y: 6 })]));
    });
    const [before, after] = columns;
    const { verdict } = at;
    const verdictSays = (words) => text(verdict.x, verdict.y, verdict.size, words, 'strong');
    art.append(verdictSays('The test'));
    const [passes, fails] = [['The test passes', tick, 0], ['The test fails', cross, 1.1]].map(([words, sign, nearer]) =>
      lay(g(verdictSays(words), put(verdict.x + verdict.sign - nearer * verdict.size, verdict.y - verdict.size * 0.35, sign(verdict.size * 0.85))), { o: 0 }));

    const offer = (go, column, ranks) => go.stagger(130, ...ranks.map((rank) => () => go.move(column[rank], 350, { o: 1, y: 0 }, 'land')));
    const show = (go, one) => go.move(one, 200, { o: 1 }, 'even');
    const clear = () => [passes, fails, ...columns.flatMap(Object.values)];
    const swap = (go, [one, other], [here, there]) => go.together(
      () => { go.move(one, 200, { s: 1.12 }, 'lift'); go.move(one, 750, there); go.move(one, 200, { s: 1 }, 'land'); },
      () => { go.move(other, 200, { s: 1.12 }, 'lift'); go.move(other, 750, here); go.move(other, 200, { s: 1 }, 'land'); },
    );
    const nod = (go, one, begin) => { go.move(one, 250, { y: begin - 5 }, 'lift'); go.move(one, 300, { y: begin }, 'land'); };
    const [pair, spots] = [[theirs[0], deck[1]], [at.theirs(0), at.deck(1)]];

    beat(at.hidden, 'These cards are hidden from seat\u00a01.', (go) => go.stagger(120,
      ...theirs.map((one) => () => nod(go, one, at.theirs(0).y)), ...deck.map((one) => () => nod(go, one, at.deck(0).y))), at.words.hidden);
    beat(at.tip.rule, 'This rule lets seat\u00a01 ask for any rank it holds.', (go) => offer(go, before, RANKS), at.words.rule);
    beat(at.hidden, 'As a test, two hidden cards swap places.', (go) => swap(go, pair, spots), at.words.swap);
    beat(at.tip.sees, 'What seat\u00a01 sees stays the same.', (go) => nod(go, view, 0), at.words.sees);
    beat(at.tip.verdict, 'The test passes, because the same moves are offered.', (go) => { offer(go, after, RANKS); show(go, passes); }, at.words.pass);

    beat(at.tip.secret, 'This rule secretly looks at seat\u00a02’s hand.', (go) => { show(go, look); go.wait(200); offer(go, before, ['2']); },
      { ...at.words.secret, cue: (go) => go.together(...clear().map((one) => () => go.move(one, 200, { o: 0 }, 'even'))) });
    beat(at.hidden, 'The same two cards swap back.', (go) => swap(go, pair, [spots[1], spots[0]]), at.words.again);
    beat(at.tip.verdict, 'The test says “Seat\u00a01 is offered something that depends on what it cannot see.”', (go) => { offer(go, after, ['9']); show(go, fails); }, at.words.fail);

    reset((go) => go.together(...[look, ...clear()].map((one) => () => go.move(one, 300, { o: 0 }, 'even')), ...columns.flatMap(Object.values).map((one) => () => { go.wait(300); go.cut(one, { y: 6 }); })));
  }

  bsm.film(document.querySelector('[data-film="catching-a-leak"]'), { sizes: { wide: [700, 291], narrow: [358, 337] }, draw });
})(bsm);
