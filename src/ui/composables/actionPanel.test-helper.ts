// The player's saved choice, as useActionPanel stores it for every game.
export function turnActionPanelOn(): void {
  localStorage.setItem('boardsmith-preference:boardsmith:actionPanel', JSON.stringify('open'));
}
