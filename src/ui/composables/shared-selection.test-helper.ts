import { Game, Player, Piece, Action, actionStep, subjectType, type GameOptions } from '../../engine/index.js';

export class Die extends Piece<WorkshopGame> {
  face = 1;
}

export class Tower extends Piece<WorkshopGame> {}

const BLUEPRINT_TOWER: Record<string, string> = { 'Fire Curtain': 'Chemical Works', 'Tar Slick': 'Chemical Works', 'Brass Loan': 'Bank' };

const COLORS = subjectType<string>({ name: 'Colors', onBoard: false, key: (color) => color, label: (color) => color });
export const DICE = subjectType<Die>({ name: 'Dice', onBoard: true, label: (die) => `${die.name} showing ${die.face}`, related: (die) => [COLORS.ref(die.name!)] });
export const TOWERS = subjectType<Tower>({ name: 'Towers', onBoard: true, label: (tower) => tower.name! });
const BLUEPRINTS = subjectType<string>({
  name: 'Blueprints',
  onBoard: false,
  key: (blueprint) => blueprint,
  label: (blueprint) => blueprint,
  within: (blueprint, ctx) => TOWERS.ref(ctx.game.first(Tower, BLUEPRINT_TOWER[blueprint])!),
});

const token = (die: Die) => `die:${die.id}`;

export class WorkshopGame extends Game<WorkshopGame, Player> {
  log: string[] = [];

  constructor(options: GameOptions) {
    super(options);
    for (const name of ['red', 'blue', 'green']) this.create(Die, name);
    for (const name of ['Chemical Works', 'Bank']) this.create(Tower, name);
    const dieOf = (value: string, ctx: { game: Game }) => ctx.game.getElementById(Number(value.slice('die:'.length))) as Die;
    this.registerActions(
      Action.create<WorkshopGame>('reroll').prompt('Reroll')
        .chooseElement('die', { elements: (ctx) => [...ctx.game.all(Die)], subject: DICE, disabled: (die) => (die.name === 'green' ? 'The green die is spent.' : false) })
        .execute(({ die }, ctx) => { ctx.game.log.push(`reroll ${die.name}`); }),
      Action.create<WorkshopGame>('draft').prompt('Draft')
        .chooseFrom('die', { choices: (ctx) => ctx.game.all(Die).map(token), subject: DICE.of(dieOf) })
        .execute(({ die }, ctx) => { ctx.game.log.push(`draft ${dieOf(die, ctx).name}`); }),
      Action.create<WorkshopGame>('upgrade').prompt('Upgrade')
        .chooseElement('tower', { elements: (ctx) => [...ctx.game.all(Tower)], subject: TOWERS })
        .execute(({ tower }, ctx) => { ctx.game.log.push(`upgrade ${tower.name}`); }),
      Action.create<WorkshopGame>('buyBlueprint').prompt('Buy a blueprint').group('Shop')
        .chooseFrom('blueprint', { choices: Object.keys(BLUEPRINT_TOWER), subject: BLUEPRINTS })
        .execute(({ blueprint }, ctx) => { ctx.game.log.push(`buy ${blueprint}`); }),
      Action.create<WorkshopGame>('trade').prompt('Trade').group('Shop')
        .chooseFrom('good', { choices: ['wood', 'ore'] })
        .execute(({ good }, ctx) => { ctx.game.log.push(`trade ${good}`); }),
      Action.create<WorkshopGame>('paint').prompt('Paint')
        .chooseFrom('color', { choices: ['red', 'blue', 'green'], subject: COLORS })
        .execute(({ color }, ctx) => { ctx.game.log.push(`paint ${color}`); }),
      Action.create<WorkshopGame>('placeDie').prompt('Place a die').group('Slots')
        .chooseFrom('slot', { choices: ['top', 'bottom'] })
        .chooseElement('die', { elements: (ctx) => [...ctx.game.all(Die)], subject: DICE })
        .execute(({ slot, die }, ctx) => { ctx.game.log.push(`place ${die.name} ${slot}`); }),
      Action.create<WorkshopGame>('pass').prompt('Pass')
        .execute((_, ctx) => { ctx.game.log.push('pass'); }),
    );
    this.setFlow({
      root: actionStep({
        actions: ['reroll', 'draft', 'upgrade', 'buyBlueprint', 'trade', 'paint', 'placeDie', 'pass'],
        player: (ctx) => ctx.game.getPlayer(1)!,
        repeatUntil: () => false,
        maxMoves: 20,
      }),
    });
  }
}

function dieVerb<G extends Game>(name: string, subject: typeof DICE, group: string[], disabled: (die: Die) => string | false = () => false) {
  return Action.create<G>(name).prompt(name[0]!.toUpperCase() + name.slice(1)).group(...group)
    .chooseElement('die', { elements: (ctx) => [...ctx.game.all(Die)], subject, disabled })
    .execute(() => {});
}

const firstSeatTakes = (actions: string[]) => actionStep({ actions, player: (ctx) => ctx.game.getPlayer(1)!, repeatUntil: () => false, maxMoves: 5 });

export class DiceTrayGame extends Game<DiceTrayGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    for (const name of ['red', 'blue']) this.create(Die, name);
    this.registerActions(dieVerb('reroll', DICE, ['Dice work']), dieVerb('keep', DICE, ['Dice work']));
    this.setFlow({ root: firstSeatTakes(['reroll', 'keep']) });
  }
}

export class DiceCupGame extends Game<DiceCupGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    for (const name of ['red', 'blue']) this.create(Die, name);
    this.registerActions(
      dieVerb('reroll', DICE, ['Dice']),
      dieVerb('keep', DICE, ['Dice', 'Hold'], (die) => (die.name === 'blue' ? 'The blue die is held.' : false)),
      dieVerb('turn', DICE, ['Dice', 'Hold']),
      dieVerb('flip', DICE, ['Dice', 'Hold']),
      Action.create<DiceCupGame>('placeDie').prompt('Place a die')
        .chooseFrom('slot', { choices: ['top', 'bottom'] })
        .chooseElement('die', { elements: (ctx) => [...ctx.game.all(Die)], subject: DICE })
        .execute(() => {}),
    );
    this.setFlow({ root: firstSeatTakes(['reroll', 'keep', 'turn', 'flip', 'placeDie']) });
  }
}

export const CUPS: typeof DICE = subjectType<Die>({
  name: 'Cups',
  onBoard: true,
  label: (cup) => cup.name!,
  within: (cup, ctx) => (cup.name === 'big' ? undefined : CUPS.ref(ctx.game.first(Die, 'big')!)),
});

export class NestedCupsGame extends Game<NestedCupsGame, Player> {
  constructor(options: GameOptions) {
    super(options);
    for (const name of ['big', 'small', 'tiny']) this.create(Die, name);
    this.registerActions(dieVerb('lift', CUPS, ['Cups']), dieVerb('tip', CUPS, ['Cups']));
    this.setFlow({ root: firstSeatTakes(['lift', 'tip']) });
  }
}

export class TenSidedGame extends Game<TenSidedGame, Player> {
  log: string[] = [];

  constructor(options: GameOptions) {
    super(options);
    for (const name of ['red', 'blue']) this.create(Die, name);
    const dieOf = (value: string, ctx: { game: Game }) => ctx.game.first(Die, value.split(':')[0])!;
    this.registerActions(
      Action.create<TenSidedGame>('draft').prompt('Draft')
        .chooseFrom('die', { choices: ['red:0', 'red:10', 'blue:3'], subject: DICE.of(dieOf) })
        .execute(({ die }, ctx) => { ctx.game.log.push(`draft ${die}`); }),
    );
    this.setFlow({ root: firstSeatTakes(['draft']) });
  }
}
