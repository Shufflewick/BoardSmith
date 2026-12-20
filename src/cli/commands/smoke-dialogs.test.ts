import { describe, expect, it, vi } from 'vitest';
import { smokeOf } from './smoke-walk.test-helper.js';
import { ACE_SEEDS, boardThatReplacesItsFrame, boardWithDialogs, candidateBoard, frameReplacedBetweenPresses, smokeSpec } from './smoke-fixtures.test-helper.js';

vi.setConfig({ testTimeout: 300_000, hookTimeout: 120_000 });

describe('boardsmith smoke', () => {
  it(
    '#461: while a modal dialog is open presses only what is in it, each control once, closing it again with the control ' +
      'that closed it before, and closes one with nothing to press by Escape',
    async () => {
      const { outcome, steps } = await smokeOf(false, boardWithDialogs({ rulesStayOpen: false }));

      expect(outcome.summary).toMatch(
        /^Served by `boardsmith dev` from a fresh start and dealt from seed "smoke", a seated player took "draw", "play" and pressed 8 board controls, with no error\./,
      );
      expect(steps.slice(1, 12)).toEqual([
        'smoke step 1: answering "play"',
        'smoke step 1: pressing "2S" for "play"',
        'smoke step 2: pressing the board\'s "Look through discards"',
        'smoke step 3: pressing "Sort" in the dialog "Discards"',
        'smoke step 4: pressing "Close discards" in the dialog "Discards"',
        'smoke step 5: pressing the board\'s "Look through discards again"',
        'smoke step 6: closing the dialog "Discards" with "Close discards"',
        'smoke step 7: pressing the board\'s "Read the rules"',
        'smoke step 8: closing the dialog "Rules" with Escape',
        'smoke step 9: pressing the board\'s "Plan A"',
        'smoke step 10: pressing the board\'s "Plan B"',
      ]);
    },
  );

  it('#461: reaches a dialog control after the one that closes it, by opening the dialog again with what opened it', async () => {
    const { outcome, steps } = await smokeOf(false, boardWithDialogs({ rulesStayOpen: false, closeFirst: true }));

    expect(outcome.passed).toBe(true);
    expect(steps.slice(1, 8)).toEqual([
      'smoke step 1: answering "play"',
      'smoke step 1: pressing "2S" for "play"',
      'smoke step 2: pressing the board\'s "Look through discards"',
      'smoke step 3: pressing "Close discards" in the dialog "Discards"',
      'smoke step 4: pressing the board\'s "Look through discards" again, to reach what is left in the dialog it opens',
      'smoke step 5: pressing "Sort" in the dialog "Discards"',
      'smoke step 6: closing the dialog "Discards" with "Close discards"',
    ]);
  });

  it('#461: fails on a dialog whose Close does nothing, though a Close closed another dialog before, and closes it with Escape', async () => {
    const { outcome, steps } = await smokeOf(false, boardWithDialogs({ rulesStayOpen: false, brokenCopy: true }));

    expect(outcome.passed).toBe(false);
    expect(outcome.summary).toBe(
      'The smoke walk, dealt from seed "smoke", found a problem: - The dialog "Opponent\'s discards" stayed open after the walk ' +
        'pressed "Close discards" in it to close it, as that had closed a dialog before, so a player who presses it stays in the dialog.',
    );
    const closing = steps.findIndex((line) => line.endsWith('closing the dialog "Opponent\'s discards" with "Close discards"'));
    expect(closing).toBeGreaterThan(0);
    expect(steps[closing + 1]).toMatch(/closing the dialog "Opponent's discards" with Escape$/);
  });

  it('#461: fails on a modal dialog nothing closes, since a player in it has no way back to the game', async () => {
    const { outcome } = await smokeOf(false, boardWithDialogs({ rulesStayOpen: true }));

    expect(outcome.passed).toBe(false);
    expect(outcome.summary).toContain(
      '- The dialog "Rules" stayed open after the walk pressed everything in it and then Escape, so a player in it has no ' +
        'way back to the game.',
    );
  });

  const inThePopUp = 'smoke step 2: pressing "Claim here" in the pop-up "At r0c0" for "claim"';

  it.each([
    ['its first control', 'confirmsInAPopUp', [inThePopUp]],
    ['the choice in it before its Cancel', 'picksInAPopUp', [inThePopUp]],
    [
      'the control after the Cancel that closed it, opening it again',
      'cancelFirstInAPopUp',
      [
        'smoke step 2: pressing "Cancel" in the pop-up "At r0c0" for "claim"',
        'smoke step 2: pressing "r0c0" again for "claim", to reach what is left in the pop-up it opens',
        inThePopUp,
      ],
    ],
  ] as const)('#2043: follows a pick into the pop-up its press opens over the choice, and finishes the action with %s', async (_, kind, presses) => {
    const { outcome, steps } = await smokeOf(false, {
      ...candidateBoard(kind),
      'tests/browser/smoke.spec.ts': smokeSpec(['claim', 'rest'], undefined, { steps: 8 }),
    });

    expect(outcome.passed, outcome.summary).toBe(true);
    const answering = steps.indexOf('smoke step 2: answering "claim"');
    expect(steps.slice(answering + 1, answering + 2 + presses.length)).toEqual(['smoke step 2: pressing "r0c0" for "claim"', ...presses]);
  });

  it('a press that replaces the game\'s frame is reported, and the walk goes on in the new frame', async () => {
    const { outcome, steps } = await smokeOf(false, boardThatReplacesItsFrame());

    expect(outcome.passed).toBe(false);
    expect(outcome.summary).toContain(
      '- Pressing the board\'s "Start over" replaced the game\'s page, so the walk could not see what the press did.',
    );
    expect(outcome.summary).not.toContain('could not go on');
    expect(steps).toContain('smoke step 4: nothing is offered; waiting for a turn');
  });

  it('#1656: a frame replaced between two presses of one action is said, and the walk goes on in the new frame', async () => {
    const { outcome, steps } = await smokeOf(false, {
      ...frameReplacedBetweenPresses(),
      'tests/browser/smoke.spec.ts': smokeSpec(['draw', 'play'], undefined, { seed: ACE_SEEDS.WITHOUT, steps: 6 }),
    });

    expect(outcome.summary).not.toContain('could not go on');
    expect(outcome.summary).not.toContain('replaced');
    const answering = steps.find((line) => line.endsWith(' answering "play"'));
    const step = answering?.match(/^smoke step (\d+):/)?.[1];
    expect(step).toBeDefined();
    expect(steps).toContain(`smoke step ${step}: the game's frame was put up again while the walk read it, so the walk goes on in the new one`);
  });
});
