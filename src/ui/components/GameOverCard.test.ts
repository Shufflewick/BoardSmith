// @vitest-environment jsdom

import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import GameOverCard from './GameOverCard.vue';
import PlayerToken from './PlayerToken.vue';

const PLAYERS = [
  { seat: 0, name: 'Alice', color: '#e74c3c' },
  { seat: 1, name: 'Bob', color: '#3498db' },
];

describe('GameOverCard — winner naming', () => {
  it('displays the winner name when winnerSeats is non-empty', () => {
    const wrapper = mount(GameOverCard, {
      props: { winnerSeats: [1], players: PLAYERS },
    });

    expect(wrapper.text()).toContain('Bob');
  });

  it('shows singular "wins" for a single winner', () => {
    const wrapper = mount(GameOverCard, {
      props: { winnerSeats: [0], players: PLAYERS },
    });

    expect(wrapper.find('#game-over-title').text()).toContain('wins');
  });

  it('lists both winners for a tie / multiple winners', () => {
    const wrapper = mount(GameOverCard, {
      props: { winnerSeats: [0, 1], players: PLAYERS },
    });

    const titleText = wrapper.find('#game-over-title').text();
    expect(titleText).toContain('Alice');
    expect(titleText).toContain('Bob');
  });
});

describe('GameOverCard — dev-mode graceful degrade (winnerSeats=[])', () => {
  it('renders "Game Over" as title when winnerSeats is empty', () => {
    const wrapper = mount(GameOverCard, {
      props: { winnerSeats: [], players: PLAYERS },
    });

    expect(wrapper.find('#game-over-title').text()).toBe('Game Over');
  });

  it('does not show any player names when winnerSeats is empty', () => {
    const wrapper = mount(GameOverCard, {
      props: { winnerSeats: [], players: PLAYERS },
    });

    expect(wrapper.find('.winners').exists()).toBe(false);
  });

  it('offers only Close, with or without winners (#902)', () => {
    for (const winnerSeats of [[], [0]]) {
      const wrapper = mount(GameOverCard, { props: { winnerSeats, players: PLAYERS } });
      expect(wrapper.findAll('button').map(b => b.attributes('aria-label'))).toEqual(['Close']);
    }
  });
});

describe('GameOverCard — winner glyph contrast ink (F-17 / LIBX-03)', () => {
  it('uses white ink on a dark seat color (not the hardcoded --bsg-bg)', () => {
    const wrapper = mount(GameOverCard, {
      props: { winnerSeats: [0], players: [{ seat: 0, name: 'Navy', color: '#000080' }] },
    });
    const ini = wrapper.find('.ini');
    const style = ini.attributes('style') ?? '';
    expect(style.replace(/\s/g, '')).toMatch(/color:(#fff|#ffffff|rgb\(255,255,255\))/i);
  });

  it('uses black ink on a pale seat color', () => {
    const wrapper = mount(GameOverCard, {
      props: { winnerSeats: [0], players: [{ seat: 0, name: 'Pale', color: '#ffff99' }] },
    });
    const style = wrapper.find('.ini').attributes('style') ?? '';
    expect(style.replace(/\s/g, '')).toMatch(/color:(#000|#000000|rgb\(0,0,0\))/i);
  });
});

describe('GameOverCard — structure', () => {
  it('renders the scrim overlay element', () => {
    const wrapper = mount(GameOverCard, {
      props: { winnerSeats: [], players: PLAYERS },
    });

    expect(wrapper.find('.game-over-scrim').exists()).toBe(true);
  });

  it('has role="dialog" on the card', () => {
    const wrapper = mount(GameOverCard, {
      props: { winnerSeats: [], players: PLAYERS },
    });

    const card = wrapper.find('.game-over-card');
    expect(card.exists()).toBe(true);
    expect(card.attributes('role')).toBe('dialog');
  });

  it('has aria-labelledby pointing at the title element', () => {
    const wrapper = mount(GameOverCard, {
      props: { winnerSeats: [], players: PLAYERS },
    });

    const card = wrapper.find('.game-over-card');
    expect(card.attributes('aria-labelledby')).toBe('game-over-title');
  });
});

describe('GameOverCard — draw vs unknown labeling (D10)', () => {
  it('labels a genuine draw "Draw" when isDraw=true and winnerSeats=[]', () => {
    const wrapper = mount(GameOverCard, {
      props: { winnerSeats: [], players: PLAYERS, isDraw: true },
    });

    expect(wrapper.find('#game-over-title').text()).toBe('Draw');
  });

  it('does not render any winner tokens for a draw', () => {
    const wrapper = mount(GameOverCard, {
      props: { winnerSeats: [], players: PLAYERS, isDraw: true },
    });

    expect(wrapper.find('.winners').exists()).toBe(false);
  });

  it('stays "Game Over" (not "Draw") when isDraw=false and winnerSeats=[] — the unknown/degrade case', () => {
    const wrapper = mount(GameOverCard, {
      props: { winnerSeats: [], players: PLAYERS, isDraw: false },
    });

    expect(wrapper.find('#game-over-title').text()).toBe('Game Over');
  });

  it('a single winner still reads "{name} wins" regardless of isDraw default (negative control)', () => {
    const wrapper = mount(GameOverCard, {
      props: { winnerSeats: [0], players: PLAYERS },
    });

    expect(wrapper.find('#game-over-title').text()).toBe('Alice wins');
  });
});

describe('GameOverCard — dismiss affordance (D10)', () => {
  it('renders a close control with aria-label="Close"', () => {
    const wrapper = mount(GameOverCard, {
      props: { winnerSeats: [], players: PLAYERS },
    });

    expect(wrapper.find('[aria-label="Close"]').exists()).toBe(true);
  });

  it('the close control is a real hit target (not decorative)', () => {
    const wrapper = mount(GameOverCard, {
      props: { winnerSeats: [], players: PLAYERS },
    });

    const closeControl = wrapper.find('[aria-label="Close"]');
    expect(closeControl.exists()).toBe(true);
    expect(closeControl.element?.tagName).toBe('BUTTON');
  });

  it('clicking the close control emits "dismiss"', async () => {
    const wrapper = mount(GameOverCard, {
      props: { winnerSeats: [], players: PLAYERS },
    });

    const closeControl = wrapper.find('[aria-label="Close"]');
    if (closeControl.exists()) {
      await closeControl.trigger('click');
    }

    expect(wrapper.emitted('dismiss')).toBeTruthy();
  });

  it('pressing Escape on the card emits "dismiss"', async () => {
    const wrapper = mount(GameOverCard, {
      props: { winnerSeats: [], players: PLAYERS },
    });

    await wrapper.find('.game-over-card').trigger('keydown', { key: 'Escape' });

    expect(wrapper.emitted('dismiss')).toBeTruthy();
  });
});

describe('GameOverCard — adversarial: degrade never fakes a draw (D10)', () => {
  it('renders exactly "Game Over" (never "Draw") when isDraw=false and winnerSeats=[]', () => {
    const wrapper = mount(GameOverCard, {
      props: { winnerSeats: [], players: PLAYERS, isDraw: false },
    });

    expect(wrapper.find('#game-over-title').text()).toBe('Game Over');
  });

  it('renders exactly "Game Over" (never "Draw") when isDraw is omitted entirely (defaults false)', () => {
    const wrapper = mount(GameOverCard, {
      props: { winnerSeats: [], players: PLAYERS },
    });

    expect(wrapper.find('#game-over-title').text()).toBe('Game Over');
  });
});

describe('GameOverCard — A11Y-07 modal semantics', () => {
  it('has aria-modal="true" on the role="dialog" element', () => {
    const wrapper = mount(GameOverCard, {
      props: { winnerSeats: [], players: PLAYERS },
    });

    const dialog = wrapper.find('[role="dialog"]');
    expect(dialog.exists()).toBe(true);
    expect(dialog.attributes('aria-modal')).toBe('true');
  });

  it('dialog does not have aria-modal="false"', () => {
    const wrapper = mount(GameOverCard, {
      props: { winnerSeats: [], players: PLAYERS },
    });

    expect(wrapper.find('[role="dialog"]').attributes('aria-modal')).not.toBe('false');
  });
});

describe('GameOverCard — a winner looks as they do in the players panel (#904, #1044)', () => {
  const SEATED = [
    { seat: 1, name: 'Player 1', color: '#e74c3c' },
    { seat: 2, name: '', color: '#3498db' },
  ];

  it('draws the winner with PlayerToken, so the shape comes from the seat, not the list position', () => {
    const wrapper = mount(GameOverCard, { props: { winnerSeats: [1], players: SEATED } });
    const token = wrapper.findComponent(PlayerToken);
    expect(token.exists()).toBe(true);
    expect(token.props('seat')).toBe(1);
    expect(token.classes()).toContain('sh-circle');
    expect(token.find('.ini').text()).toBe('1');
  });

  it('names a winner with no name by their seat, as every other surface does', () => {
    const wrapper = mount(GameOverCard, { props: { winnerSeats: [2], players: SEATED } });
    expect(wrapper.find('#game-over-title').text()).toBe('Player 2 wins');
    expect(wrapper.findComponent(PlayerToken).find('.ini').text()).toBe('2');
  });
});

describe('GameOverCard — optional run outcome summary (#2021)', () => {
  it('renders outcome.summary when provided', () => {
    const wrapper = mount(GameOverCard, {
      props: { winnerSeats: [], players: PLAYERS, outcome: { score: 7, summary: '7/8 souls' } },
    });
    expect(wrapper.find('.game-over-summary').text()).toBe('7/8 souls');
  });

  it('omits the summary line when outcome or outcome.summary is absent', () => {
    const withoutOutcome = mount(GameOverCard, { props: { winnerSeats: [], players: PLAYERS } });
    expect(withoutOutcome.find('.game-over-summary').exists()).toBe(false);

    const scoreOnly = mount(GameOverCard, { props: { winnerSeats: [], players: PLAYERS, outcome: { score: 42 } } });
    expect(scoreOnly.find('.game-over-summary').exists()).toBe(false);
  });
});
