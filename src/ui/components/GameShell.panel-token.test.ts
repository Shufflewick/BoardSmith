// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { defineComponent, computed } from 'vue';
import { mount } from '@vue/test-utils';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import PlayerToken from './PlayerToken.vue';

// Links the files this test reads by path, so `--changed` runs it when one alone changes; nothing loads (#1418).
import.meta.glob(['./GameShell.vue', './PlayShell.vue']);

interface TestPlayer { seat: number; name: string; color?: string }

const PLAYERS: TestPlayer[] = [
  { seat: 0, name: 'Alice' },
  { seat: 1, name: 'Bob' },
  { seat: 2, name: 'Carol' },
];

const TokenHarness = defineComponent({
  name: 'TokenHarness',
  components: { PlayerToken },
  props: {
    players: { type: Array as () => TestPlayer[], default: () => PLAYERS },
    playerSeat: { type: Number, default: 1 },
    currentPlayer: { type: Number as unknown as () => number | undefined, default: undefined },
    awaitingPlayers: { type: Array as () => Array<{ playerIndex: number; completed: boolean }>, default: () => [] },
  },
  setup(props) {
    const isSimultaneous = computed(() => props.awaitingPlayers.length > 0);
    const myPlayer = computed(() => props.players.find(p => p.seat === props.playerSeat));
    const activePlayer = computed(() => {
      if (isSimultaneous.value) return null;
      if (props.currentPlayer === undefined) return null;
      const p = props.players.find(pl => pl.seat === props.currentPlayer);
      if (!p) return null;
      return { name: p.name, seat: p.seat, color: p.color };
    });
    const panelToken = computed(() => {
      if (isSimultaneous.value) {
        const me = myPlayer.value;
        if (!me || me.seat === undefined) return null;
        return { kind: 'you' as const, name: me.name, seat: me.seat, color: me.color };
      }
      const active = activePlayer.value;
      return active ? { kind: 'active' as const, ...active } : null;
    });
    return { panelToken };
  },
  template: `
    <PlayerToken
      v-if="panelToken"
      class="turn-token"
      :name="panelToken.name"
      :seat="panelToken.seat"
      :color="panelToken.color"
      :size="30"
    />`,
});

const shapeOf = (w: ReturnType<typeof mount>) =>
  w.find('.turn-token').classes().find(c => c.startsWith('sh-'));

describe('action bar identity token', () => {
  it('shows the ACTIVE seat during a turn-based step', () => {
    const wrapper = mount(TokenHarness, { props: { playerSeat: 1, currentPlayer: 2 } });
    expect(wrapper.find('.turn-token').exists()).toBe(true);
    expect(shapeOf(wrapper)).toBe('sh-heart');
  });

  it('shows the VIEWER during a simultaneous step, instead of nothing', () => {
    const wrapper = mount(TokenHarness, {
      props: {
        playerSeat: 1,
        currentPlayer: 2,
        awaitingPlayers: [
          { playerIndex: 0, completed: false },
          { playerIndex: 1, completed: false },
        ],
      },
    });
    expect(wrapper.find('.turn-token').exists()).toBe(true);
    expect(shapeOf(wrapper)).toBe('sh-circle');
  });

  it('draws the you-token identically to the whose-turn token', () => {
    const asActive = mount(TokenHarness, { props: { playerSeat: 1, currentPlayer: 1 } });
    const asYou = mount(TokenHarness, {
      props: { playerSeat: 1, awaitingPlayers: [{ playerIndex: 1, completed: false }] },
    });
    expect(asYou.find('.turn-token').classes().sort())
      .toEqual(asActive.find('.turn-token').classes().sort());
    expect(asYou.find('.turn-token').html()).toBe(asActive.find('.turn-token').html());
  });

  it('never shows another seat as the viewer during a simultaneous step', () => {
    for (const currentPlayer of [0, 2, undefined]) {
      const wrapper = mount(TokenHarness, {
        props: {
          playerSeat: 1,
          currentPlayer,
          awaitingPlayers: [{ playerIndex: 0, completed: false }, { playerIndex: 2, completed: false }],
        },
      });
      expect(shapeOf(wrapper)).toBe('sh-circle');
    }
  });

  it('keeps showing the viewer after they commit, while others are still deciding', () => {
    const wrapper = mount(TokenHarness, {
      props: {
        playerSeat: 1,
        awaitingPlayers: [{ playerIndex: 1, completed: true }, { playerIndex: 2, completed: false }],
      },
    });
    expect(wrapper.find('.turn-token').exists()).toBe(true);
    expect(shapeOf(wrapper)).toBe('sh-circle');
  });

  it('renders no token for a spectator, who has no identity to show', () => {
    const wrapper = mount(TokenHarness, {
      props: { playerSeat: -1, awaitingPlayers: [{ playerIndex: 0, completed: false }] },
    });
    expect(wrapper.find('.turn-token').exists()).toBe(false);
  });

  it('gives a seat the same glyph in both claims (identity is stable across phases)', () => {
    const asActive = mount(TokenHarness, { props: { playerSeat: 0, currentPlayer: 1 } });
    const asYou = mount(TokenHarness, {
      props: { playerSeat: 1, awaitingPlayers: [{ playerIndex: 1, completed: false }] },
    });
    expect(shapeOf(asYou)).toBe(shapeOf(asActive));
  });
});

describe('the shared action bar wires the token to panelToken', () => {
  const source = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), 'GameShell.vue'),
    'utf8',
  );
  const shellSource = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), 'PlayShell.vue'),
    'utf8',
  );

  it('renders the action-bar token from panelToken, not activePlayer', () => {
    const block = shellSource.slice(
      shellSource.indexOf('<PlayerToken'),
      shellSource.indexOf('<PlayerToken') + 400,
    );
    expect(block).toMatch(/v-if="panelToken"/);
    expect(block).toMatch(/:seat="panelToken\.seat"/);
    expect(block, 'binding straight to activePlayer would restore the blank simultaneous bar')
      .not.toMatch(/activePlayer/);
    expect(source, 'the adapter hands the shell its panelToken and nothing else')
      .toMatch(/:panel-token="panelToken"/);
  });

  it('draws the you-token exactly like the whose-turn token', () => {
    const block = shellSource.slice(
      shellSource.indexOf('<PlayerToken'),
      shellSource.indexOf('<PlayerToken') + 400,
    );
    expect(block, 'the token must carry no kind-dependent class').not.toMatch(/is-you/);
    expect(block, 'the token must carry no kind-dependent styling prop').not.toMatch(/emphasis/);

    expect(source.match(/\.turn-token\.[a-z-]+\s*\{[^}]*\}/s)?.[0] ?? '').toBe('');
  });

  it('keeps activePlayer itself suppressed during a simultaneous step (D27)', () => {
    const block = source.slice(source.indexOf('const activePlayer = computed'));
    expect(block.slice(0, 200)).toMatch(/if \(isSimultaneous\.value\) return null;/);
  });
});
