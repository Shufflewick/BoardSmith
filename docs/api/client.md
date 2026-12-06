# boardsmith/client

> The dev-host driver, the shell's audio service, touch controls, and the state types a host sends.

## When to Use

A game does not connect to a server itself. A host (ShufflewickPub in
production, `boardsmith dev` locally) mounts `GameShell` in an iframe and feeds
it state over postMessage. Opened directly, outside a host, `GameShell` shows one
sentence saying how to run the game.

Import from `boardsmith/client` when you want to:

- drive a running `boardsmith dev` host from a script (`createDevHostClient`),
- control the shell's sounds (`audioService`),
- put a touch D-pad and action button over the game's view and place them by the player's handedness (`createTouchDpad`, `createTouchActionButton`, `handedness`), or
- type the state a board receives (`GameState`, `PublicFlowState`; the seat's own state is `PlayerGameState` from `boardsmith/session`).

## Exports

### Functions

- `createDevHostClient(url, options?)` - A WebSocket client for the `boardsmith dev` host. See [Agent control](../agent-control.md#createdevhostclient--drive-the-dev-host-from-node).
- `applyViewPatch(held, patch)`, from `boardsmith/view-patch` (#1624), which imports nothing, so a page compiles none of the engine - The seat view a pushed `patch` turns the view a page holds into, unchanged parts shared with `held` (#1616). A page relaying pushed state to `GameShell` keeps the whole view, replaces it with what this returns on every `game_state` carrying a `patch`, and relays the frame to `GameShell` with the `patch` in place of `view` (#1629); `GameShell` applies it to the view it holds and, when it does not hold the patch's base, posts `request-state`, which the page answers with the whole view it keeps. It returns `undefined` when the page does not hold the view the patch was made against (it missed a push): ask the host for the whole view. See [Session](./session.md).

### Audio

- `audioService` - The shell's notification sounds (the "your turn" chime).

### Touch controls

- `createTouchDpad(options?)` - A four-direction touch D-pad, or with `{ diagonals: true }` an eight-direction one, drawn as pointed arms or with `{ arms: 'square' }` as square keys, plain DOM, so it works over a canvas or inside any UI. Returns `{ element, held, read, show, destroy }`.
- `createTouchActionButton({ label, onChange? })` - A round touch button showing the game's label, plain DOM like the D-pad. Returns `{ element, pressed, read, show, destroy }`.
- `handedness` - The player's handedness, `'right'` or `'left'`, a setting saved in this browser for every BoardSmith game: `get()`, `set(value)` and `onChange(listener)`.

### Types

- `DevHostClient`, `DevHostClientOptions`, `DevHostLobbyReply`, `DevHostStateReply`, `DevHostInboundMessage` - The dev-host client and its replies
- `DevHostSeatInfo` - One lobby seat, the host's own `LobbySeat`: `seat`, `held`, `mine`, `name`, `color`, `connected`, `bot` and `playerOptions`
- `GameState` - What a host sends one seat: `{ flowState, state, playerSeat, isSpectator }`, where `state` is the seat's own `PlayerGameState` from `boardsmith/session` (`players`, `view`, `isMyTurn`, `actionMetadata`, `messages`, ...)
- `PublicFlowState` - What a seat is told of the flow
- `AudioServiceOptions` - Audio service options
- `DpadDirection`, `DpadDirections`, `TouchDpad`, `TouchDpadOptions`, `DiagonalTouchDpadOptions`, `TouchActionButton`, `TouchActionButtonOptions`, `Handedness` - The touch controls' types

## Examples

### Driving the dev host

<!-- typecheck: game scripts/drive.ts -->
```typescript
import { createDevHostClient } from 'boardsmith/client';

const client = createDevHostClient('ws://localhost:5173/__boardsmith/ws');
await client.opened;
client.hello();
const state = await client.getState();
```

### Audio Service

`GameShell` initialises the service and plays the turn chime itself. Every
game's controls menu has a "Sound" switch and a "Volume" slider in
"Preferences", in GameShell and WorldShell, that set it. The settings are saved
in this browser for every BoardSmith game. A game that makes its own sound reads
them when it plays, and can change them or follow a change:

<!-- typecheck: game src/ui/sound.ts -->
```typescript
import { audioService } from 'boardsmith/client';

audioService.setEnabled(false);   // mute
audioService.setVolume(0.5);      // 0..1; persisted for the next visit
audioService.isEnabled();         // read back
audioService.getVolume();
const off = audioService.onChange(() => { /* settings changed */ });
off();                            // stop listening
```

Browsers play no sound until the player has clicked or pressed a key in the
game, and after that every sound plays. When the browser blocks the turn chime,
`audioService` warns in the console. A host page that frames the game from
another origin gives its iframe `allow="autoplay"`, so the player's clicks on
the host page count too. Without it, sound waits for the first click inside the
game frame. `boardsmith dev` serves its frame from the same origin as its host page, so
it needs no `allow`.

### Touch D-pad

`createTouchDpad` makes the control and the game places it: append `element`
over its view and position and size it with its style (it starts 144px
square). The pad follows the one touch that starts on it, so the player can
hold a direction with one thumb and press another control with the other.
Sliding across the pad changes direction, and the touch keeps steering after it
slides off the pad. Its gestures never scroll or zoom the page or open a menu.
The held direction clears when the touch lifts or is cancelled, when the page
goes into the background, and when the control is destroyed or taken off the
page.

`onChange` hears each change of direction, and `held` is the direction held
now. Read input with `read()`, once per sample: it answers the held direction
or, when none is held, a direction tapped since the last read, so a tap shorter
than one game step still moves. Restyle the arms with the CSS variables
`--bs-dpad-fill`, `--bs-dpad-held` and `--bs-dpad-stroke`.

The arms are pointed and meet in an X at the centre. Made with
`createTouchDpad({ arms: 'square' })`, the pad draws four square keys around
an empty centre square instead, so the game's own background shows through
the middle. The shape only changes the drawing: a touch anywhere in the pad
steers it the same way, and `arms` works with `diagonals`.

By default a touch holds one direction, the one along the nearer axis. Made
with `createTouchDpad({ diagonals: true })`, the pad splits into eight equal
slices, and a touch in a corner slice holds the two directions beside it.
Its `onChange`, `held` and `read()` then give `DpadDirections`: one direction,
such as `['up']`, or a vertical and a horizontal one, such as `['up', 'right']`,
and `show()` takes the same and lights both arms. A quick diagonal tap reads
once as both directions; two separate taps between reads read as the later
one, never as a diagonal.

Under `RealtimeShell`, the page's input comes from the shell's one input state,
not from `read()`: put the pad in the shell's `#touch-controls` slot, pass
`onChange` to the slot's `hold` (it takes a diagonal's two directions as one
list) and draw its `held` with `show(direction)`, so the pad lights the direction the page holds
from any key, panel button or touch (see realtime-games.md, The page). The
action button's `show(pressed)` does the same.
The shell counts every press since the last step, so a slide from Up to
Right within one step reaches its `input` as both, where `read()` alone gives
Right.

`handedness` is a BoardSmith setting, so a player chooses it once for every
game. A right-handed player gets movement under the left thumb. The choice is
kept across reloads. Under `RealtimeShell`, place the controls by
`useHandedness()` from `boardsmith/ui`, and the controls menu offers the choice
under Preferences (see realtime-games.md, Slots); elsewhere the game shows the
choice and calls `handedness.set`.

<!-- typecheck: game src/ui/dpad.ts -->
```typescript
import { createTouchDpad, handedness } from 'boardsmith/client';

const dpad = createTouchDpad();
document.body.append(dpad.element);
Object.assign(dpad.element.style, { position: 'fixed', bottom: '16px' });

function place(): void {
  const left = handedness.get() === 'right';
  dpad.element.style.left = left ? '16px' : '';
  dpad.element.style.right = left ? '' : '16px';
}
place();
handedness.onChange(place);

// In startRealtime's options: readInput: () => dpad.read()
```

### Touch action button

`createTouchActionButton` makes a round button (88px across) showing the
game's `label`, and the game places it like the D-pad. It follows the one touch
that starts on it, so a player can hold a direction on the D-pad with one
thumb and press the button with the other. The press releases when that touch
lifts or is cancelled, when the page goes into the background, and when the
button is destroyed or taken off the page, and its gestures never scroll or
zoom the page or open a menu.

`onChange` hears `true` on a press and `false` on its release or cancellation,
and `pressed` says whether it is pressed now. `read()`, once per sample,
answers `true` while the button is pressed and once for a tap that started and
ended since the last read; a cancelled touch counts as no tap. The game decides
what a press does, whether holding repeats it, and when it can act again.
Restyle it with `--bs-action-fill`, `--bs-action-held`, `--bs-action-stroke`
and `--bs-action-text`.

<!-- typecheck: game src/ui/action-button.ts -->
```typescript
import { createTouchActionButton, createTouchDpad, handedness } from 'boardsmith/client';

const dpad = createTouchDpad();
const push = createTouchActionButton({ label: 'Push' });
document.body.append(dpad.element, push.element);
for (const control of [dpad, push]) {
  Object.assign(control.element.style, { position: 'fixed', bottom: '16px' });
}

function place(): void {
  const right = handedness.get() === 'right';
  dpad.element.style.left = right ? '16px' : '';
  dpad.element.style.right = right ? '' : '16px';
  push.element.style.right = right ? '16px' : '';
  push.element.style.left = right ? '' : '16px';
}
place();
handedness.onChange(place);

// In startRealtime's options: readInput: () => ({ move: dpad.read(), push: push.read() })
```

## See Also

- [Agent control](../agent-control.md) - Driving `boardsmith dev` from a script
- [boardsmith/session](./session.md) - Session management
- [UI Components Guide](../ui-components.md) - Building game UIs
