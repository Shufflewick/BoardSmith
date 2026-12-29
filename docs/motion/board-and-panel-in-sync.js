(({ el, text, box, suit, card, cardHeight, put, g }) => {
  const HAND = ['9h', '7c', '2d', 'Ks'];
  const PILES = [['7h', 'Left pile'], ['2c', 'Right pile']];
  // What may be chosen next, by the card picked so far. A card goes on a pile of its suit or rank, so the king goes nowhere.
  const NEXT = { none: { cards: ['9h', '7c', '2d'], piles: [] }, '7c': { cards: [], piles: [0, 1] }, '9h': { cards: [], piles: [0] } };

  const wide = {
    name: [14, 24, 17], card: 46, small: 40, edge: 3.5, label: 15,
    board: { x: 2, y: 2, w: 268, h: 262 }, hand: (i) => ({ x: 43 + i * 62, y: 110 }), handName: [136, 60], pile: (k) => ({ x: 74 + k * 124, y: 196 }), pileName: 52,
    move: { x: 290, y: 58, w: 120, h: 130 }, moveName: [60, 23, 16, 'The move', 'strong', 'middle'], slots: [[321, 142], [379, 142]], slotName: [0, -36, 'middle'],
    joins: 'M270 123H290M410 123H430',
    panel: { x: 430, y: 2, w: 268, h: 262 }, making: [444, 64, 19], prompt: [444, 90, 17, 'start'],
    option: (i) => ({ x: 444 + i * 84, y: 106, w: 74, h: 46 }), pileButton: (k) => ({ x: 444 + k * 126, y: 106, w: 116, h: 46 }), back: { x: 444, y: 206, w: 80, h: 40 }, cancel: { x: 534, y: 206, w: 90, h: 40 }, button: 16,
    beats: {
      lit: { tip: { x: 43, y: 74 }, side: 'above', wrap: 200, mark: { x: 188, y: 55 } },
      same: { tip: { x: 565, y: 153 }, side: 'below', wrap: 180, mark: { x: 565, y: 22 } },
      pick: { tip: { x: 105, y: 74 }, side: 'above', wrap: 230, mark: { x: 105, y: 152 } },
      asks: { tip: { x: 430, y: 84 }, side: 'left', wrap: 140, mark: { x: 570, y: 85 } },
      back: { tip: { x: 525, y: 226 }, side: 'right', wrap: 150, mark: { x: 484, y: 190 } },
      press: { tip: { x: 481, y: 153 }, side: 'below', wrap: 200, mark: { x: 575, y: 129 } },
      shows: { tip: { x: 100, y: 196 }, side: 'right', wrap: 170, mark: { x: 122, y: 196 } },
      one: { tip: { x: 350, y: 189 }, side: 'below', wrap: 230, mark: { x: 350, y: 188 } },
    },
  };
  const narrow = {
    name: [10, 19, 15], card: 34, small: 26, edge: 2.5, label: 13.3,
    board: { x: 2, y: 2, w: 354, h: 122 }, hand: (i) => ({ x: 192 + i * 44, y: 70 }), handName: [258, 113], pile: (k) => ({ x: 42 + k * 72, y: 70 }), pileName: 43,
    move: { x: 2, y: 134, w: 354, h: 50 }, moveName: [10, 30, 15, 'The move', 'strong', 'start'], slots: [[184, 159], [290, 159]], slotName: [-20, 5, 'end'],
    joins: 'M179 124V134M179 184V194',
    panel: { x: 2, y: 194, w: 354, h: 108 }, making: [12, 246, 15], prompt: [346, 246, 14.5, 'end'],
    option: (i) => ({ x: 12 + i * 114, y: 256, w: 106, h: 36 }), pileButton: (k) => ({ x: 12 + k * 171, y: 256, w: 163, h: 36 }), back: { x: 212, y: 201, w: 62, h: 28 }, cancel: { x: 280, y: 201, w: 66, h: 28 }, button: 14,
    beats: {
      lit: { tip: { x: 192, y: 97 }, side: 'below', shift: 60, wrap: 200, mark: { x: 302, y: 109 } },
      same: { tip: { x: 120, y: 194 }, side: 'above', wrap: 180, mark: { x: 124, y: 209 } },
      pick: { tip: { x: 236, y: 94 }, side: 'below', shift: 48, wrap: 126, mark: { x: 236, y: 30 } },
      asks: { tip: { x: 150, y: 194 }, side: 'above', wrap: 150, mark: { x: 170, y: 241 } },
      back: { tip: { x: 243, y: 200 }, side: 'above', shift: 60, wrap: 130, mark: { x: 200, y: 215 } },
      press: { tip: { x: 65, y: 255 }, side: 'above', wrap: 145, mark: { x: 162, y: 274 } },
      shows: { tip: { x: 42, y: 96 }, side: 'below', wrap: 170, mark: { x: 78, y: 70 } },
      one: { tip: { x: 184, y: 185 }, side: 'below', wrap: 210, mark: { x: 100, y: 159 } },
    },
  };

  function draw({ art, narrow: isNarrow, thing, beat, reset }) {
    const at = isNarrow ? narrow : wide;
    const lay = (node, begin) => {
      art.append(node);
      return thing(node, begin);
    };
    const sheet = ({ x, y, w, h }, ...inside) => art.append(put(x, y, box(0, 0, w, h, 9, { class: 'sheet', 'stroke-width': 2 }), ...inside));
    const button = ({ x, y, w, h }, ...inside) => put(x, y, box(0, 0, w, h, 6, { class: 'sheet', 'stroke-width': 2 }), ...inside);
    const wordButton = (spot, words) => button(spot, text(spot.w / 2, spot.h / 2 + at.button * 0.35, at.button, words, 'strong', 'middle'));

    art.append(el('path', { class: 'ink-line', d: at.joins, style: 'stroke-width:2' }));
    sheet(at.board, text(...at.name, 'Board', 'strong'));
    sheet(at.move, text(...at.moveName));
    sheet(at.panel, text(...at.name, 'Action Panel', 'strong'));
    const [across, down, anchor] = at.slotName;
    const high = cardHeight(at.small);
    art.append(
      text(...at.handName, at.label, 'Your hand', 'quiet', 'middle'),
      ...['Card', 'Pile'].map((name, i) => put(...at.slots[i], box(-at.small / 2, -high / 2, at.small, high, at.small * 0.1, { class: 'ghost', style: 'stroke-width:1.5;stroke-dasharray:3 3.5' }), text(across, down, at.label, name, 'quiet', anchor))),
      text(...at.making, 'Play a card', 'strong'),
      wordButton(at.cancel, 'Cancel'),
    );
    const back = lay(g(wordButton(at.back, 'Back')));

    // Everything below shows the one move in progress, so all of it changes at once.
    const [w, h, edge] = [at.card, cardHeight(at.card), at.edge];
    const lying = (name, spot, lit, clear) => {
      const glow = box(-w / 2 - edge, -h / 2 - edge, w + edge * 2, h + edge * 2, w * 0.1 + edge, { style: 'fill:var(--seat-1)' });
      return { body: lay(g(glow, card(name, w)), { ...spot, o: clear }), glow: thing(glow, { o: lit }), spot };
    };
    const { cards: first } = NEXT.none;
    const hand = HAND.map((name, i) => ({ name, ...lying(name, at.hand(i), ...(first.includes(name) ? [1, 1] : [0, 0.32])) }));
    const piles = PILES.map(([name, called], k) => {
      const { x, y } = at.pile(k);
      art.append(text(x, y + at.pileName, at.label, called, 'strong', 'middle'));
      return lying(name, { x, y }, 0, 1);
    });
    const face = (name, spot) => [text(spot.w / 2 - 10, spot.h / 2 + 6, 17, name[0], 'strong', 'middle'), suit(name[1], spot.w / 2 + 10, spot.h / 2, 16, name[1] === 'c' ? 'var(--ink)' : undefined)];
    const options = first.map((name, i) => [name, lay(g(button(at.option(i), ...face(name, at.option(i)))))]);
    const pileButtons = PILES.map(([, called], k) => lay(g(wordButton(at.pileButton(k), called)), { o: 0 }));
    const [x, y, size, side] = at.prompt;
    const prompts = ['Choose a card', 'Choose a pile'].map((words, i) => lay(text(x, y, size, words, 'quiet', side), { o: i === 0 ? 1 : 0 }));
    const [slotX, slotY] = at.slots[0];
    const taken = ['7c', '9h'].map((name) => [name, lay(g(card(name, at.small)), { x: slotX, y: slotY, o: 0 })]);

    const show = (go, picked) => {
      const { cards, piles: open } = NEXT[picked];
      const fade = (one, on) => () => { if (on) go.wait(100); go.move(one, 120, { o: on ? 1 : 0 }, 'even'); };
      go.together(
        ...hand.flatMap(({ name, body, glow, spot }) => {
          const live = name === picked || cards.includes(name);
          return [() => go.move(body, 200, { y: spot.y - (name === picked ? 6 : 0), o: live ? 1 : 0.32 }, 'even'), fade(glow, live)];
        }),
        ...piles.map(({ glow }, k) => fade(glow, open.includes(k))),
        ...options.map(([name, one]) => fade(one, cards.includes(name))),
        ...pileButtons.map((one, k) => fade(one, open.includes(k))),
        ...prompts.map((one, i) => fade(one, (i === 0) === (picked === 'none'))),
        ...taken.map(([name, one]) => fade(one, name === picked)),
      );
    };
    const nod = (go, one, from = 0) => { go.move(one, 200, { y: from - 4 }, 'lift'); go.move(one, 250, { y: from }, 'land'); };
    const press = (go, one) => { go.move(one, 130, { y: 3 }, 'lift'); go.move(one, 130, { y: 0 }, 'land'); };
    const words = (name, says, action) => {
      const { tip, ...rest } = at.beats[name];
      beat(tip, says, action, rest);
    };

    words('lit', 'The board lights up the cards you may play.', (go) => go.stagger(150, ...hand.slice(0, 3).map(({ body, spot }) => () => nod(go, body, spot.y))));
    words('same', 'The Action Panel lists the same cards.', (go) => go.stagger(150, ...options.map(([, one]) => () => nod(go, one))));
    words('pick', 'Picking a card on the board moves the panel on.', (go) => show(go, '7c'));
    words('asks', 'The panel now asks for a pile.', (go) => go.stagger(150, ...pileButtons.map((one) => () => nod(go, one))));
    words('back', 'Back in the panel clears the pick on the board too.', (go) => { press(go, back); show(go, 'none'); });
    words('press', 'Picking in the panel lights up the board the same way.', (go) => { press(go, options[0][1]); show(go, '9h'); });
    words('shows', 'The board now shows where the card may go.', (go) => nod(go, piles[0].body, piles[0].spot.y));
    words('one', 'There is one move in progress, and both show it.', (go) => go.together(
      () => nod(go, taken[1][1], slotY), () => nod(go, hand[0].body, hand[0].spot.y - 6), () => nod(go, piles[0].body, piles[0].spot.y), () => nod(go, pileButtons[0])));

    reset((go) => show(go, 'none'));
  }

  bsm.film(document.querySelector('[data-film="board-and-panel-in-sync"]'), { sizes: { wide: [700, 266], narrow: [358, 304] }, draw });
})(bsm);
