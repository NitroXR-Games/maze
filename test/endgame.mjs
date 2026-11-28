// End of run: a real lose condition, and a screen you can restart from.
//
// The game had neither. A sentinel catch was a respawn with a 2s grace and
// no further consequence, so the sentinels could never cost you anything;
// and victory was a one-line `display:block` that never cleared, leaving
// "reload the page" as the only way to play again.
//
// The rule this file exists to protect: ONLY A COMPLETED RUN IS RANKED. The
// leaderboard sorts ascending on elapsed time, so a run that ended in eight
// seconds because a sentinel caught you three times would otherwise sit at
// the top of the board.
// Run: node test/endgame.mjs
import { EndRun, OUTCOME, CONTINUE, catchOutcome, isRanked, withTimeout } from '../src/EndRun.js';
import { HUD } from '../src/HUD.js';
import GameState from '../src/GameState.js';
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
async function check(name, fn) {
  try { await fn(); pass++; console.log(`ok: ${name}`); }
  catch (e) { fail++; console.error(`FAIL: ${name}: ${e.message}`); }
}
function assert(c, m) { if (!c) throw new Error(m); }

// ---------------------------------------------------------------------------
// Lives
// ---------------------------------------------------------------------------

await check('a fresh run starts with full lives and no outcome', () => {
  GameState.resetRun(3);
  assert(GameState.lives === 3, `lives were ${GameState.lives}`);
  assert(GameState.catches === 0, `catches were ${GameState.catches}`);
  assert(GameState.hasWon === false, 'hasWon should be false');
  assert(GameState.hasLost === false, 'hasLost should be false');
  assert(GameState.isGameOver() === false, 'a fresh run must not be over');
});

await check('a catch costs a life and is counted', () => {
  GameState.resetRun(3);
  assert(GameState.registerCatch() === 2, 'lives should be 2');
  assert(GameState.registerCatch() === 1, 'lives should be 1');
  assert(GameState.registerCatch() === 0, 'lives should be 0');
  assert(GameState.catches === 3, `catches were ${GameState.catches}`);
});

await check('only the last life ends the run', () => {
  assert(catchOutcome(3) === CONTINUE, 'lives remaining must continue the run');
  assert(catchOutcome(1) === CONTINUE, 'one life left must continue the run');
  assert(catchOutcome(0) === OUTCOME.DEFEAT, 'no lives left must end the run');
});

await check('a defeat ends the run', () => {
  GameState.resetRun(1);
  GameState.registerCatch();
  GameState.setDefeat();
  assert(GameState.hasLost === true, 'hasLost should be true');
  assert(GameState.isGameOver() === true, 'a defeated run is over');
  assert(GameState.hasWon === false, 'a defeat is not a victory');
});

await check('resetRun clears a previous outcome', () => {
  GameState.setVictory();
  GameState.resetRun(3);
  assert(GameState.isGameOver() === false, 'the run should be live again');
  assert(GameState.currentLevel === 1, `level was ${GameState.currentLevel}`);
  assert(GameState.hasWon === false, 'hasWon should be cleared');
  assert(GameState.hasLost === false, 'hasLost should be cleared');
});

// ---------------------------------------------------------------------------
// The ranking rule
// ---------------------------------------------------------------------------

await check('only a victory is ranked', () => {
  assert(isRanked(OUTCOME.VICTORY) === true, 'a victory must be ranked');
  assert(isRanked(OUTCOME.DEFEAT) === false, 'a defeat must never be ranked');
});

await check('a DEFEATED RUN IS NEVER SUBMITTED', async () => {
  // The whole point. A short failed run on an ascending board would be the
  // fastest entry on the leaderboard.
  const calls = [];
  const endRun = new EndRun({
    submitScore: (...args) => { calls.push(['submit', ...args]); return true; },
    uploadGhost: (...args) => { calls.push(['ghost', ...args]); return true; },
    showScreen: () => calls.push(['screen'])
  });
  const result = await endRun.finish(OUTCOME.DEFEAT, {
    seconds: 8, steps: 12, catches: 3, userId: 'player_1'
  });
  assert(result.submitted === false, 'the result claims the run was submitted');
  assert(result.ghosted === false, 'a defeated run must not upload a ghost');
  const submitted = calls.filter(c => c[0] === 'submit');
  const ghosted = calls.filter(c => c[0] === 'ghost');
  assert(submitted.length === 0, `a defeated run submitted ${submitted.length} time(s)`);
  assert(ghosted.length === 0, `a defeated run uploaded ${ghosted.length} ghost(s)`);
  assert(calls.some(c => c[0] === 'screen'), 'the end screen still has to appear');
});

await check('a completed run IS submitted, with the seconds and the steps', async () => {
  const calls = [];
  const endRun = new EndRun({
    submitScore: (...args) => { calls.push(['submit', ...args]); return true; },
    uploadGhost: (...args) => { calls.push(['ghost', ...args]); return true; },
    showScreen: () => calls.push(['screen'])
  });
  const result = await endRun.finish(OUTCOME.VICTORY, {
    seconds: 42, steps: 137, userId: 'player_1'
  });
  assert(result.submitted === true, 'the result claims the run was not submitted');
  assert(result.ghosted === true, 'the ghost was not uploaded');
  const submit = calls.find(c => c[0] === 'submit');
  assert(submit, 'nothing was submitted');
  assert(submit[1] === 'player_1', `userId was ${submit[1]}`);
  assert(submit[2] === 42, `seconds were ${submit[2]}`);
  assert(submit[3] === 137, `steps were ${submit[3]}`);
});

await check('the end screen appears BEFORE the network work', async () => {
  // The player has finished. They should not watch a frozen maze while a
  // POST resolves.
  const order = [];
  const endRun = new EndRun({
    submitScore: async () => { order.push('submit'); return true; },
    uploadGhost: async () => { order.push('ghost'); return true; },
    showScreen: () => order.push('screen')
  });
  await endRun.finish(OUTCOME.VICTORY, { seconds: 10, steps: 5, userId: 'p' });
  assert(order[0] === 'screen', `the first thing that happened was ${order[0]}`);
});

await check('a failed submission does not cost the player the run', async () => {
  const screens = [];
  const errors = [];
  const endRun = new EndRun({
    submitScore: async () => { throw new Error('network down'); },
    uploadGhost: async () => { throw new Error('network down'); },
    showScreen: (s) => screens.push(s),
    onError: (e) => errors.push(e.message)
  });
  const result = await endRun.finish(OUTCOME.VICTORY, { seconds: 10, steps: 5, userId: 'p' });
  assert(screens.length === 1, 'the end screen did not appear');
  assert(result.submitted === false, 'a failed submission must not claim success');
  assert(errors.length === 2, `expected 2 errors, got ${errors.length}`);
});

await check('a hung submission cannot wedge the end screen', async () => {
  // The frame gate admits one frame at a time. A POST that never resolves
  // would leave the player on a finished run whose restart button does
  // nothing, because the next frame is still waiting on it.
  const endRun = new EndRun({
    submitScore: () => new Promise(() => {}), // never settles
    uploadGhost: () => new Promise(() => {}),
    showScreen: () => {},
    timeoutMs: 40,
    onError: () => {}
  });
  const started = Date.now();
  const result = await endRun.finish(OUTCOME.VICTORY, { seconds: 10, steps: 5, userId: 'p' });
  const elapsed = Date.now() - started;
  assert(result.submitted === false, 'a hung submission must not claim success');
  assert(elapsed < 2000, `the end screen took ${elapsed}ms to give up`);
});

await check('withTimeout rejects on a hung promise and passes through a good one', async () => {
  const good = await withTimeout(Promise.resolve('ok'), 100);
  assert(good === 'ok', 'a resolved promise should pass through');
  let failed = false;
  try {
    await withTimeout(new Promise(() => {}), 30, 'thing');
  } catch (e) {
    failed = /timed out/.test(e.message);
  }
  assert(failed, 'a hung promise should reject with a timeout');
});

// ---------------------------------------------------------------------------
// The end screen
// ---------------------------------------------------------------------------

// Minimal DOM stand-in for the HUD.
function installDOM() {
  const created = [];
  globalThis.document = {
    createElement: (tag) => {
      const el = {
        tagName: tag, textContent: '', style: {}, id: '', type: '',
        children: [], listeners: {},
        appendChild(c) { this.children.push(c); },
        addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); },
        setAttribute() {},
        focus() {},
      };
      created.push(el);
      return el;
    },
    body: { appendChild() {}, classList: { toggle() {}, contains: () => false } }
  };
  return created;
}
function teardown() { delete globalThis.document; }

await check('the end screen shows the run details', () => {
  installDOM();
  try {
    const hud = new HUD();
    hud.showEndScreen({ title: 'MAZE COMPLETE!', seconds: 42, steps: 137, tone: 'victory' });
    assert(hud.endEl.style.display === 'block', 'the end screen is not visible');
    assert(hud.endTitleEl.textContent === 'MAZE COMPLETE!', `title was "${hud.endTitleEl.textContent}"`);
    const detail = hud.endDetailEl.textContent;
    assert(detail.includes('42'), `the time is missing from "${detail}"`);
    assert(detail.includes('137'), `the steps are missing from "${detail}"`);
    assert(!/Caught/.test(detail), 'a victory must not claim catches');
  } finally { teardown(); }
});

await check('a defeat shows the catches and the defeat colour', () => {
  installDOM();
  try {
    const hud = new HUD();
    hud.showEndScreen({ title: 'RUN ENDED', seconds: 8, steps: 12, catches: 3, tone: 'defeat' });
    const detail = hud.endDetailEl.textContent;
    assert(detail.includes('Caught: 3'), `the catch count is missing from "${detail}"`);
    assert(hud.endTitleEl.style.color === '#ff6b6b', `the defeat colour was ${hud.endTitleEl.style.color}`);
    assert(hud.endEl.style.borderColor === '#ff6b6b', 'the border should match the tone');
  } finally { teardown(); }
});

await check('the end screen can be dismissed', () => {
  installDOM();
  try {
    const hud = new HUD();
    hud.showEndScreen({ title: 'RUN ENDED', seconds: 8, steps: 12, tone: 'defeat' });
    hud.hideEndScreen();
    assert(hud.endEl.style.display === 'none', 'the end screen is still visible');
  } finally { teardown(); }
});

await check('the restart button calls back', () => {
  installDOM();
  try {
    const hud = new HUD();
    let restarts = 0;
    hud.onRestart = () => { restarts++; };
    hud.restartBtn.listeners.click.forEach(fn => fn());
    assert(restarts === 1, `the button fired ${restarts} times`);
  } finally { teardown(); }
});

await check('a new run clears the step counter and its baseline', () => {
  installDOM();
  try {
    const hud = new HUD();
    // Walk three cells, then leave a fraction of a cell in the carry.
    for (const x of [0, 1, 2, 3]) hud.recordStep({ x, z: 0 });
    hud.recordStep({ x: 3.4, z: 0 });
    assert(hud.steps === 3, `precondition: ${hud.steps} steps`);

    hud.resetRun();
    assert(hud.steps === 0, `steps were ${hud.steps}`);
    assert(hud._carry === 0, `carry was ${hud._carry}`);
    assert(hud._lastPos === null, 'the old run left a position behind');

    // The first movement of the new run must be measured from the new run's
    // own start, not from where the old run ended.
    for (const x of [0, 1, 2]) hud.recordStep({ x, z: 0 });
    assert(hud.steps === 2, `the new run counted ${hud.steps} steps, expected 2`);
  } finally { teardown(); }
});

// ---------------------------------------------------------------------------
// How the game wires it
// ---------------------------------------------------------------------------

await check('the game has exactly one place that submits a score', () => {
  // A second call site is how a defeated run ends up on the board.
  const src = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  const submitCalls = src.match(/CloudLeaderboard\.submitScore/g) || [];
  assert(submitCalls.length === 1,
    `main.js calls CloudLeaderboard.submitScore ${submitCalls.length} times; every submission must go through EndRun`);
  assert(/endRun\.finish\(OUTCOME\.DEFEAT/.test(src), 'the defeat path does not go through EndRun');
  assert(/endRun\.finish\(OUTCOME\.VICTORY/.test(src), 'the victory path does not go through EndRun');
});

await check('R restarts only from the end screen', () => {
  const src = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  const handler = src.match(/e\.code !== 'KeyR'[\s\S]{0,400}?\n  \}\);/);
  assert(handler, 'no KeyR handler found');
  assert(/isGameOver\(\)/.test(handler[0]),
    'R must be refused unless the run has actually ended');
});

await check('a restart cannot run against a half-built maze', () => {
  const src = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  // Scope the assertion to the game loop. restartRun() has a guard with the
  // same wording ("if (restarting) return"), so a whole-file search would
  // pass even with the loop's guard deleted.
  const loop = src.match(/async function gameLoop\([\s\S]*?\n\}\n/);
  assert(loop, 'gameLoop not found in main.js');
  assert(/if \(restarting\) return;/.test(loop[0]),
    'the game loop does not guard against a restart in progress');
});

await check('the end screen survives the H toggle', () => {
  // It is game state, not debug chrome - the same rule the victory banner
  // followed.
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const block = html.match(/body\.hud-hidden[^{]*\{[^}]*\}/g) || [];
  const joined = block.join('\n');
  assert(joined.length > 0, 'no hud-hidden CSS rule found');
  assert(!joined.includes('nitro-end-screen'),
    'the end screen is hidden by the debug toggle; it is game state');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
