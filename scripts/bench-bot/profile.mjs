export const SEARCH_PARTS = {
  restoreGame: 'rebuild',
  captureSnapshot: 'rebuild',
  cloneSearchGame: 'rebuild',
  resumeSearchGame: 'rebuild',
  saveCopyOf: 'rebuild',
  movesFor: 'legalMoves',
  makeSearchMove: 'apply',
  applyMoveToSearchGame: 'reapply',
  evaluateTerminalFromGame: 'scoring',
  sampleWorld: 'determinize',
};

export const PART_NAMES = ['rebuild', 'legalMoves', 'apply', 'reapply', 'scoring', 'determinize'];

export const STEP_METHOD = 'selectWithPath';

export const SCORED_METHOD = 'backpropagate';

export const LOOKUP_METHOD = '_finder';

function patch(object, name, wrap) {
  const original = object[name];
  if (typeof original !== 'function') {
    throw new Error(
      `The bot benchmark times ${typeof object === 'function' ? object.name : object.constructor.name}.${name}, which no longer exists. ` +
        'Update the method names in scripts/bench-bot/profile.mjs to match the code.',
    );
  }
  object[name] = wrap(original);
  return () => {
    object[name] = original;
  };
}

export async function measureSearch(targets, search, { profile, now = () => performance.now() }) {
  let steps = 0;
  let scored = 0;
  const parts = Object.fromEntries(PART_NAMES.map((part) => [part, 0]));
  const stack = [];
  let mark = 0;
  let lookupMs = 0;
  let lookupDepth = 0;

  const charge = () => {
    const at = now();
    if (stack.length > 0) parts[stack.at(-1)] += at - mark;
    mark = at;
  };

  const restores = [];
  try {
    restores.push(patch(targets.bot, STEP_METHOD, (original) => function (...args) {
      steps++;
      return original.apply(this, args);
    }));
    restores.push(patch(targets.bot, SCORED_METHOD, (original) => function (...args) {
      scored++;
      return original.apply(this, args);
    }));
    if (profile) {
      for (const [name, part] of Object.entries(SEARCH_PARTS)) {
        restores.push(patch(targets.bot, name, (original) => function (...args) {
          charge();
          stack.push(stack.at(-1) === 'reapply' ? 'reapply' : part);
          try {
            return original.apply(this, args);
          } finally {
            charge();
            stack.pop();
          }
        }));
      }
      restores.push(patch(targets.collection, LOOKUP_METHOD, (original) => function (...args) {
        const start = lookupDepth === 0 ? now() : undefined;
        lookupDepth++;
        try {
          return original.apply(this, args);
        } finally {
          lookupDepth--;
          if (start !== undefined) lookupMs += now() - start;
        }
      }));
    }

    const start = now();
    const result = await search();
    const ms = now() - start;
    return profile ? { result, steps, scored, ms, parts, lookupMs } : { result, steps, scored, ms };
  } finally {
    for (const restore of restores.reverse()) restore();
  }
}
