(({ el, g, text, box, card, cardHeight, token }) => {
  // The pile shows the seven of hearts, so the nine and the seven may be played, and the eight once eights are free.
  const PILE = '7h';
  const HAND = ['9h', '7c', '8c', 'Ks', '2d'];
  const CHOICES = ['9h', '7c', '8c'];
  // Every game follows the rule being shown: match suit or rank, and later any eight. Both sets start from the same cards.
  const GAMES = [['7h', '9h', '9s', 'Ks', '4s'], ['3d', 'Qd', 'Qc', '5c', '5h'], ['Js', '2s', '2h', '6h', 'Ah']];
  const WILD_GAMES = [['7h', '9h', '8c', 'Kc', '4c'], ['3d', '8s', 'Qs', '5s', '5h'], ['Js', '2s', '2h', '8d', 'Ad']];
  // How each card's play-outs end for the bot's seat: 1 is a win.
  const PLAYED_OUT = { '9h': [1, 0, 1, 1, 0, 1, 1, 0, 1, 1], '7c': [0, 1, 0, 0, 1, 1, 0, 0, 1, 0], '8c': [1, 0, 1, 0, 0, 1, 1, 0, 0, 1] };
  const RULE = [['Who', 'Seat in turn'], ['Pick', 'Same suit or rank'], ['Then', 'Onto the pile']];

  function draw({ art, narrow, thing, beat, reset }) {
    // On a wide page each part of the rule is a label over its words. On a phone they share a line.
    const at = narrow
      ? {
          slab: { x: 2, y: 2, w: 354, h: 118, line: 4 }, title: { x: 16, y: 33, size: 22 }, label: 16, look: 16,
          part: (i) => ({ label: [16, 60 + i * 24], words: [64, 60 + i * 24] }), ring: (i) => ({ x: 9, y: 42 + i * 24, w: 340, h: 26 }), extra: [216, 84], open: 0,
          sheet: [[1, 128, 112], [183, 128, 112], [1, 248, 134], [183, 248, 134]], w: 174, head: { x: 10, y: 20, size: 14 },
        }
      : {
          slab: { x: 3, y: 3, w: 208, h: 334, line: 5 }, title: { x: 22, y: 52, size: 30 }, label: 15, look: 18,
          part: (i) => ({ label: [22, 104 + i * 74], words: [22, 128 + i * 74] }), ring: (i) => ({ x: 12, y: 84 + i * 74, w: 190, h: 56 }), extra: [29, 235], open: 31,
          sheet: [[222, 1, 148], [465, 1, 148], [222, 159, 180], [465, 159, 180]], w: 233, head: { x: 14, y: 25, size: 16 },
        };

    // The move itself, written as a rulebook would put it.
    const parts = RULE.map(([label, words], i) => g(text(...at.part(i).label, at.label, label, 'quiet'), text(...at.part(i).words, at.look, words, 'strong')));
    const extraNode = g(box(at.extra[0] - 7, at.extra[1] - at.look * 1.05, at.look * 5.4 + 14, at.look * 1.45, 3, { class: 'inked' }), text(...at.extra, at.look, 'or any eight', 'strong reverse'));
    const { w: ringWide, h: ringHigh } = at.ring(0);
    const ringNode = box(0, 0, ringWide, ringHigh, 5, { class: 'ink-line' });
    art.append(box(at.slab.x, at.slab.y, at.slab.w, at.slab.h, 12, { class: 'sheet', 'stroke-width': at.slab.line }), text(at.title.x, at.title.y, at.title.size, 'Play a card', 'serif'), ...parts, extraNode, ringNode);
    const ringSpot = (i) => ({ x: at.ring(i).x, y: at.ring(i).y });
    const [then, extra, ring] = [thing(parts[2]), thing(extraNode, { o: 0 }), thing(ringNode, { ...ringSpot(0), o: 0 })];

    const insides = ['Action Panel', 'Board', 'Bot', 'Tests'].map((name, i) => {
      const [x, y, h] = at.sheet[i];
      const inside = el('g', { transform: `translate(${x} ${y})` }, box(0, 0, at.w, h, 9, { class: 'sheet', 'stroke-width': 2 }), text(at.head.x, at.head.y, at.head.size, name, 'strong'));
      art.append(inside);
      return inside;
    });
    // In the still, a sheet's number stands just after its name.
    const onName = (i) => ({ x: at.sheet[i][0] + (narrow ? [110, 66, 50, 62] : [128, 77, 59, 73])[i], y: at.sheet[i][1] + at.head.y - 5 });
    const sheetBox = (i) => ({ x: at.sheet[i][0], y: at.sheet[i][1], w: at.w, h: at.sheet[i][2] });

    // Whatever changes is noted here with how it began, and reset() puts it back.
    const changed = [];
    const changing = (node, begin) => {
      const one = thing(node, begin);
      changed.push([one, begin]);
      return one;
    };
    const place = (parent, x, y, ...nodes) => {
      const inner = g(...nodes);
      parent.append(el('g', { transform: `translate(${x} ${y})` }, inner));
      return inner;
    };
    const arrival = (node, from) => {
      const one = changing(node, { o: 0, ...from });
      const settled = Object.fromEntries(Object.keys(from).map((key) => [key, key === 's' ? 1 : 0]));
      return { arrive: (go, ms = 350) => go.move(one, ms, { o: 1, ...settled }, 'land'), leave: (go) => go.move(one, 200, { o: 0 }, 'even') };
    };

    // A place for a card, printed on the sheet.
    const space = (x, y, w) => box(x - w / 2, y - cardHeight(w) / 2, w, cardHeight(w), w * 0.1, { class: 'rule', style: 'stroke-width:1.5' });

    // Action Panel: the move's name is the button, its picks are the choices.
    const choices = (() => {
      const [inside] = insides;
      const w = at.w - at.head.x * 2;
      const size = narrow ? 14 : 17;
      const [top, tall] = narrow ? [28, 31] : [37, 37];
      // Two to a row, called by name as the panel calls them.
      const [each, high, y, down, small] = narrow ? [75, 21, 74, 24, 12.4] : [100, 28, 96, 33, 14];
      place(inside, at.head.x, top, box(0, 0, w, tall, 6, { class: 'inked' }), text(w / 2, tall / 2 + size * 0.35, size, 'Play a card', 'strong reverse', 'middle'));
      return CHOICES.map((name, i) => arrival(place(inside, at.head.x + each / 2 + (i % 2) * (w - each), y + Math.floor(i / 2) * down,
        box(-each / 2, -high / 2, each, high, 6, { class: 'sheet', 'stroke-width': 2 }),
        text(0, small * 0.36, small, `${name[0]} of ${name[1] === 'h' ? 'hearts' : 'clubs'}`, 'strong', 'middle')), { s: 0.6 }));
    })();

    // Board: the same cards stand up out of the hand.
    const onBoard = narrow ? { w: 28, pitch: 32.5, edge: 2.5, y: 85 } : { w: 38, pitch: 43, edge: 3.5, y: 111 };
    const board = (() => {
      const inside = insides[1];
      const { w, pitch, edge, y } = onBoard;
      const h = cardHeight(w);
      place(inside, at.w / 2, narrow ? 28 : 37, card(PILE, narrow ? 28 : 40));
      return HAND.map((name, i) => {
        const glow = box(-w / 2 - edge, -h / 2 - edge, w + edge * 2, h + edge * 2, w * 0.1 + edge, { style: 'fill:var(--seat-1)' });
        const [body, ring] = [changing(place(inside, at.w / 2 + (i - 2) * pitch, y, glow, card(name, w)), { y: 0, o: 1 }), changing(glow, { o: 0 })];
        return { dim: (go) => go.move(body, 350, { o: 0.32 }, 'even'), raise: (go) => { go.cut(body, { o: 1 }); go.cut(ring, { o: 1 }); go.move(body, 450, { y: -10 }, 'land'); } };
      });
    })();

    // Bot: each choice is played out many times, and its pawn goes to the best one.
    const bot = (() => {
      const inside = insides[2];
      const [w, pitch, r, gapX, gapY] = narrow ? [27, 53, 3.3, 9.2, 9.6] : [40, 71, 5, 13, 14];
      const left = at.w / 2 - pitch;
      const [top, dots, floor] = narrow ? [47, 75, 126] : [63, 104, 170];
      const key = (x, words, won) => g(el('circle', { cx: x, cy: at.head.y - 5, r, class: won ? 'inked' : 'sheet', 'stroke-width': 1.5 }), text(x + r + 4, at.head.y, narrow ? 13.3 : 14, words, 'quiet'));
      inside.append(...(narrow ? [key(84, 'won', true), key(130, 'lost', false)] : [key(126, 'won', true), key(179, 'lost', false)]));
      inside.append(...CHOICES.map((_, i) => space(left + i * pitch, top, w)));
      const tries = CHOICES.map((name, i) => {
        const x = left + i * pitch;
        const shown = arrival(place(inside, x, top, card(name, w)), { s: 0.7 });
        const results = PLAYED_OUT[name].map((won, k) => arrival(place(inside, x + ((k % 5) - 2) * gapX, dots + Math.floor(k / 5) * gapY, el('circle', { r, class: won ? 'inked' : 'sheet', 'stroke-width': 1.5, ...(won ? { style: 'stroke:var(--ink)' } : {}) })), {}));
        return (go) => { shown.arrive(go, 300); go.stagger(60, ...results.map((one) => () => one.arrive(go, 160))); };
      });
      const pawn = changing(place(inside, left, floor, token('pawn', narrow ? 0.88 : 0.95, 'var(--seat-2)')), { x: pitch });
      return { tries, pick: (go) => go.move(pawn, 500, { x: 0 }) };
    })();

    // Tests: random games made of the same moves. The first card of each is already on its pile.
    const tests = (() => {
      const inside = insides[3];
      const [w, pitch, first, top, down, check] = narrow ? [22, 27, 21, 43, 34.5, 155] : [30, 35, 30, 56, 46, 208];
      GAMES.forEach(([name, ...later], row) => inside.append(place(inside, first, top + row * down, card(name, w)).parentNode, ...later.map((_, k) => space(first + (k + 1) * pitch, top + row * down, w))));
      return [GAMES, WILD_GAMES].map((games) => {
        const rows = games.map((cards, row) => [
          ...cards.slice(1).map((name, k) => arrival(place(inside, first + (k + 1) * pitch, top + row * down, card(name, w)), { x: 8 })),
          arrival(place(inside, check, top + row * down, el('path', { class: 'ink-line', d: narrow ? 'M-7 0L-2 5.5L7-6' : 'M-9 0L-2.5 7L9-8', style: `stroke-width:${narrow ? 3 : 4}` })), { s: 0.5 }),
        ]);
        return {
          run: (go) => go.stagger(300, ...rows.map((row) => () => go.stagger(150, ...row.map((one) => () => one.arrive(go, 220))))),
          clear: (go) => go.together(...rows.flat().map((one) => () => one.leave(go))),
        };
      });
    })();

    const onSlab = narrow ? { side: 'below', shift: 20, wrap: 300, mark: { x: 338, y: 27 } } : { side: 'right', gap: 16, mark: { x: 188, y: 106 } };
    beat({ x: at.slab.x, y: at.slab.y, w: at.slab.w, h: narrow ? at.slab.h : 212 }, 'You write each move once: who plays, what they pick, what happens.', (go) => {
      go.move(ring, 150, { o: 1 }, 'even');
      for (const i of [1, 2]) {
        go.wait(350);
        go.move(ring, 300, ringSpot(i));
      }
      go.wait(350);
      go.move(ring, 200, { o: 0 }, 'even');
    }, onSlab);

    beat(sheetBox(0), 'The Action Panel lists the cards this move allows.', (go) => {
      choices.slice(0, 2).forEach((one) => one.arrive(go, 400));
    }, { side: 'below', mark: onName(0) });

    const seven = { x: at.sheet[1][0] + at.w / 2 - onBoard.pitch, y: at.sheet[1][1] + onBoard.y + cardHeight(onBoard.w) / 2 - 4 };
    beat(seven, 'The same cards stand out on the board.', (go) => {
      go.together(...board.slice(2).map((one) => () => one.dim(go)));
      go.stagger(300, ...board.slice(0, 2).map((one) => () => one.raise(go)));
    }, { side: 'below', ...(narrow ? { gap: 20, shift: 44 } : { gap: 26, shift: 27 }), mark: onName(1) });

    beat(sheetBox(2), 'A bot plays out each one and picks the best.', (go) => {
      go.stagger(600, ...bot.tries.slice(0, 2).map((one) => () => one(go)));
      bot.pick(go);
    }, { side: 'above', mark: onName(2) });

    beat(sheetBox(3), 'Tests play the same move in random games.', (go) => tests[0].run(go), { side: 'above', mark: onName(3) });

    // The pick is the only thing that changes, and the four sheets follow it in turn.
    beat(narrow ? { x: 170, y: 68 } : { x: 37, y: 163 }, 'One change here updates all four.', (go) => {
      if (at.open) go.move(then, 350, { y: at.open });
      go.move(extra, 300, { o: 1 }, 'even');
      go.stagger(550,
        () => choices[2].arrive(go, 450),
        () => board[2].raise(go),
        () => bot.tries[2](go),
        () => { tests[0].clear(go); tests[1].run(go); });
    }, { side: 'above', shift: narrow ? 90 : 0, wrap: 190, mark: narrow ? { x: 332, y: 79 } : { x: 150, y: 229 } });

    reset((go) => go.together(
      () => go.move(extra, 300, { o: 0 }, 'even'),
      () => { go.wait(200); if (at.open) go.move(then, 350, { y: 0 }); },
      () => go.cut(ring, ringSpot(0)),
      ...changed.map(([one, begin]) => () => go.move(one, 450, begin, 'even')),
    ));
  }

  bsm.film(document.querySelector('[data-film="write-a-move-once"]'), { sizes: { wide: [700, 340], narrow: [358, 383] }, draw });
})(bsm);
