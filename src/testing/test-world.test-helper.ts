import { Game, Player, Space, type GameOptions } from '../engine/index.js';
import { worldAction, type WorldDefinition } from '../world/index.js';
import { leaveNothing } from '../world/departure.test-helper.js';

export class Vault extends Space<VaultWorld> {
  // fallow-ignore-next-line unused-class-member
  keeper = '';
  // fallow-ignore-next-line unused-class-member
  codeword = '';
  // A string, not a count: a whole numeric attribute is a leak marker, so `0` would flag every id with a zero.
  tally = '';
}

class Commons extends Space<VaultWorld> {
  notice = 'The commons is quiet.';
}

export class VaultWorld extends Game<VaultWorld, Player> {
  constructor(options: GameOptions) {
    super(options);
    // Registered in the constructor: world mode has no handler re-bind on adoption, so grafted elements need it.
    this.registerElements([Vault, Commons]);
  }
}

const COMMONS = 'commons';
const vaultPartition = (seat: number): string => `vault:${seat}`;
export const codewordOf = (seat: number): string => `ORCHID-${seat}-KESTREL`;
export const keeperOf = (seat: number): string => `keeper-${seat}-WREN`;

export const SEATS = 3;

const stash = worldAction<VaultWorld>('stash')
  .prompt('Stash a coin')
  .needs((ctx) => [vaultPartition(ctx.player.seat)])
  .execute((_args, ctx) => {
    const vault = ctx.world.partition(vaultPartition(ctx.player.seat)) as Vault;
    vault.tally += '*';
    ctx.world.emit(
      vaultPartition(ctx.player.seat),
      { tally: vault.tally },
      `Seat ${ctx.player.seat} stashed a coin.`,
    );
  });

const post = worldAction<VaultWorld>('post')
  .prompt('Post a notice')
  .needs(() => [COMMONS])
  .execute((_args, ctx) => {
    const commons = ctx.world.partition(COMMONS) as Commons;
    commons.notice = `Seat ${ctx.player.seat} was here.`;
    ctx.world.emit(COMMONS, { notice: commons.notice });
  });

function resident<T>(room: T | undefined, name: string): T {
  if (room === undefined) throw new Error(`The vault fixture's "${name}" room is not resident.`);
  return room;
}

const inspect = worldAction<VaultWorld>('inspect')
  .prompt('Look in on a room')
  .chooseElement('room', {
    needs: ({ player }) => [COMMONS, vaultPartition(player.seat)],
    elements: ({ game, player }) => [
      resident(game.first(Commons, COMMONS), COMMONS),
      resident(game.first(Vault, `vault-${player.seat}`), `vault-${player.seat}`),
    ],
  })
  .quote(({ room }) => (room === undefined ? null : ['One look, free']))
  .execute(({ room }, ctx) => {
    ctx.world.emit(COMMONS, { inspected: room.name });
  });

export function vaultWorldBlock(): WorldDefinition {
  return {
    maxPlayers: SEATS,
    actions: [stash, post, inspect, leaveNothing],
    vacate: 'leave',
    view: (seat: number) => [COMMONS, vaultPartition(seat)],
    genesis: (game: Game) => {
      const roots: Record<string, Commons | Vault> = {
        [COMMONS]: game.create(Commons, 'commons'),
      };
      for (let seat = 1; seat <= SEATS; seat++) {
        roots[vaultPartition(seat)] = game.create(Vault, `vault-${seat}`, {
          keeper: keeperOf(seat),
          codeword: codewordOf(seat),
          tally: '',
        });
      }
      return roots;
    },
  } as WorldDefinition;
}

export function vaultBundle() {
  return {
    gameClass: VaultWorld,
    gameType: 'vault-world',
    displayName: 'Vault World',
    world: vaultWorldBlock(),
  };
}
