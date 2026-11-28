class GameState {
  constructor() {
    this.currentLevel = 1;
    this.maxLevels = 3;
    this.hasWon = false;
    // A run can end in defeat as well as victory. Until this existed, a
    // sentinel catch was only a respawn, so the sentinels could never cost
    // you anything and the game had no lose condition at all.
    this.hasLost = false;
    this.lives = 3;
    this.catches = 0;
    this.totalSteps = 0;
    this.startTime = Date.now();
  }

  nextLevel() {
    if (this.currentLevel < this.maxLevels) {
      this.currentLevel++;
      return true;
    }
    this.hasWon = true;
    return false;
  }

  setVictory() {
    this.hasWon = true;
    console.log("FINAL VICTORY: All levels complete!");
  }

  setDefeat() {
    this.hasLost = true;
    console.log(`RUN ENDED: caught ${this.catches} time(s).`);
  }

  // A catch costs one life. Returns the lives remaining, so the caller can
  // decide whether the run survives without re-reading the state.
  registerCatch() {
    this.catches++;
    if (this.lives > 0) this.lives--;
    return this.lives;
  }

  // A new run starts from scratch: level 1, full lives, no win, no loss.
  // Lives are per-run, not per-level: a run that survives level 2 on one
  // life is still a run with one life.
  resetRun(lives = 3) {
    this.currentLevel = 1;
    this.hasWon = false;
    this.hasLost = false;
    this.lives = lives;
    this.catches = 0;
    this.totalSteps = 0;
  }

  isGameOver() {
    return this.hasWon || this.hasLost;
  }
}

export default new GameState();
