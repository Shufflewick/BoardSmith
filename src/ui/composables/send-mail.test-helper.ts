import type { PickChoicesResult } from './useActionControllerTypes.js';
import { Action, type Game } from '../../engine/index.js';

export const PEOPLE = ['Player 3', 'Player 30', 'Player 4'];

export function recipientChoices(to: unknown): NonNullable<PickChoicesResult['choices']> {
  const prefix = String(to ?? '');
  return PEOPLE.filter((p) => p.startsWith(prefix)).map((p) => ({ value: p, display: p }));
}

export function mailPicks<G extends Game>() {
  return Action.create<G>('sendMail')
    .chooseFrom('to', { choices: ['Player 3', 'Player 4'] })
    .chooseFrom('recipient', {
      dependsOn: 'to',
      optional: 'Anyone of that name',
      choices: (ctx) => PEOPLE.filter((p) => p.startsWith(String(ctx.args.to ?? ''))),
    });
}
