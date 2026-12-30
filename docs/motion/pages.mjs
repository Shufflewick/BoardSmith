// Writes a self-contained page for each film, and two with all of them: review.html, and thread.html for showing inside another page. Run: node docs/motion/pages.mjs <folder>
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [folder] = process.argv.slice(2);
if (folder === undefined) {
  console.error('Say which folder to write the pages to: node docs/motion/pages.mjs <folder>');
  process.exit(1);
}
const here = (name) => new URL(name, import.meta.url);
const read = (name) => readFileSync(here(name), 'utf8').trimEnd();

const films = [
  ['write-a-move-once', 'Write a move once', 'A move called “Play a card” is written once. Who: the seat in turn. Pick: a card of the same suit or rank as the pile. Then: it goes onto the pile. Four things come from it. The Action Panel lists the two cards that may be played. The board highlights the same two cards. A bot plays each one out many times and picks the best. Tests play them in random games. Then one rule changes, so that any eight may be picked too. The eight of clubs turns up in the panel, on the board, in the bot’s tries and in the test games, with nothing else rewritten.'],
  ['playable-before-its-pretty', 'Playable before it’s pretty', 'A game works from its rules alone, and a board of its own comes later. The rules are written first: hands are secret, match suit or rank, take turns, and the first to run out wins. There is no board yet. BoardSmith draws a table from the rules. Seat 2’s hand is a count of four. In the middle are the stock, a count of 43, and a pile that shows the 7 of hearts. At the bottom is your hand, each card with its name on it: the 9 of hearts, the 4 of clubs, the 7 of clubs and the King of spades. A line over the hand says to choose a ringed piece, and the 9 of hearts and the 7 of clubs have a ring. You play the 9 of hearts onto the pile. Seat 2 plays the 9 of spades. Now only the King of spades has a ring. Then you add a board of your own, with a wooden table and drawn cards. It takes the place of the plain table, and the same game goes on: the same pile and the same hand, with the King of spades lit up. You play it, and seat 2 answers with the 4 of spades, so your 4 of clubs lights up. Not one rule has changed.'],
  ['life-of-a-move', 'Life of a move', 'A move goes through six steps in order: who, when, picks, check, apply and after. Seat 1 plays a pair. Who: it is seat 1’s turn. When: it may make the move now. Picks: it chooses the seven of hearts and the seven of clubs. Check: the two cards are of one rank. Apply: the cards go onto the board, which has not changed until now. After: the turn passes to seat 2. Then seat 2 makes the same move but picks a nine and a four. Check stops it there, and seat 2 is told “Choose two cards of the same rank”. Its cards go back to its hand, and the board stays just as it was.'],
  ['hidden-information', 'Hidden information', 'The server holds every card, face up, and sees every hand. Each seat is sent its own three cards. Of other hands it is sent only a number, and its page draws that many card backs. A spectator is sent only numbers. Seat 1 draws the king of hearts, and the king is sent to seat 1. Seat 2 and the spectator are sent the number 4 instead, and one more card back appears on their pages. Lifting that back on seat 2’s page shows nothing under it, because the king was never sent.'],
  ['catching-a-leak', 'Catching a leak', 'A test looks for moves that give away hidden cards. Seat 1 holds a nine, a seven and a two. Seat 2’s hand and the deck are hidden from it. The rule lets seat 1 ask for any rank it holds, so it is offered a nine, a seven and a two. The test swaps two of the hidden cards: a nine from seat 2’s hand and a two from the deck. What seat 1 sees stays the same, and it is offered the same three moves, so the test passes. Then the rule is changed so that seat 2 must hold the rank too, which looks at a hand that seat 1 cannot see. Now seat 1 is offered only a two. The test swaps the same two cards again, and seat 1 is offered only a nine. The test fails and says “Seat 1 is offered something that depends on what it cannot see.”'],
  ['board-and-panel-in-sync', 'Board and panel in sync', 'The board and the Action Panel are two views of one move in progress. The move is “Play a card”: choose a card, then a pile of the same suit or rank. The hand is the nine of hearts, the seven of clubs, the two of spades and the king of spades. The board lights up the first three, and the panel lists the same three by name. Picking the seven on the board lights up both piles, and at the same moment the panel asks for a pile and lists both. Back in the panel clears the pick, on the board as well. Picking the nine in the panel lifts it on the board and lights up the left pile, the only one it may go to.'],
  ['undo-and-its-limits', 'Undo and its limits', 'Two seats plan at the same time. Seat 1 places a house and a tower, and seat 2 places a tree. Once a seat has made a move, it is shown Undo. Seat 1 presses it and takes back the tower, its last move, and seat 2’s tree stays put. Then seat 1 rolls a die. Nobody can take back a die roll, so it puts up a fence, and Undo goes from both seats. Seat 1 can take back neither the roll nor the house it placed before it. The die gets only as far as the fence. Seat 2’s tree came before the roll as well, so it stops at the fence too.'],
  ['two-players-at-once', 'Two players at once', 'Two seats act at nearly the same moment. Each may take the last tower or plant a tree. Seat 1 asks for the tower, and seat 2 asks for it a moment later. Seat 1’s move reaches the server first, so the tower goes to seat 1 and seat 2 can no longer take it. When seat 2’s move arrives, it is refused with the words “This move was made against an earlier step of the game. Look at the board again and choose again.” Next, seat 1 plants a tree, and seat 2 plants one at nearly the same moment. Seat 1’s tree changes nothing that seat 2 is offered, so seat 2’s move still goes through.'],
  ['how-a-bot-thinks', 'How a bot thinks', 'A bot plays seat 2 in a game where a card higher than the last one played scores a point. It sees only what its seat sees: its own four of hearts, eight of clubs and queen of diamonds, the backs of seat 1’s three cards, and the six of spades played last. The hidden cards are guessed. From each of its three moves a game is played forward at random, and a score says how well it went. Hundreds more games are tried, with new guesses each time, and the moves that score well are tried more often. The eight has been tried most, so the bot plays the eight. This is a search through the game’s own moves, not an AI model.'],
  ['edit-while-you-play', 'Edit while you play', 'A game is four moves in: a house, a tree, a tower and a tree. The rule that a tree scores one point is changed to two and saved, and the same four moves are played again under the new rule. Seat 2, who placed both trees, now has four points instead of two. Every move still fits, so the game carries on with a fifth. Then another rule is changed to allow no towers and saved. The tower, which was the third move, no longer fits, so it and the two moves after it are dropped.'],
  ['a-world-that-never-stops', 'A world that never stops', 'A world of many rooms, each stored on its own. Seat 1 walks from the Square to the Well, and only those two rooms are loaded. The world grows by twelve rooms, seat 1 walks back, and still only two are loaded. In the Square, seat 1 feeds the fire a log, which burns for 30 seconds. Both players leave and the clock runs on. When the time is up the Square is loaded, the fire goes out on its own, and the room is stored again. Seat 1 comes back and finds the fire out.'],
  ['real-time-in-lockstep', 'Real-time in lockstep', 'Three browsers each run the whole game. Seat 1 presses a key, and the relay, which runs no rules, passes that input to all three. Every browser runs the same step and gets the same board and the same checksum. On the next step the third browser gets a different board, and its checksum does not match. The relay pauses, takes the state the other two agree on, and gives it to the third browser. The boards match again, and play goes on: all three run one more step and get the same board and the same checksum.'],
  ['three-kinds-of-game', 'Three kinds of game', 'Three games side by side. In the table game, three seats take turns to put a piece on the board, and when the board is full the game is over. In the world, players walk in and out on both sides. When all of them have left, the days still pass and the trees grow. In the real-time game, three players and a ball all move at the same moment, and a clock counts the seconds. Then all three play at once, joined to one bar that stands for the rules you write.'],
  ['from-rulebook-to-game', 'From rulebook to game', 'Two paths of the same size lead from a rulebook or an idea to a finished game. By hand, you write the rules, play the game straight away, and add a board when you like. With AI help, a plan is drafted and you approve it, the game is built a piece at a time, and you playtest it along the way. Both paths end at a game with rules, tests and a board. AI is optional. The path by hand plays through once more, all the way to the finished game.'],
];

const unlisted = readdirSync(here('.')).filter((file) => file.endsWith('.js') && file !== 'stage.js' && !films.some(([name]) => file === `${name}.js`));
if (unlisted.length > 0) throw new Error(`Add ${unlisted.join(', ')} to the films in docs/motion/pages.mjs, each with its title and description, so that it gets a page.`);

const figure = ([name, title, words]) => `<figure class="bsm" data-film="${name}" aria-labelledby="${name}-title">
  <h2 class="bsm-title" id="${name}-title">${title}</h2>
  <figcaption class="bsm-words">${words}</figcaption>
  <svg class="bsm-art" aria-hidden="true"></svg>
  <div class="bsm-foot">
    <input class="bsm-scrub" type="range" aria-label="${title} timeline" autocomplete="off">
    <div class="bsm-buttons">
      <button class="bsm-play" type="button"></button>
      <div class="bsm-speeds" role="radiogroup" aria-label="Playback speed">
        ${[0.5, 1, 1.5].map((speed) => `<label><input type="radio" name="${name}-speed" value="${speed}" autocomplete="off"${speed === 1 ? ' checked' : ''}><span>${speed}×</span></label>`).join('')}
      </div>
    </div>
  </div>
  <ol class="bsm-captions" aria-hidden="true"></ol>
</figure>`;

const page = (title, shown, { heading = '', frame }) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${title}</title>
<style>
${read('stage.css')}
${frame}
</style>
</head>
<body>
<main>
${heading}${shown.map(figure).join('\n')}
</main>
${['stage', ...shown.map(([name]) => name)].map((name) => `<script>\n${read(`${name}.js`)}\n</script>`).join('\n')}
</body>
</html>
`;

const standing = `body { margin: 0; padding: 2rem 1rem; background: #FFFFFF; color: #181818; }
@media (prefers-color-scheme: dark) { body { background: #181818; color: #FFFFFF; } }
main { display: grid; grid-template-columns: minmax(0, 1fr); gap: 6rem; }
.page-title { max-width: 65rem; width: 100%; margin: 0 auto -3rem; font: bold 2rem/1.15 Georgia, serif; letter-spacing: -0.035em; }`;
// Shown inside another page, which brings its own background, width and padding.
const embedded = `body { margin: 0; }
/* The ends of a timeline's grip hang over its sides, which would otherwise let a phone scroll sideways. */
main { display: grid; grid-template-columns: minmax(0, 1fr); gap: 3.5rem; overflow-x: clip; }
.bsm { max-width: none; background: none; }`;

const name = 'BoardSmith motion graphics';
mkdirSync(folder, { recursive: true });
const write = (file, html) => writeFileSync(join(folder, `${file}.html`), html);
for (const film of films) write(film[0], page(film[1], [film], { frame: standing }));
write('review', page(name, films, { frame: standing, heading: `<h1 class="page-title">${name}</h1>\n` }));
write('thread', page(name, films, { frame: embedded }));
