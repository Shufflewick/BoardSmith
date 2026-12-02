// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import { defineComponent } from 'vue';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import PlayersPanel, { type Player } from './PlayersPanel.vue';

// Links the files this test reads by path, so `--changed` runs it when one alone changes; nothing loads (#1418).
import.meta.glob('./GameShell.vue');

const HERE = dirname(fileURLToPath(import.meta.url));
const gameShellSource = readFileSync(join(HERE, 'GameShell.vue'), 'utf8');

const PLAYERS: Player[] = [
  { seat: 0, name: 'Alice' },
  { seat: 1, name: 'Bob' },
];

describe('GameShell forwards the seat-card levers to PlayersPanel', () => {
  it('binds :show-turn-status on the full-card PlayersPanel', () => {
    expect(
      gameShellSource,
      'GameShell must pass showTurnStatus through to PlayersPanel — without the binding ' +
        'the prop exists on GameShell but changes nothing.',
    ).toMatch(/:show-turn-status="props\.showTurnStatus"/);
  });

  it('declares showTurnStatus with an explicit `true` default', () => {
    // Vue casts an absent Boolean prop to false, so without the stated default a game silently opts out.
    expect(
      gameShellSource,
      'showTurnStatus must default to true in withDefaults, or omitting it opts a game OUT.',
    ).toMatch(/showTurnStatus:\s*true/);
  });

  it('forwards the #player-token-extra slot down to PlayersPanel', () => {
    expect(
      gameShellSource,
      'GameShell must re-expose PlayersPanel\'s #player-token-extra slot, or no game can reach it.',
    ).toMatch(/<template #player-token-extra="\{ player \}">/);
    expect(gameShellSource).toMatch(/<slot\s+name="player-token-extra"/);
  });

  it('gives the forwarded slot the player it is for', () => {
    const block = gameShellSource.slice(
      gameShellSource.indexOf('<template #player-token-extra'),
      gameShellSource.indexOf('<template #player-stats'),
    );
    expect(block, 'the forwarded slot must bind :player, or content cannot differ per seat').toMatch(
      /:player="player"/,
    );
  });
});

describe('two-level slot forwarding reaches the real PlayersPanel', () => {
  const ShellLike = defineComponent({
    name: 'ShellLike',
    components: { PlayersPanel },
    props: {
      players: { type: Array as () => Player[], default: () => PLAYERS },
      showTurnStatus: { type: Boolean, default: true },
    },
    template: `
      <PlayersPanel
        :players="players"
        :player-seat="0"
        :due-seats="[0]"
        :show-turn-status="showTurnStatus"
      >
        <template #player-token-extra="{ player }">
          <slot name="player-token-extra" :player="player"></slot>
        </template>
      </PlayersPanel>`,
  });

  it('lands game content in the token column, per seat', () => {
    const wrapper = mount(ShellLike, {
      slots: {
        'player-token-extra': '<template #default="{ player }"><i class="p">{{ player.name }}</i></template>',
      },
    });
    expect(wrapper.findAll('.player-token-wrap .p').map(n => n.text())).toEqual(['Alice', 'Bob']);
  });

  it('shows the turn-status sentence when the shell does not opt out', () => {
    expect(mount(ShellLike).find('.turn-status').text()).toBe('Your move');
  });

  it('suppresses the sentence when the shell passes showTurnStatus=false', () => {
    const wrapper = mount(ShellLike, { props: { showTurnStatus: false } });
    expect(wrapper.find('.turn-status').exists()).toBe(false);
    expect(wrapper.find('.player-card.current').exists()).toBe(true);
    expect(wrapper.find('.turn-pulse').exists()).toBe(true);
  });
});
