(({ el, g, text, box, token, ghost }) => {
  const SEAT = { 1: 'var(--seat-1)', 2: 'var(--seat-2)' };

  function die(size) {
    const c = 0.25;
    const face = (...at) => g(...at.map(([x, y]) => el('circle', { cx: x * size, cy: y * size, r: size * 0.095, style: 'fill:var(--card)' })));
    const faces = [face([0, 0]), face([-c, -c], [c, c], [0, 0]), face([-c, -c], [c, c]), face([-c, -c], [c, c], [-c, c], [c, -c], [0, 0])];
    const cube = g(box(-size / 2, -size / 2, size, size, size * 0.18, { class: 'piece', 'stroke-width': 2, style: 'fill:var(--red)' }), ...faces);
    return { cube, faces };
  }

  // Pointed pickets on level rails, wide enough to close off both lanes.
  function fence(width, height, pickets, rails) {
    const pitch = width / pickets;
    const w = pitch * 0.68;
    const tip = Math.min(w * 0.6, 14);
    const wood = { class: 'piece', 'stroke-width': 2, style: 'fill:var(--wood)' };
    return g(
      ...rails.map((y) => box(-4, y * height - 5, width + 8, 10, 2, wood)),
      ...Array.from({ length: pickets }, (_, i) => {
        const x = i * pitch + (pitch - w) / 2;
        return el('path', { d: `M${x} ${height}V${tip}L${x + w / 2} 0L${x + w} ${tip}V${height}Z`, ...wood });
      }),
    );
  }

  function undoButton(thing, { x, y, w, h, size }) {
    const face = (sheet, look) => g(box(-w / 2, -h / 2, w, h, 6, { class: sheet, 'stroke-width': 2 }), text(0, size * 0.36, size, 'Undo', `strong ${look}`, 'middle'));
    const [up, down] = [face('sheet', ''), face('inked', 'reverse')];
    const off = g(box(-w / 2, -h / 2, w, h, 6, { class: 'ghost' }), text(0, size * 0.36, size, 'Undo', 'quiet', 'middle'), el('path', { class: 'ghost', style: 'stroke-dasharray:none', d: `M${-w * 0.32} 1H${w * 0.32}` }));
    const node = g(up, down, off);
    const whole = thing(node, { x, y });
    const [upper, pressed, gone] = [thing(up), thing(down, { o: 0 }), thing(off, { o: 0 })];
    return {
      node,
      target: { x: x - w / 2, y: y - h / 2, w, h },
      press(go) {
        go.cut(pressed, { o: 1 });
        go.move(whole, 160, { s: 0.9 }, 'lift');
        go.wait(160);
        go.cut(pressed, { o: 0 });
        go.move(whole, 180, { s: 1 }, 'land');
      },
      close: (go) => { go.cut(upper, { o: 0 }); go.cut(gone, { o: 1 }); },
      open: (go) => { go.cut(gone, { o: 0 }); go.cut(upper, { o: 1 }); },
    };
  }

  // Time runs from the first move towards the seats: across to them on a wide page.
  function wideLayout() {
    const lane = { 1: 136, 2: 290 };
    const line = (d) => el('path', { class: 'ink-line', d });
    return {
      size: 1.8, dieSize: 58,
      spot: (seat, turn) => ({ x: 40 + turn * 97, y: lane[seat] }),
      home: (seat, i) => ({ x: 500 + i * 80, y: lane[seat] }),
      lanes: () => [
        ...[1, 2].flatMap((seat) => [line(`M2 ${lane[seat]}H388`), line(`M462 ${lane[seat]}H698`)]),
        text(2, 15, 14, 'First move', 'quiet'),
        text(388, 15, 14, 'Latest move', 'quiet', 'end'),
        el('path', { class: 'ink-line', style: 'stroke-width:2', d: 'M82 10H298M290 3L298 10L290 17' }),
      ],
      pawn: (seat) => ({ x: 476, y: lane[seat] - 100, size: 0.8 }), name: (seat) => [494, lane[seat] - 108, 17],
      button: (seat) => ({ x: 663, y: lane[seat] - 114, w: 68, h: 34, size: 15 }),
      hop: { y: -20 },
      fence: { posts: [46, 288, 3, [0.12, 0.5, 0.88]], shut: { x: 402, y: 3 }, open: { x: 402, y: -307 }, thud: { y: -6 }, settle: 'fall', knock: { x: 6 } },
      againstFence: (from, width) => ({ x: 400 - width / 2, y: from.y }),
      name1: { x: 463, y: 22 }, name2: { x: 463, y: 174 }, takesBack: { x: 463, y: 22 }, stays: { x: -31, y: -21 },
      words: {
        plans1: { side: 'left', wrap: 230, mark: { x: 88.5, y: 120 } },
        plans2: { side: 'left', wrap: 300, mark: { x: 188, y: 262 } },
        takesBack: { side: 'left', wrap: 260, mark: { x: 566, y: 22 } },
        stays: { side: 'left', wrap: 160, mark: { x: 280, y: 262 } },
        die: { side: 'below', gap: 18, shift: -20, wrap: 140, mark: { x: 331, y: 64 } },
        refusal: { side: 'below', wrap: 220 },
      },
    };
  }
  // On a phone it runs down to them.
  function narrowLayout() {
    const lane = { 1: 82, 2: 276 };
    const spot = (seat, turn) => ({ x: lane[seat], y: 52 + turn * 52 });
    return {
      size: 1.05, dieSize: 36,
      spot,
      home: (seat, i) => ({ x: lane[seat] - 52 + i * 52, y: 332 }),
      lanes: () => [
        text(179, 14, 13.3, 'First move', 'quiet', 'middle'),
        el('path', { class: 'ink-line', style: 'stroke-width:2', d: 'M179 22V194M172 186L179 194L186 186' }),
        text(179, 211, 13.3, 'Latest move', 'quiet', 'middle'),
        ...[1, 2].flatMap((seat) => [0, 1, 2, 3].map((turn) => el('path', { class: 'rule', d: `M${lane[seat] - 56} ${spot(seat, turn).y}h112` }))),
        ...[1, 2].map((seat) => el('path', { class: 'ink-line', d: `M${lane[seat] - 80} 332h160` })),
      ],
      pawn: (seat) => ({ x: lane[seat] - 68, y: 369, size: 0.72 }), name: (seat) => [lane[seat] - 54, 363, 15],
      button: (seat) => ({ x: lane[seat] + 49, y: 358, w: 62, h: 32, size: 14 }),
      hop: { s: 1.12 },
      fence: { posts: [350, 42, 15, [0.42, 0.8]], shut: { x: 4, y: 230 }, open: { x: -366, y: 230 }, thud: { x: 3 }, settle: 'land', knock: { y: 4 } },
      againstFence: (from) => ({ x: from.x, y: 229 }),
      // The words about taking back lie over what stands still, so they point at the edge of the button instead of the name.
      name1: { x: 76, y: 358 }, name2: { x: 198, y: 358 }, takesBack: { x: 161, y: 342 }, stays: { x: -19, y: -12 },
      words: {
        plans1: { side: 'right', wrap: 230, mark: { x: 122, y: 36 } },
        plans2: { side: 'left', wrap: 100, mark: { x: 242, y: 142 } },
        takesBack: { side: 'above', gap: 55, shift: 200, wrap: 250, mark: { x: 56, y: 284 } },
        stays: { side: 'left', wrap: 160, mark: { x: 310, y: 142 } },
        die: { side: 'above', gap: 14, wrap: 140, mark: { x: 114, y: 190 } },
        refusal: { side: 'above', wrap: 310 },
      },
    };
  }

  function draw({ art, narrow, thing, beat, reset }) {
    const at = narrow ? narrowLayout() : wideLayout();
    const { size, dieSize, spot, home, words } = at;
    art.append(...at.lanes());

    const undo = {};
    for (const seat of [1, 2]) {
      const pawn = at.pawn(seat);
      undo[seat] = undoButton(thing, at.button(seat));
      art.append(el('g', { transform: `translate(${pawn.x} ${pawn.y})` }, token('pawn', pawn.size, SEAT[seat])), text(...at.name(seat), `Seat ${seat}`, 'strong'), undo[seat].node);
    }

    const ghosts = g();
    const pieces = g();
    art.append(ghosts, pieces);

    // A piece hops: the outside travels level while the inside goes up and comes down. On a phone, where the way itself is up, it grows a little instead.
    function piece(seat, i, drawing) {
      const inner = g(drawing);
      const outer = g(inner);
      pieces.append(outer);
      const [across, up] = [thing(outer, home(seat, i)), thing(inner)];
      return {
        hop(go, to, ms = 850) {
          go.together(
            () => go.move(across, ms, to),
            () => {
              go.move(up, ms / 2, at.hop, 'lift');
              go.move(up, ms / 2, { y: 0, s: 1 }, 'fall');
              go.move(up, 80, { sy: 0.9, sx: 1.05 }, 'lift');
              go.move(up, 150, { s: 1 }, 'land');
            },
          );
        },
        nod(go) {
          go.move(up, 250, { s: 1.12 }, 'lift');
          go.move(up, 300, { s: 1 }, 'land');
        },
        slide: (go, ms, to, ease) => go.move(across, ms, to, ease),
        back: (go) => go.move(across, 700, home(seat, i)),
      };
    }
    function trace(seat, turn, shape) {
      const node = g(ghost(shape, size));
      ghosts.append(node);
      return thing(node, { ...spot(seat, turn), o: 0 });
    }

    const house1 = piece(1, 0, token('house', size, SEAT[1]));
    const tower1 = piece(1, 1, token('tower', size, SEAT[1]));
    const tree2 = piece(2, 0, token('tree', size, SEAT[2]));
    piece(2, 1, token('house', size, SEAT[2]));
    const { cube, faces } = die(dieSize);
    const roller = g(cube);
    const roll = piece(1, 2, el('g', { transform: `translate(0 ${-dieSize / 2})` }, roller));
    const spin = thing(roller);
    const shown = faces.map((face, i) => thing(face, { o: i === 0 ? 1 : 0 }));
    const show = (go, from, to) => { go.cut(shown[from], { o: 0 }); go.cut(shown[to], { o: 1 }); };
    const wasHouse = trace(1, 0, 'house');
    const wasTower = trace(1, 1, 'tower');

    const barrier = g(fence(...at.fence.posts));
    const swing = g(barrier);
    art.append(swing);
    const drop = thing(swing, at.fence.open);
    const shake = thing(barrier);
    // An undo pulls the piece back towards its seat. It gets as far as the fence, and the fence sends it back.
    const bump = (one, seat, turn, width) => (go) => {
      const from = spot(seat, turn);
      one.slide(go, 650, at.againstFence(from, width), 'fall');
      go.together(
        () => { go.move(shake, 70, at.fence.knock, 'lift'); go.move(shake, 280, { x: 0, y: 0 }, 'land'); },
        () => one.slide(go, 650, from, 'land'),
        () => undo[seat].close(go),
      );
    };

    beat(at.name1, 'Seat\u00a01 plans two moves.', (go) => go.stagger(700, () => house1.hop(go, spot(1, 0)), () => tower1.hop(go, spot(1, 1))), words.plans1);

    const planned = spot(2, 2);
    beat(at.name2, 'Seat\u00a02 plans one at the same time.', (go) => tree2.hop(go, planned), words.plans2);

    beat(at.takesBack, 'Seat\u00a01 takes back both moves.', (go) => {
      undo[1].press(go);
      go.cut(wasTower, { o: 1 });
      tower1.hop(go, home(1, 1));
      undo[1].press(go);
      go.cut(wasHouse, { o: 1 });
      house1.hop(go, home(1, 0));
    }, words.takesBack);

    beat({ x: planned.x + at.stays.x, y: planned.y + at.stays.y }, 'Seat\u00a02’s move stays put.', (go) => tree2.nod(go), words.stays);

    const rolled = spot(1, 3);
    beat({ x: rolled.x - dieSize / 2, y: rolled.y - dieSize, w: dieSize, h: dieSize }, 'A die roll cannot be taken back.', (go) => {
      go.together(
        () => roll.hop(go, rolled, 1150),
        () => go.move(spin, 1250, { r: 720 }),
        () => [[0, 1], [1, 2], [2, 0], [0, 1], [1, 3]].forEach(([from, to]) => { go.wait(200); show(go, from, to); }),
      );
      go.wait(100);
      go.move(drop, 450, at.fence.shut, 'fall');
      go.move(shake, 80, at.fence.thud, 'lift');
      go.move(shake, 200, { x: 0, y: 0 }, at.fence.settle);
    }, words.die);

    // The engine's own words, which come up at the button that was pressed.
    const refusal = (seat) => ({ cue: (go) => undo[seat].press(go), ...words.refusal });
    beat(undo[1].target, '“Your last move led to a random draw, so it cannot be taken back.”', bump(roll, 1, 3, dieSize), refusal(1));
    beat(undo[2].target, '“A move since then cannot be taken back, so neither can your earlier ones.”', bump(tree2, 2, 2, 36 * size), refusal(2));

    reset((go) => {
      go.move(drop, 400, at.fence.open);
      go.together(() => undo[1].open(go), () => undo[2].open(go), () => go.move(wasHouse, 250, { o: 0 }, 'even'), () => go.move(wasTower, 250, { o: 0 }, 'even'));
      go.together(() => roll.back(go), () => tree2.back(go), () => { go.wait(300); show(go, 3, 0); go.cut(spin, { r: 0 }); });
    });
  }

  bsm.film(document.querySelector('[data-film="undo-and-its-limits"]'), { sizes: { wide: [700, 294], narrow: [358, 376] }, draw });
})(bsm);
