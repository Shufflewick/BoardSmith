(({ el, g, text, box, card, cardBack, cardHeight, token }) => {
  const HANDS = { 1: ['9h', '7c', '2d'], 2: ['Qs', '4h', 'Jc'] };
  // The bottom of the deck, lowest first. The king is on top.
  const REST_OF_DECK = ['5s', 'Ad', '8c', '3h', '6s', '9d'];
  const DRAWN = 'Kh';
  const KING = REST_OF_DECK.length;
  const PAWN = { 1: 'var(--seat-1)', 2: 'var(--seat-2)', watcher: 'var(--card)' };
  const VIEWS = ['1', '2', 'watcher'];

  function draw({ art, narrow, thing, beat, reset }) {
    const at = narrow
      ? {
          server: { x: 2, y: 2, w: 354, h: 130, line: 4 }, serverName: { x: 14, y: 28, size: 15 },
          card: 38, deck: { x: 151, y: 37, step: 28 }, hand: { 1: { x: 54, y: 98 }, 2: { x: 234, y: 98 }, step: 33, pawn: -31, size: 0.66 },
          view: (i) => ({ x: 1 + i * 121.5, y: 141, w: 113, h: 172 }), name: { x: 9, y: 18, size: 13.3 },
          small: 30, row: { 1: 71, 2: 144 }, first: 23, step: 22, tag: { x: 45, y: -34 }, tagSize: 13.3, rowPawn: { x: 18, y: -24, size: 0.54 },
          hollow: 'stroke-width:1.5;stroke-dasharray:3 3.5',
          // The words about the hands lie over the deck. The king crosses the rows below it, so its words wait under them and point up past the end of seat 2's hand.
          words: { own: { side: 'above', gap: 77, wrap: 140 }, other: { side: 'above', gap: 7, shift: 200, wrap: 260 }, king: { side: 'below', gap: 62, wrap: 150 } },
          mark: { own: { x: 97, y: 13 }, other: 24, watcher: { x: 71, y: 37 }, king: -26, tag: { x: 26, y: 0 } },
        }
      : {
          server: { x: 3, y: 3, w: 694, h: 120, line: 5 }, serverName: { x: 18, y: 29, size: 17 },
          card: 52, deck: { x: 44, y: 76, step: 26.5 }, hand: { 1: { x: 298, y: 76 }, 2: { x: 550, y: 76 }, step: 43, pawn: -44, size: 0.85 },
          view: (i) => ({ x: 1 + i * 236, y: 132, w: 226, h: 182 }), name: { x: 13, y: 26, size: 16 },
          small: 44, row: { 1: 70, 2: 139 }, first: 62, step: 32, tag: { x: 203, y: 0 }, tagSize: 16, rowPawn: { x: 22, y: 18, size: 0.8 },
          hollow: 'stroke-width:2;stroke-dasharray:5 5',
          words: { own: { side: 'below', gap: 9, wrap: 160 }, other: { side: 'left', gap: 12, wrap: 200 }, king: { side: 'left', gap: 9, wrap: 140 } },
          mark: { own: { x: 118, y: 20 }, other: 36, watcher: { x: 145, y: 20 }, king: -36, tag: { x: 0, y: 28 } },
        };
    const { words, mark } = at;
    const scale = at.small / at.card;
    const smallHeight = cardHeight(at.small);

    // The server's own table.
    const deck = g();
    const hands = g();
    art.append(
      box(at.server.x, at.server.y, at.server.w, at.server.h, 10, { class: 'sheet', 'stroke-width': at.server.line }),
      text(at.serverName.x, at.serverName.y, at.serverName.size, 'The server sees', 'strong'),
      ...[1, 2].map((seat) => el('g', { transform: `translate(${at.hand[seat].x + at.hand.pawn} ${at.hand[seat].y + cardHeight(at.card) / 2 - 2})` }, token('pawn', at.hand.size, PAWN[seat]))),
      deck,
      hands,
    );
    const slotSpot = (slot) => ({ x: at.deck.x + slot * at.deck.step, y: at.deck.y });
    const handSpot = (seat, i) => ({ x: at.hand[seat].x + i * at.hand.step, y: at.hand[seat].y });
    const lying = (name, { x, y }) => el('g', { transform: `translate(${x} ${y})` }, card(name, at.card));
    deck.append(...REST_OF_DECK.map((name, slot) => lying(name, slotSpot(slot))));
    const held = [1, 2].map((seat) => {
      const node = g(...HANDS[seat].map((name, i) => lying(name, handSpot(seat, i))));
      hands.append(node);
      return thing(node);
    });
    const kingNode = g(card(DRAWN, at.card));
    hands.append(kingNode);
    const king = thing(kingNode, slotSpot(KING));

    // One page for each seat and one for a spectator, all laid out alike.
    const pages = VIEWS.map((who, i) => {
      const { x, y, w, h } = at.view(i);
      art.append(el('g', { transform: `translate(${x} ${y})` },
        box(0, 0, w, h, 8, { class: 'sheet', 'stroke-width': 2 }),
        text(at.name.x, at.name.y, at.name.size, who === 'watcher' ? 'Spectator sees' : `Seat ${who} sees`, 'strong'),
        ...[1, 2].map((seat) => el('g', { transform: `translate(${at.rowPawn.x} ${at.row[seat] + at.rowPawn.y})` }, token('pawn', at.rowPawn.size, PAWN[seat])))));
      return { x, y };
    });
    const sentOut = g();
    art.append(sentOut);
    const pageSpot = (page, seat, i) => ({ x: pages[page].x + at.first + i * at.step, y: pages[page].y + at.row[seat] });
    const clear = [];

    // A card a seat may see is sent whole.
    function sent(page, seat, i, name) {
      const node = g(card(name, at.card));
      sentOut.append(node);
      const home = { ...handSpot(seat, i), s: 1 };
      const body = thing(node, { ...home, o: 0 });
      clear.push({ body, home });
      return (go) => { go.cut(body, { o: 1 }); go.move(body, 950, { ...pageSpot(page, seat, i), s: scale }); };
    }
    // For cards it may not see, only how many there are is sent. The page draws that many backs itself.
    function count(page, seat, label) {
      const half = at.tagSize * 0.95;
      const holder = g(box(-half, -half, half * 2, half * 2, 5, { class: 'sheet', 'stroke-width': 2 }), text(0, at.tagSize * 0.36, at.tagSize, label, 'mono', 'middle'));
      sentOut.append(holder);
      const home = { x: at.hand[seat].x + at.hand.step * (label === '4' ? 1.5 : 1), y: at.hand[seat].y, s: 1.4 };
      const body = thing(holder, { ...home, o: 0 });
      clear.push({ body, home });
      return {
        body,
        fly(go) {
          go.move(body, 120, { o: 1 }, 'even');
          go.move(body, 850, { ...tagSpot(page, seat), s: 1 });
        },
      };
    }
    function back(page, seat, i) {
      const node = g(cardBack(at.small));
      sentOut.append(node);
      const home = pageSpot(page, seat, Math.max(0, i - 1));
      const body = thing(node, { ...home, o: 0 });
      clear.push({ body, home });
      return { body, slip: (go) => { go.cut(body, { o: 1 }); go.move(body, 240, pageSpot(page, seat, i), 'land'); } };
    }
    const own = (page, seat) => HANDS[seat].map((name, i) => sent(page, seat, i, name));
    const hidden = (page, seat) => {
      const backs = [0, 1, 2].map((i) => back(page, seat, i));
      const tag = count(page, seat, '3');
      return { tag, arrive: (go) => { tag.fly(go); go.stagger(80, ...backs.map((one) => () => one.slip(go))); } };
    };
    const [own1, own2] = [own(0, 1), own(1, 2)];
    const tagSpot = (page, seat) => ({ x: pages[page].x + at.tag.x, y: pages[page].y + at.row[seat] + at.tag.y });
    const [other1, other2, watch1, watch2] = [hidden(0, 2), hidden(1, 1), hidden(2, 1), hidden(2, 2)];
    const kingSent = sent(0, 1, 3, DRAWN);

    // Under the new back on seat 2's page there is only an empty place.
    const gap = pageSpot(1, 1, 3);
    const hollow = g(box(-at.small / 2, -smallHeight / 2, at.small, smallHeight, at.small * 0.1, { class: 'ghost', style: at.hollow }));
    sentOut.append(hollow);
    const empty = thing(hollow, { ...gap, o: 0 });
    const [grown2, grownWatch] = [1, 2].map((page) => ({ extra: back(page, 1, 3), tag: count(page, 1, '4') }));

    beat({ x: at.server.x + at.server.w / 2, y: at.server.y + at.server.h + 3 }, 'The server sees every hand.', (go) => go.stagger(500, ...held.map((hand) => () => {
      go.move(hand, 300, { y: -8 }, 'lift');
      go.move(hand, 350, { y: 0 }, 'land');
    })), { side: 'below' });

    const cardsSent = narrow ? { x: pages[1].x + 42, y: pages[1].y - 2 } : { x: pageSpot(0, 1, 1).x, y: pages[0].y + at.row[1] + smallHeight / 2 + 2 };
    beat(cardsSent, 'Each seat is sent only its own.', (go) => go.stagger(250,
      () => go.stagger(110, ...own1.map((send) => () => send(go))),
      () => go.stagger(110, ...own2.map((send) => () => send(go))),
    ), { ...words.own, mark: { x: pages[0].x + mark.own.x, y: pages[0].y + mark.own.y } });

    const hand1 = narrow ? { x: handSpot(1, 2).x + at.card / 2, y: at.hand[1].y - cardHeight(at.card) / 2 } : { x: at.hand[1].x + at.hand.pawn - 12, y: at.hand[1].y };
    beat(hand1, 'To the other seat, this hand is just a number.', (go) => go.stagger(700, () => other2.arrive(go), () => other1.arrive(go)),
      { ...words.other, mark: { x: handSpot(1, 1).x, y: at.hand[1].y + mark.other } });

    beat({ x: pages[2].x - 2, y: pages[2].y + at.row[2] }, 'A spectator is sent only numbers.', (go) => go.stagger(300, () => watch1.arrive(go), () => watch2.arrive(go)),
      { side: 'left', wrap: 170, mark: { x: pages[2].x + mark.watcher.x, y: pages[2].y + mark.watcher.y } });

    const onTop = slotSpot(KING);
    const kingEdge = narrow ? { x: onTop.x + 13, y: onTop.y + cardHeight(at.card) / 2 + 2 } : { x: onTop.x - at.card / 2 - 2, y: onTop.y };
    beat(kingEdge, 'The king goes to seat\u00a01, and to no one else.', (go) => {
      go.move(king, 200, { y: at.deck.y - 6, s: 1.06 }, 'lift');
      go.move(king, 850, { ...handSpot(1, 3), s: 1 });
      go.wait(150);
      kingSent(go);
    }, { ...words.king, mark: { x: handSpot(1, 3).x, y: at.hand[1].y + mark.king } });

    const rowFoot = pages[1].y + at.row[1] + smallHeight / 2;
    beat({ x: pageSpot(1, 1, 1).x, y: rowFoot + 2 }, 'Others learn only that this hand now has 4 cards.', (go) => go.stagger(450, ...[[other2, grown2], [watch1, grownWatch]].map(([was, now]) => () => {
      now.tag.fly(go);
      go.cut(was.tag.body, { o: 0 });
      now.extra.slip(go);
    })), { side: 'below', wrap: 240, mark: { x: pages[1].x + at.tag.x + mark.tag.x, y: pages[1].y + at.row[1] + at.tag.y + mark.tag.y } });

    beat({ x: gap.x, y: rowFoot + 2 }, 'Nothing is under this card: the king was never sent.', (go) => {
      go.cut(empty, { o: 1 });
      go.move(grown2.extra.body, 900, { x: gap.x + at.small * 0.25, y: gap.y - smallHeight * 0.96, r: 11 });
    }, { side: 'below', wrap: 240, mark: gap });

    reset((go) => {
      const extra = grown2.extra.body;
      go.move(extra, 300, { ...gap, r: 0 }, 'fall');
      go.cut(empty, { o: 0 });
      go.together(() => go.move(king, 700, slotSpot(KING)), ...clear.map(({ body, home }) => () => { go.move(body, 260, { o: 0 }, 'even'); go.cut(body, home); }));
    });
  }

  bsm.film(document.querySelector('[data-film="hidden-information"]'), { sizes: { wide: [700, 315], narrow: [358, 314] }, draw });
})(bsm);
