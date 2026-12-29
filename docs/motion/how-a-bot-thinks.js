(({ text, lines, box, card, cardBack, cardHeight, token, put, g }) => {
  // A card higher than the last one played scores a point, and the most points win. The bot is seat 2.
  const MOVES = ['4h', '8c', 'Qd'];
  const LAST = '6s';
  // Each round deals seat 1 another guessed hand and plays on from each move, seat 1 first. How often each move was tried, and how it scored on average, are from one real run of BoardSmith's own search.
  const ROUNDS = [
    { tried: [1, 1, 1], guess: ['9d', 'As', '2s'], play: ['9d Qd 2s 8c As', '2s 4h 9d Qd As', 'As 4h 2s 8c 9d'], score: [0.5, 1, 0.5] },
    { tried: [8, 13, 9], guess: ['2h', 'Kd', 'Kc'], play: ['2h 8c Kd Qd Kc', 'Kd Qd 2h 4h Kc', 'Kd 8c 2h 4h Kc'], score: [0.5, 0.73, 0.61] },
    { tried: [36, 67, 47], guess: ['6c', 'Kh', '6d'], play: ['6c Qd 6d 8c Kh', '6c 4h 6d Qd Kh', 'Kh 8c 6c 4h 6d'], score: [0.47, 0.62, 0.54] },
    { tried: [75, 290, 135], guess: ['Kd', '9s', 'Jc'], play: ['9s 8c Kd Qd Jc', 'Jc Qd Kd 4h 9s', 'Kd 4h Jc 8c 9s'], score: [0.4, 0.61, 0.51] },
  ];
  const BEST = 1;

  const wide = {
    name: [14, 24, 17], card: 42, move: 36, small: 28, label: 15,
    sees: { x: 2, y: 2, w: 200, h: 296 }, own: (i) => ({ x: 72 + i * 47, y: 76 }), backs: (i) => ({ x: 72 + i * 47, y: 160 }), last: { x: 119, y: 244 }, lastName: [15, 241], pawn: { x: 28, y: 17, size: 0.85 },
    search: { x: 212, y: 2, w: 486, h: 296 }, tried: 684,
    guess: (i) => ({ x: 246 + i * 33, y: 62 }), guessName: [334, 67], row: (k) => ({ x: 246, y: 140 + k * 58 }), step: (i) => 298 + i * 38, bar: { x: 496, w: 124, h: 20 }, ends: 100,
    beats: {
      sees: { tip: { x: 202, y: 118 }, side: 'right', wrap: 180, mark: { x: 180, y: 20 } },
      guess: { tip: { x: 279, y: 83 }, side: 'below', wrap: 180, mark: { x: 506, y: 62 } },
      moves: { tip: { x: 227, y: 198 }, side: 'left', wrap: 170, mark: { x: 246, y: 103 } },
      score: { tip: { x: 558, y: 129 }, side: 'above', shift: 20, gap: 50, clear: { x: 496, y: 85, w: 124, h: 20 }, wrap: 200, mark: { x: 558, y: 95 } },
      tried: { tip: { x: 227, y: 198 }, side: 'left', clear: { x: 232, y: 42, w: 258, h: 40 }, wrap: 170, mark: { x: 662, y: 76 } },
      best: { tip: { x: 268, y: 198 }, side: 'right', wrap: 200, mark: { x: 272, y: 180 } },
      search: { tip: { x: 212, y: 250 }, side: 'left', wrap: 170, mark: { x: 332, y: 20 } },
    },
  };
  const narrow = {
    name: [10, 19, 15], card: 34, move: 30, small: 22, label: 13.3,
    sees: { x: 2, y: 2, w: 354, h: 98 }, own: (i) => ({ x: 58 + i * 37, y: 63 }), backs: (i) => ({ x: 206 + i * 14, y: 63 }), last: { x: 328, y: 63 }, lastName: [262, 60], pawn: { x: 24, y: 13, size: 0.66 },
    search: { x: 2, y: 110, w: 354, h: 244 }, tried: 346,
    guess: (i) => ({ x: 25 + i * 28, y: 160 }), guessName: [104, 165], row: (k) => ({ x: 27, y: 224 + k * 50 }), step: (i) => 64 + i * 25, bar: { x: 190, w: 102, h: 18 }, ends: 194,
    beats: {
      sees: { tip: { x: 100, y: 100 }, side: 'below', wrap: 180, mark: { x: 120, y: 17 } },
      guess: { tip: { x: 53, y: 177 }, side: 'below', wrap: 180, mark: { x: 262, y: 160 } },
      moves: { tip: { x: 27, y: 202 }, side: 'above', wrap: 200, mark: { x: 27, y: 194 } },
      score: { tip: { x: 241, y: 214 }, side: 'above', gap: 38, clear: { x: 190, y: 181, w: 102, h: 18 }, wrap: 170, mark: { x: 241, y: 190 } },
      tried: { tip: { x: 324, y: 181 }, side: 'above', shift: -90, gap: 84, clear: { x: 14, y: 145, w: 240, h: 30 }, wrap: 230, mark: { x: 324, y: 172 } },
      best: { tip: { x: 45, y: 274 }, side: 'right', wrap: 120, mark: { x: 52, y: 258 } },
      search: { tip: { x: 120, y: 110 }, side: 'above', wrap: 250, mark: { x: 106, y: 124 } },
    },
  };

  function draw({ art, narrow: isNarrow, thing, beat, reset }) {
    const at = isNarrow ? narrow : wide;
    const lay = (node, begin) => {
      art.append(node);
      return thing(node, begin);
    };
    const sheet = ({ x, y, w, h }, name) => art.append(put(x, y, box(0, 0, w, h, 9, { class: 'sheet', 'stroke-width': 2 }), text(...at.name, name, 'strong')));
    const small = (name, x, y) => put(x, y, card(name, at.small));

    sheet(at.sees, 'The bot sees');
    sheet(at.search, 'The search');
    const pawnBy = ({ x, y }, seat) => put(x - at.own(0).x + at.pawn.x, y + at.pawn.y, token('pawn', at.pawn.size, `var(--seat-${seat})`));
    art.append(
      pawnBy(at.own(0), 2), pawnBy(at.backs(0), 1),
      lines(at.lastName[0], at.lastName[1], at.label, ['Last', 'played'], 'quiet', 'start', at.label * 1.2),
      put(at.last.x, at.last.y, card(LAST, at.card)),
      text(...at.guessName, at.label, 'Seat\u00a01’s hand, guessed', 'quiet'),
      text(at.bar.x, at.ends, at.label, 'Lost', 'quiet'), text(at.bar.x + at.bar.w, at.ends, at.label, 'Won', 'quiet', 'end'),
      text(at.tried, at.ends, at.label, 'Games', 'quiet', 'end'),
    );
    const backs = [0, 1, 2].map((i) => lay(g(cardBack(at.card)), at.backs(i)));
    const own = MOVES.map((name, i) => lay(g(card(name, at.card)), at.own(i)));

    // One row for each move the bot may make: the move, one game played on from it, how its games have gone on average, and how many there have been.
    const edge = 3;
    const [w, h] = [at.move + edge * 2, cardHeight(at.move) + edge * 2];
    const ring = lay(g(box(-w / 2, -h / 2, w, h, at.move * 0.1 + edge, { style: 'fill:var(--seat-2)' })), { ...at.row(BEST), o: 0 });
    const moves = MOVES.map((name, k) => lay(g(card(name, at.move)), at.row(k)));
    const bars = MOVES.map((_, k) => {
      const { y } = at.row(k);
      const fill = g(box(0, -at.bar.h / 2, at.bar.w, at.bar.h, 0, { class: 'inked' }));
      art.append(put(at.bar.x, y, fill), box(at.bar.x, y - at.bar.h / 2, at.bar.w, at.bar.h, 0, { class: 'ink-line', style: 'stroke-width:2' }));
      return thing(fill, { sx: 0 });
    });

    const [first, ...later] = ROUNDS;
    const guessed = first.guess.map((name, i) => lay(g(card(name, at.small)), { ...at.guess(i), o: 0 }));
    const played = first.play.map((line, k) => line.split(' ').map((name, i) => lay(g(card(name, at.small)), { x: at.step(i), y: at.row(k).y, o: 0 })));
    const rounds = [
      [...guessed, ...played.flat()],
      ...later.map(({ guess, play }) => [
        lay(g(...guess.map((name, i) => small(name, at.guess(i).x, at.guess(i).y))), { o: 0 }),
        lay(g(...play.flatMap((line, k) => line.split(' ').map((name, i) => small(name, at.step(i), at.row(k).y)))), { o: 0 }),
      ]),
    ];
    const tallies = [[0, 0, 0], ...ROUNDS.map(({ tried }) => tried)].map((tried, i) => lay(g(...tried.map((games, k) => text(at.tried, at.row(k).y + at.label * 0.35, at.label, String(games), 'strong', 'end'))), { o: i === 0 ? 1 : 0 }));

    const nod = (go, one, y) => { go.move(one, 250, { y: y - 5 }, 'lift'); go.move(one, 300, { y }, 'land'); };
    const swap = (go, off, on) => { off.forEach((one) => go.cut(one, { o: 0 })); on.forEach((one) => go.cut(one, { o: 1 })); };
    const score = (go, round, ms) => go.together(() => swap(go, [tallies[round]], [tallies[round + 1]]), ...bars.map((one, k) => () => go.move(one, ms, { sx: ROUNDS[round].score[k] })));
    const say = (name, words, action, more) => {
      const { tip, ...look } = at.beats[name];
      beat(tip, words, action, { ...look, ...more });
    };

    say('sees', 'The bot sees only what its seat sees.', (go) => go.stagger(110, ...own.map((one, i) => () => nod(go, one, at.own(i).y)), ...backs.map((one, i) => () => nod(go, one, at.backs(i).y))));
    say('guess', 'This is a guess at the hidden cards.', (go) => go.stagger(180, ...guessed.map((one) => () => go.move(one, 250, { o: 1 }, 'even'))));
    say('moves', 'Each move it may make is played forward at random.', (go) => go.stagger(350, ...played.map((line) => () => go.stagger(180, ...line.map((one) => () => go.move(one, 200, { o: 1 }, 'even'))))));
    say('score', 'The score says how well each game went.', (go) => score(go, 0, 700));
    say('tried', 'Moves that score well are tried more often, with new guesses each time.', (go) => later.forEach((_, i) => {
      swap(go, rounds[i], rounds[i + 1]);
      score(go, i + 1, 450);
      go.wait(350);
    }));
    say('best', 'The move it has tried most is the one it makes.', (go) => {
      go.together(() => go.move(ring, 200, { o: 1 }, 'even'), () => nod(go, moves[BEST], at.row(BEST).y));
      go.move(own[BEST], 700, at.last);
    });
    say('search', 'This is a search through the game’s own moves, not an AI model.', (go) => go.stagger(200, ...moves.map((one, k) => () => nod(go, one, at.row(k).y))));

    reset((go) => go.together(
      () => go.move(own[BEST], 500, at.own(BEST)),
      ...[ring, ...rounds.at(-1)].map((one) => () => go.move(one, 300, { o: 0 }, 'even')),
      ...bars.map((one) => () => go.move(one, 400, { sx: 0 })),
      () => swap(go, [tallies.at(-1)], [tallies[0]]),
    ));
  }

  bsm.film(document.querySelector('[data-film="how-a-bot-thinks"]'), { sizes: { wide: [700, 300], narrow: [358, 356] }, draw });
})(bsm);
