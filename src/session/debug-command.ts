import type { Game } from '../engine/element/game.js';
import { Space } from '../engine/element/space.js';
import { childrenChanged } from '../engine/element/cell-index.js';

interface MoveCommand {
  type: 'MOVE';
  elementId: number;
  destinationId: number;
  position?: 'first' | 'last';
}

interface ShuffleCommand {
  type: 'SHUFFLE';
  spaceId: number;
}

interface ReorderChildCommand {
  type: 'REORDER_CHILD';
  elementId: number;
  targetIndex: number;
}

export type GameCommand = MoveCommand | ShuffleCommand | ReorderChildCommand;

export interface CommandResult {
  success: boolean;
  error?: string;
}

export function executeDebugCommand(game: Game, command: GameCommand): CommandResult {
  try {
    switch (command.type) {
      case 'MOVE':
        return executeMove(game, command);
      case 'SHUFFLE':
        return executeShuffle(game, command);
      case 'REORDER_CHILD':
        return executeReorderChild(game, command);
      default: {
        // `command` is `never` here only while every GameCommand has a case, so a new command without one stops compiling (#52).
        const unhandled: never = command;
        return { success: false, error: `Unknown command type: ${(unhandled as GameCommand).type}` };
      }
    }
  } catch (err) {
    // The thrown text is shown: debug commands run only where the host turned debugging on, for the author (#1045).
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function executeMove(game: Game, command: MoveCommand): CommandResult {
  const element = game.getElementById(command.elementId);
  if (!element) {
    return { success: false, error: `Element not found: ${command.elementId}` };
  }
  const destination = game.getElementById(command.destinationId);
  if (!destination) {
    return { success: false, error: `Destination not found: ${command.destinationId}` };
  }
  element.moveToInternal(destination, command.position);
  return { success: true };
}

function executeShuffle(game: Game, command: ShuffleCommand): CommandResult {
  const space = game.getElementById(command.spaceId);
  if (!space) {
    return { success: false, error: `Space not found: ${command.spaceId}` };
  }
  if (!(space instanceof Space)) {
    return {
      success: false,
      error: `Element ${space.id} ("${space.name}") is not a space, so it has no children to shuffle. Shuffle the space that holds it.`,
    };
  }
  space.shuffleInternal();
  return { success: true };
}

function executeReorderChild(game: Game, command: ReorderChildCommand): CommandResult {
  const element = game.getElementById(command.elementId);
  if (!element) {
    return { success: false, error: `Element not found: ${command.elementId}` };
  }
  const parent = element.parent;
  if (!parent) {
    return { success: false, error: `Element has no parent` };
  }
  const children = parent._t.children;
  const currentIndex = children.indexOf(element);
  if (currentIndex === -1) {
    return { success: false, error: `Element not found in parent's children` };
  }
  const { targetIndex } = command;
  if (!Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex >= children.length) {
    return {
      success: false,
      error: `Invalid target index: ${targetIndex}. Use a whole number from 0 to ${children.length - 1}.`,
    };
  }
  children.splice(currentIndex, 1);
  children.splice(targetIndex, 0, element);
  childrenChanged(parent);
  return { success: true };
}
