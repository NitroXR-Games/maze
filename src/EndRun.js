// End-of-run handling.
//
// The rule that matters: ONLY a completed run is ranked. The leaderboard
// sorts ascending on elapsed time, so a run that ended in eight seconds
// because a sentinel caught you three times would otherwise sit at the top
// of the board. A defeated run is recorded nowhere - not on the board, not as
// a ghost.
//
// That rule lives here, in a module with no DOM and no SDK, so it can be
// tested directly. A comment in main.js would not survive the first
// refactor; a test does.

export const OUTCOME = {
  VICTORY: 'victory',
  DEFEAT: 'defeat'
};

export const CONTINUE = 'continue';

// A catch only ends the run when it takes the last life.
export function catchOutcome(livesRemaining) {
  return livesRemaining > 0 ? CONTINUE : OUTCOME.DEFEAT;
}

// The board ranks completed runs only.
export function isRanked(outcome) {
  return outcome === OUTCOME.VICTORY;
}

// Network work on the end screen must not wedge the game loop. The frame
// gate admits one frame at a time, so a hung upload would leave the player
// staring at a finished run whose restart button does nothing - the next
// frame is still waiting on the POST.
export async function withTimeout(promise, ms, label = 'operation') {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  try {
    // The race attaches a handler to `promise`, so a late rejection is
    // absorbed rather than surfacing as an unhandled rejection.
    return await Promise.race([Promise.resolve(promise), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export class EndRun {
  constructor({ submitScore, uploadGhost, showScreen, onError, timeoutMs = 5000 } = {}) {
    this.submitScore = submitScore;
    this.uploadGhost = uploadGhost;
    this.showScreen = showScreen;
    this.onError = onError ?? ((e) => console.error(e.message));
    this.timeoutMs = timeoutMs;
  }

  async finish(outcome, { seconds = 0, steps = 0, userId = null, catches = null } = {}) {
    const victory = outcome === OUTCOME.VICTORY;

    // The screen goes up BEFORE the network work. The player has finished;
    // they should not be watching a frozen maze while a POST resolves.
    this.showScreen?.({
      title: victory ? 'MAZE COMPLETE!' : 'RUN ENDED',
      seconds,
      steps,
      catches,
      tone: victory ? 'victory' : 'defeat'
    });

    if (!isRanked(outcome)) {
      // A defeated run is not submitted and not ghosted. As far as the board
      // is concerned, it never happened.
      return { outcome, submitted: false, ghosted: false };
    }

    if (typeof this.submitScore !== 'function') {
      return { outcome, submitted: false, ghosted: false };
    }

    let submitted = false;
    try {
      const result = await withTimeout(
        this.submitScore(userId, seconds, steps),
        this.timeoutMs,
        'score submission'
      );
      submitted = result !== false;
    } catch (e) {
      // A failed upload must not cost the player the run they finished.
      this.onError(e);
    }

    let ghosted = false;
    if (typeof this.uploadGhost === 'function') {
      try {
        await withTimeout(this.uploadGhost(userId), this.timeoutMs, 'ghost upload');
        ghosted = true;
      } catch (e) {
        this.onError(e);
      }
    }

    return { outcome, submitted, ghosted };
  }
}
