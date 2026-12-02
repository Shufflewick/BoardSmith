// No Playwright here so this is tested without a browser; the dev host closes its menu when the game frame takes focus (#610).

export interface DevHostMenu {
  pressItem(): Promise<unknown>;
  pressToggle(): Promise<unknown>;
  isOpen(): Promise<boolean>;
  isTaken(): Promise<boolean>;
  waitTaken(): Promise<void>;
}

export type PressWithin = (what: string, act: () => Promise<unknown>, meanwhile?: () => Promise<void>) => Promise<unknown>;

export function reopening(menu: DevHostMenu, pressWithin: PressWithin, what: string): () => Promise<void> {
  return async () => {
    if ((await menu.isTaken()) || (await menu.isOpen())) return;
    await pressWithin(`opening the menu for ${what}`, () => menu.pressToggle());
  };
}

export async function chooseFromMenu(menu: DevHostMenu, pressWithin: PressWithin, what: string): Promise<void> {
  await pressWithin(what, () => menu.pressItem(), reopening(menu, pressWithin, what));
  await menu.waitTaken();
  if (await menu.isOpen()) await pressWithin(`closing the menu after ${what}`, () => menu.pressToggle());
}
