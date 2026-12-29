(({ el, text, box, token, tick, cross, put, g }) => {
  const SEAT = { 1: 'var(--seat-1)', 2: 'var(--seat-2)' };
  const [TOWER, TREE] = [0, 1];
  const MOVES = ['Take the tower', 'Plant a tree'];

  // The seats' own pages stand on either side of the server.
  const wide = {
    name: [40, 24, 17], pawn: { x: 24, y: 28, size: 0.6 }, size: 16, piece: 1.35, small: 0.52, chip: { w: 48, h: 28 },
    server: { x: 240, y: 2, w: 220, h: 228 }, serverName: [14, 24, 17], tower: { x: 350, y: 214 },
    seat: (seat) => ({ x: seat === 1 ? 2 : 482, y: 2, w: 216, h: 228 }), button: (move) => ({ x: 14, y: 42 + move * 50, w: 188, h: 40 }), ground: 212, stands: [58, 142],
    slot: (seat, move) => ({ x: seat === 1 ? 252 : 366, y: 48 + move * 50, w: 82, h: 32 }), between: (seat, y) => ({ x: seat === 1 ? 229 : 471, y }),
    words: {
      asks: { side: 'below', wrap: 180 }, refused: { side: 'below', wrap: 188 }, plants: { side: 'below', wrap: 250 }, through: { side: 'below', wrap: 160 },
    },
    into: 41,
    marks: [[186, 64], [630, 22], [657, 22], [684, 22], [186, 114], [639, 114], [666, 114], [407, 145]],
  };
  // On a phone the server is over them.
  const narrow = {
    name: [30, 20, 15], pawn: { x: 17, y: 24, size: 0.48 }, size: 14, piece: 1, small: 0.42, chip: { w: 38, h: 24 },
    server: { x: 2, y: 2, w: 354, h: 72 }, serverName: [10, 19, 15], tower: { x: 179, y: 64 },
    seat: (seat) => ({ x: seat === 1 ? 2 : 183, y: 84, w: 173, h: 176 }), button: (move) => ({ x: 9, y: 31 + move * 41, w: 155, h: 34 }), ground: 166, stands: [42, 110],
    slot: (seat, move) => ({ x: (seat === 1 ? 10 : 212) + move * 70, y: 33, w: 64, h: 30 }), between: (seat, y, x) => ({ x, y: 79 }),
    words: {
      asks: { side: 'below', wrap: 150 }, refused: { side: 'below', wrap: 260 }, plants: { side: 'below', wrap: 240 }, through: { side: 'below', gap: 45, clear: { x: 213, y: 91, w: 48, h: 14 }, wrap: 160 },
    },
    into: 10,
    marks: [[150, 132], [295, 98], [318, 98], [341, 98], [150, 173], [300, 173], [323, 173], [314, 20]],
  };

  function draw({ art, narrow: isNarrow, thing, beat, reset }) {
    const at = isNarrow ? narrow : wide;
    const cleared = [];
    const lay = (node, begin) => {
      art.append(node);
      const one = thing(node, begin);
      cleared.push([one, begin]);
      return one;
    };
    const sheet = ({ x, y, w, h }, ...inside) => art.append(put(x, y, box(0, 0, w, h, 9, { class: 'sheet', 'stroke-width': 2 }), ...inside));
    const show = (go, one) => go.move(one, 180, { o: 1 }, 'even');

    sheet(at.server, text(...at.serverName, 'The server', 'strong'));

    const seats = Object.fromEntries([1, 2].map((seat) => {
      const page = at.seat(seat);
      sheet(page,
        put(at.pawn.x, at.pawn.y, token('pawn', at.pawn.size, SEAT[seat])), text(...at.name, `Seat ${seat}`, 'strong'),
        el('path', { class: 'ink-line', d: `M12 ${at.ground}H${page.w - 12}`, style: 'stroke-width:2' }));
      const moves = MOVES.map((name, move) => {
        const { x, y, w, h } = at.button(move);
        const face = (look, ...rest) => put(page.x + x, page.y + y, box(0, 0, w, h, 6, { class: look, 'stroke-width': 2 }), text(10, h / 2 + at.size * 0.35, at.size, name, ...rest));
        const [on, off] = [lay(g(face('sheet', 'strong')), { o: 1, y: 0 }), lay(g(face('ghost', 'quiet')), { o: 0 })];
        const slot = at.slot(seat, move);
        art.append(put(slot.x, slot.y, box(0, 0, slot.w, slot.h, 6, { class: 'ghost', style: 'stroke-width:1.5;stroke-dasharray:3 3.5' })));
        const home = { x: page.x + x + w - at.chip.w / 2 - 6, y: page.y + y + h / 2 };
        return { on, off, slot, home, under: { x: page.x + x + w / 2, y: page.y + y + h + 1 } };
      });
      return [seat, { page, moves }];
    }));
    const stand = (seat, move) => ({ x: seats[seat].page.x + at.stands[move], y: seats[seat].page.y + at.ground });
    const tower = lay(g(token('tower', at.piece, 'var(--wood)')), at.tower);
    const trees = { 1: undefined, 2: undefined };
    for (const seat of [1, 2]) trees[seat] = lay(g(token('tree', at.piece, SEAT[seat])), { ...stand(seat, TREE), o: 0, s: 0.4 });

    // A move on its way to the server: who asks, and for what.
    const asks = { 1: [], 2: [] };
    for (const seat of [1, 2]) {
      seats[seat].moves.forEach(({ slot, home }, move) => {
        const { w, h } = at.chip;
        const piece = move === TOWER ? token('tower', at.small, 'var(--wood)') : token('tree', at.small, SEAT[seat]);
        const chip = lay(g(box(-w / 2, -h / 2, w, h, 5, { class: 'sheet', 'stroke-width': 2 }), put(-w * 0.23, h * 0.37, token('pawn', at.small, SEAT[seat])), put(w * 0.22, h * 0.37, piece)), { ...home, o: 0 });
        const sign = (mark) => lay(g(put(slot.x + slot.w - at.chip.h * 0.5, slot.y + slot.h / 2, mark)), { o: 0 });
        asks[seat].push({
          send: (go) => {
            go.move(seats[seat].moves[move].on, 130, { y: 3 }, 'lift');
            go.together(() => go.move(seats[seat].moves[move].on, 130, { y: 0 }, 'land'), () => go.cut(chip, { o: 1 }), () => go.move(chip, 500, at.between(seat, home.y, home.x)));
          },
          arrive: (go) => go.move(chip, 500, { x: slot.x + 4 + w / 2, y: slot.y + slot.h / 2 }),
          comeBack: (go) => go.move(chip, 800, home),
          made: sign(tick(at.chip.h * 0.55)),
          refused: sign(cross(at.chip.h * 0.46)),
        });
      });
    }
    const grow = (go, seat) => { go.move(trees[seat], 120, { o: 1 }, 'even'); go.move(trees[seat], 450, { s: 1 }, 'land'); };
    const marks = at.marks.values();
    const say = (target, words, action, look) => {
      const [x, y] = marks.next().value;
      beat(target, words, action, { ...look, mark: { x, y } });
    };

    say(seats[1].moves[TOWER].under, 'Seat\u00a01 asks for the last tower.', (go) => asks[1][TOWER].send(go), at.words.asks);
    say(seats[2].moves[TOWER].under, 'Seat\u00a02 asks for it a moment later.', (go) => go.stagger(350, () => asks[2][TOWER].send(go), () => asks[1][TOWER].arrive(go)), at.words.asks);
    say(seats[2].moves[TOWER].under, 'Seat\u00a02 can no longer take the tower.', (go) => {
      show(go, asks[1][TOWER].made);
      go.move(tower, 800, stand(1, TOWER));
      go.together(...[1, 2].flatMap((seat) => [() => go.cut(seats[seat].moves[TOWER].on, { o: 0 }), () => go.cut(seats[seat].moves[TOWER].off, { o: 1 })]));
    }, at.words.asks);
    // The move that comes back is what these words are about.
    say({ ...seats[2].moves[TOWER].under, x: seats[2].moves[TOWER].home.x }, '“This move was made against an earlier step of the game. Look at the board again and choose again.”', (go) => {
      asks[2][TOWER].arrive(go);
      show(go, asks[2][TOWER].refused);
      asks[2][TOWER].comeBack(go);
    }, at.words.refused);

    say(seats[1].moves[TREE].under, 'Now seat\u00a01 plants a tree.', (go) => asks[1][TREE].send(go), at.words.plants);
    say(seats[2].moves[TREE].under, 'Seat\u00a02 plants one at nearly the same moment.', (go) => go.stagger(350, () => asks[2][TREE].send(go), () => { asks[1][TREE].arrive(go); show(go, asks[1][TREE].made); grow(go, 1); }), at.words.plants);
    say(seats[2].moves[TREE].under, 'Seat\u00a02 is still offered the same moves.', (go) => go.stagger(150, ...[seats[2].moves[TOWER].off, seats[2].moves[TREE].on].map((one) => () => { go.move(one, 200, { y: -4 }, 'lift'); go.move(one, 250, { y: 0 }, 'land'); })), at.words.plants);
    const last = seats[2].moves[TREE].slot;
    say({ x: last.x + at.into, y: last.y + last.h }, 'So seat\u00a02’s move still goes through.', (go) => { asks[2][TREE].arrive(go); show(go, asks[2][TREE].made); grow(go, 2); }, at.words.through);

    reset((go) => go.together(...cleared.map(([one, begin]) => () => go.move(one, 500, begin, 'even'))));
  }

  bsm.film(document.querySelector('[data-film="two-players-at-once"]'), { sizes: { wide: [700, 232], narrow: [358, 262] }, draw });
})(bsm);
