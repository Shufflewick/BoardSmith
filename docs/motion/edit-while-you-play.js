(({ text, box, token, put, g }) => {
  // Two seats take turns, one move to a space. A tree scores.
  const MOVES = [[1, 'house'], [2, 'tree'], [1, 'tower'], [2, 'tree'], [1, 'tree']];
  const SPACES = [0, 1, 2, 3, 4, 5];
  const TOWER = 2;

  const wide = {
    name: 17, title: 24, label: 15, piece: 1.5, foot: 74,
    rules: { x: 2, y: 2, w: 200, h: 228 }, rule: (i) => ({ x: 14, y: 42 + i * 70, w: 176, h: 62 }), says: [12, 23], chip: { x: 12, y: 32, w: 112, h: 23 }, save: { x: 102, y: 204, w: 176, h: 36 },
    game: { x: 212, y: 2, w: 486, h: 228 }, seat: (k) => ({ x: 560 + k * 74, y: 48 }), pawn: 0.85, score: 20,
    space: (i) => ({ x: 226 + i * 77.2, y: 88 }), size: { w: 72, h: 92 }, under: 114,
    beats: {
      four: { tip: { x: 212, y: 60 }, side: 'left', wrap: 170, mark: { x: 320, y: 20 } },
      points: { tip: { x: 140, y: 85 }, side: 'right', wrap: 200, mark: { x: 172, y: 57 } },
      save: { tip: { x: 102, y: 184 }, side: 'above', wrap: 180, mark: { x: 40, y: 204 } },
      score: { tip: { x: 652, y: 48 }, side: 'below', wrap: 190, mark: { x: 684, y: 20 } },
      goes: { tip: { x: 212, y: 60 }, side: 'left', wrap: 180, mark: { x: 348, y: 20 } },
      towers: { tip: { x: 140, y: 155 }, side: 'right', shift: -14, wrap: 200, mark: { x: 172, y: 127 } },
      gone: { tip: { x: 416, y: 88 }, side: 'above', shift: -71, wrap: 270, mark: { x: 416, y: 88 } },
    },
  };
  const narrow = {
    name: 15, title: 21, label: 12.5, piece: 1.1, foot: 54,
    game: { x: 2, y: 2, w: 354, h: 134 }, seat: (k) => ({ x: 254 + k * 54, y: 30 }), pawn: 0.62, score: 17,
    space: (i) => ({ x: 11 + i * 56.4, y: 40 }), size: { w: 54, h: 66 }, under: 84,
    rules: { x: 2, y: 146, w: 354, h: 108 }, rule: (i) => ({ x: 12 + i * 170, y: 182, w: 164, h: 60 }), says: [10, 22], chip: { x: 10, y: 31, w: 104, h: 22 }, save: { x: 310, y: 164, w: 72, h: 26 },
    beats: {
      four: { tip: { x: 90, y: 136 }, side: 'below', wrap: 180, mark: { x: 100, y: 17 } },
      points: { tip: { x: 74, y: 182 }, side: 'above', clear: { x: 22, y: 192, w: 96, h: 16 }, wrap: 200, mark: { x: 160, y: 196 } },
      save: { tip: { x: 310, y: 177 }, side: 'below', wrap: 240, mark: { x: 262, y: 164 } },
      score: { tip: { x: 318, y: 34 }, side: 'below', wrap: 180, mark: { x: 344, y: 14 } },
      goes: { tip: { x: 90, y: 136 }, side: 'below', wrap: 200, mark: { x: 126, y: 17 } },
      towers: { tip: { x: 222, y: 182 }, side: 'above', shift: -52, clear: { x: 192, y: 192, w: 120, h: 16 }, wrap: 200, mark: { x: 330, y: 196 } },
      gone: { tip: { x: 151, y: 126 }, side: 'below', gap: 7, clear: { x: 124, y: 113, w: 223, h: 14 }, wrap: 250, mark: { x: 151, y: 40 } },
    },
  };

  function draw({ art, narrow: isNarrow, thing, beat, reset }) {
    const at = isNarrow ? narrow : wide;
    const lay = (node, begin) => {
      art.append(node);
      return thing(node, begin);
    };
    const sheet = ({ x, y, w, h }, name) => art.append(put(x, y, box(0, 0, w, h, 9, { class: 'sheet', 'stroke-width': 2 }), text(12, at.title, at.name, name, 'strong')));

    // The part of a rule that is edited stands in a black chip.
    const rule = (i, says, ...chips) => {
      const { x, y, w, h } = at.rule(i);
      const faces = chips.map((words) => g(box(0, 0, at.chip.w, at.chip.h, 4, { class: 'inked' }), text(at.chip.w / 2, at.chip.h * 0.5 + at.label * 0.35, at.label, words, 'strong reverse', 'middle')));
      art.append(put(x, y, box(0, 0, w, h, 7, { class: 'sheet', 'stroke-width': 3 }), text(...at.says, at.name, says), put(at.chip.x, at.chip.y, ...faces)));
      const [before, after] = faces.map((face, k) => thing(face, { o: 1 - k }));
      return { edit: (go) => { go.cut(before, { o: 0 }); go.cut(after, { o: 1, y: 7 }); go.move(after, 300, { y: 0 }, 'land'); }, restore: (go) => { go.cut(before, { o: 1 }); go.move(after, 250, { o: 0 }, 'even'); } };
    };
    sheet(at.rules, 'The rules');
    const points = rule(0, 'A tree scores', '1 point', '2 points');
    const towers = rule(1, 'A seat may build', 'anything', 'no towers');
    const { save } = at;
    const button = lay(g(box(-save.w / 2, -save.h / 2, save.w, save.h, 6, { class: 'inked' }), text(0, at.name * 0.36, at.name, 'Save', 'strong reverse', 'middle')), save);
    const press = (go) => { go.move(button, 160, { s: 0.9 }, 'lift'); go.move(button, 180, { s: 1 }, 'land'); };

    sheet(at.game, 'The game');
    art.append(...SPACES.map((i) => put(at.space(i).x, at.space(i).y, box(0, 0, at.size.w, at.size.h, 6, { class: 'ink-line', style: 'stroke-width:2' }), text(at.size.w / 2, at.under, at.label, `Move ${i + 1}`, 'quiet', 'middle'))));

    // What each seat has scored, one face for each number shown.
    const tallies = [1, 2].map((seat, k) => {
      const { x, y } = at.seat(k);
      const figures = put(x, y, token('pawn', at.pawn, `var(--seat-${seat})`));
      const faces = new Map([0, 1, 2, 4].map((points) => [points, text(at.pawn * 20, at.score * 0.36 - at.pawn * 18, at.score, `${points}`, 'strong')]));
      figures.append(...faces.values());
      const shown = new Map([...faces].map(([points, face]) => [points, thing(face, { o: points === k ? 1 : 0 })]));
      return { whole: lay(g(figures)), show: (go, points) => shown.forEach((face, value) => go.cut(face, { o: value === points ? 1 : 0 })) };
    });
    const pieces = MOVES.map(([seat, shape], i) => {
      const { x, y } = at.space(i);
      return lay(g(token(shape, at.piece, `var(--seat-${seat})`)), { x: x + at.size.w / 2, y: y + at.foot, ...(i < 2 ? {} : { o: 0, s: 0.4 }) });
    });
    // Each seat's score once the first `moves` moves are played.
    const score = (go, moves, tree) => tallies.forEach(({ show }, k) => show(go, tree * MOVES.slice(0, moves).filter(([seat, shape]) => seat === k + 1 && shape === 'tree').length));
    const place = (go, i, tree) => {
      go.cut(pieces[i], { o: 1 });
      go.move(pieces[i], 260, { s: 1 }, 'land');
      score(go, i + 1, tree);
    };
    const lift = (go, some) => go.together(...some.map((one) => () => go.move(one, 200, { o: 0, s: 0.4 }, 'lift')));

    const say = (name, words, action) => {
      const { tip, ...look } = at.beats[name];
      beat(tip, words, action, look);
    };
    say('four', 'This game is four moves in.', (go) => [2, 3].forEach((i) => { place(go, i, 1); go.wait(250); }));
    say('points', 'This rule changes from one point to two.', points.edit);
    say('save', 'Saving it replays the same moves under the new rule.', (go) => {
      press(go);
      go.together(() => lift(go, pieces.slice(0, 4)), () => score(go, 0, 2));
      go.wait(250);
      [0, 1, 2, 3].forEach((i) => { place(go, i, 2); go.wait(150); });
    });
    say('score', 'Seat\u00a02 had two points and now has four.', (go) => { go.move(tallies[1].whole, 220, { y: -5 }, 'lift'); go.move(tallies[1].whole, 260, { y: 0 }, 'land'); });
    say('goes', 'Every move still fits, so the game carries on.', (go) => place(go, 4, 2));
    say('towers', 'Now this rule allows no towers.', (go) => { towers.edit(go); go.wait(300); press(go); });
    say('gone', 'This move no longer fits, so it and all after it are dropped.', (go) => {
      const tower = pieces[TOWER];
      const { x } = at.space(TOWER);
      [-5, 5, 0].forEach((off) => go.move(tower, 90, { x: x + at.size.w / 2 + off }, 'even'));
      go.together(() => lift(go, pieces.slice(TOWER)), () => score(go, TOWER, 2));
    });

    reset((go) => go.together(() => points.restore(go), () => towers.restore(go), () => score(go, 2, 1)));
  }

  bsm.film(document.querySelector('[data-film="edit-while-you-play"]'), { sizes: { wide: [700, 232], narrow: [358, 256] }, draw });
})(bsm);
