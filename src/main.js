import { MazeEngine } from './MazeEngine.js';
import { Player } from './Player.js';
import { HUD } from './HUD.js';
import { CloudLeaderboard } from './CloudLeaderboard.js';
import { GhostManager } from './GhostManager.js';
import { AvatarSystem } from './AvatarSystem.js';
import { LevelEditor } from './LevelEditor.js';
import GameState from './GameState.js';
import { FrameGate } from './FrameGate.js';
import { CameraRig } from './CameraRig.js';
import { resolveCatches } from './Sentinel.js';
import { dailySeed } from './DailyChallenge.js';
import { Scoring } from './Scoring.js';
import { StatusPill } from './StatusPill.js';
import { EndRun, OUTCOME, catchOutcome } from './EndRun.js';
import { NitroXR, getPlayerId, AudioManager } from './nitroxr.js';

let config;
let scene, maze, player, hud, ghosts, avatars, editor, camRig, audio, statusPill, endRun;
const playerId = getPlayerId();

// Audio helper - module level so both start() and gameLoop() can access it.
// A registry entry is not proof a binary exists: the seed listed four audio
// assets whose R2 objects 404, so every level-up paid a failed fetch and a
// decode attempt on an HTML error page. Remember misses and never retry.
const AUDIO_UNAVAILABLE = new Set();

const playMusicTrack = async (assetId, options = {}) => {
  if (AUDIO_UNAVAILABLE.has(assetId)) return false;
  try {
    const { metadata } = await scene.assetResolver.resolve(assetId);
    if (!metadata.audio_url) throw new Error('no audio_url');
    const buf = await audio.loadAudio(metadata.audio_url);
    if (!buf) throw new Error('empty buffer');
    audio.crossfade(buf, options);
    return true;
  } catch (e) {
    AUDIO_UNAVAILABLE.add(assetId);
    console.warn(`Audio unavailable, not retrying: ${assetId} (${e.message})`);
    return false;
  }
}

// Seconds of post-catch invulnerability.
const CAUGHT_GRACE = 2;

// Lives per run. A sentinel catch costs one; at zero the run is over. The
// sentinel only appears from level 2, so level 1 is a tutorial that cannot
// be lost.
const DEFAULT_LIVES = 3;
let maxLives = DEFAULT_LIVES;

// Run timer. The old formula used `Date.now() - GameState.startTime`, where
// startTime was set when the GameState singleton was constructed at module
// load - so the clock ran through boot, asset fetches and level generation.
const scoring = new Scoring();

// Daily Challenge. The seeded generator existed but nothing ever called it,
// so the Mission Script's "same date, same maze" criterion was unreachable.
let dailyActive = false;

// True while a restart is rebuilding the maze. The frame gate protects
// level transitions that happen inside a frame; a restart is driven from a
// key press or a button, outside the loop, so it needs its own guard.
let restarting = false;

async function startDailyChallenge() {
  const seed = dailySeed();
  dailyActive = true;
  // A new attempt is a new run, not a continuation: fresh lives, fresh clock.
  GameState.resetRun(maxLives);
  scoring.reset();
  await initLevel(seed);
  if (hud) hud.flash(`Daily Challenge — day ${seed}`);
  console.log(`Daily Challenge: seed ${seed}`);
}

async function start() {
  scene = new NitroXR.Scene();
  // Only offer the VR button where WebXR actually exists; on desktop it
  // renders as a scary "VR NOT SUPPORTED" pill.
  try {
    if (await NitroXR.InputBridge.isXRSupported()) {
      await scene.enableVRButton?.();
    }
  } catch {
    // Desktop: no headset, keyboard loop still runs.
  }

  try {
    const response = await fetch('./config.json');
    config = await response.json();
  } catch (e) {
    console.error('Failed to load config:', e);
    config = { mazeWidth: 10, mazeHeight: 10, playerSpeed: 0.05, rotationSpeed: 0.03 };
  }

  // Lives are part of the run, not the level: a run that survives level 2 on
  // one life is still a run with one life.
  maxLives = Number.isFinite(config.lives) ? Math.max(1, Math.floor(config.lives)) : DEFAULT_LIVES;
  GameState.resetRun(maxLives);

  maze = new MazeEngine(scene, config);
  player = new Player(scene, config);
  await player.ready;
  hud = new HUD();
  ghosts = new GhostManager(scene);
  avatars = new AvatarSystem(player);
  editor = new LevelEditor(scene, maze, player);
  camRig = new CameraRig(scene, maze);
  hud.setView(camRig.label);
  bindViewToggle();
  bindRestart();

  // End-of-run handling. Every score submission goes through this one
  // object, so the rule "only a completed run is ranked" has a single
  // place to live. The game must never submit a score directly - that is
  // how a short, failed run ends up at the top of an ascending board.
  endRun = new EndRun({
    submitScore: (userId, seconds, steps) =>
      CloudLeaderboard.submitScore(userId, seconds, undefined, steps),
    uploadGhost: (userId) => ghosts.uploadGhost(userId),
    showScreen: (screen) => hud.showEndScreen(screen)
  });
  hud.onRestart = () => restartRun();

  // Runtime status pill. Deliberately NOT awaited: this is a GET /health
  // probe against the Worker, and the game must boot whether or not that
  // Worker answers. The pill starts grey and only turns green once the
  // Worker has actually said it is alive.
  statusPill = new StatusPill();
  statusPill.start();

  // Audio: start background music (will auto-resume on first user gesture)
  audio = new AudioManager();
  audio.ensureInitialized();
  
  await playMusicTrack('maze_awareness', { category: 'music', volume: 0.35, fade: 2 });

  await initLevel();
  // Scene.startLoop does not await the callback, so an async frame that awaits
  // a level transition would overlap with the next frame and run game logic
  // against a half-rebuilt maze. The gate skips instead of stacking.
  const gate = new FrameGate();
  scene.startLoop(input => gate.run(() => gameLoop(input)));
}

// V cycles the desktop camera. The runtime InputBridge has no view action, so
// the game binds it here; e.repeat guards against held-key cycling.
function bindViewToggle() {
  if (typeof window === 'undefined') return;
  window.addEventListener('keydown', e => {
    if (e.code !== 'KeyV' || e.repeat) return;
    if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    camRig.cycle();
    hud.setView(camRig.label);
  });

  // N starts the Daily Challenge (shared seed for the UTC day).
  window.addEventListener('keydown', e => {
    if (e.code !== 'KeyN' || e.repeat) return;
    if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    startDailyChallenge().catch(err => console.error('Daily challenge failed:', err));
  });
}

// R restarts a finished run. Only from the end screen: R mid-run would be an
// accidental reset (it sits next to the movement keys), and a mid-run reset
// would hand back the lives you just lost.
function bindRestart() {
  if (typeof window === 'undefined') return;
  window.addEventListener('keydown', e => {
    if (e.code !== 'KeyR' || e.repeat) return;
    if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    if (!GameState.isGameOver()) return;
    restartRun().catch(err => console.error('Restart failed:', err));
  });
}

// A new run: fresh maze, full lives, clock back to zero, no end screen.
// Everything the previous run touched has to be reset, or the new run
// inherits it - the step counter's baseline especially, which would
// otherwise measure the new run against the old run's last position.
async function restartRun() {
  if (restarting) return;
  restarting = true;
  try {
    hud.hideEndScreen();
    GameState.resetRun(maxLives);
    scoring.reset();
    hud.resetRun();
    await initLevel();
    hud.flash('New run — good luck');
  } catch (e) {
    console.error('Restart failed:', e);
  } finally {
    restarting = false;
  }
}

async function initLevel(seed = null) {
  scene.clear();
  ghosts.reset();
  await maze.generate(seed);
  maze.startWaves();
  player.position = { x: 1, z: 1 };
  player.rotation = Math.PI; // face away from the chase camera
  await player.respawn(); // scene.clear() detached the previous player body
  ghosts.recorder.reset();

  try {
    const scores = await CloudLeaderboard.getTopScores();
    const rival = scores.find(s => s.userId !== playerId);
    if (rival) await ghosts.loadGhost(rival.userId);
  } catch (e) {
    console.error('Ghost load failed:', e);
  }
}

async function gameLoop(input) {
  if (!config) return;
  if (GameState.isGameOver()) return; // Victory or defeat: stop the loop
  // A restart is rebuilding the maze. The frame gate protects transitions
  // that happen inside a frame; a restart comes from a key press or a
  // button, outside the loop, so it needs its own guard.
  if (restarting) return;
  // Start on the first playable frame, and only once: a level change calls
  // initLevel() but must not restart the clock.
  scoring.start();

  // Edge-triggered toggles: holding the key must not strobe modes.
  const togglePressed = input.toggleEditor && !gameLoop._prevToggle;
  const avatarPressed = input.changeAvatar && !gameLoop._prevAvatar;
  // Edge-detected here: a held key would otherwise re-save 60x a second.
  const savePressed = input.saveLayout && !gameLoop._prevSave;
  const loadPressed = input.loadLayout && !gameLoop._prevLoad;
  // Edge-detected: a held key would otherwise strobe the UI 60x a second.
  const hudPressed = input.toggleHud && !gameLoop._prevHud;
  gameLoop._prevHud = input.toggleHud;
  const perfPressed = input.togglePerf && !gameLoop._prevPerf;
  gameLoop._prevPerf = input.togglePerf;

  if (hudPressed) {
    const shown = hud.toggleVisible();
    // Only flash when the HUD is coming back, otherwise the flash is invisible.
    if (shown) hud.flash('UI shown');
  }
  if (perfPressed) {
    const shown = hud.togglePerf();
    hud.flash(shown ? 'Perf overlay on' : 'Perf overlay off');
  }
  gameLoop._prevToggle = input.toggleEditor;
  gameLoop._prevAvatar = input.changeAvatar;
  gameLoop._prevSave = input.saveLayout;
  gameLoop._prevLoad = input.loadLayout;

  if (togglePressed) {
    editor.toggleEditMode();
    hud.setEditMode(editor.isEditMode);
  }

  // Layout save/load are allowed outside edit mode too: a layout is worth
  // keeping even if the player never entered the editor.
  if (savePressed || loadPressed) {
    const layoutId = editor.defaultLayoutId || 'default';
    const result = savePressed
      ? await editor.saveLayout(layoutId)
      : await editor.loadLayout(layoutId);
    if (!result.ok) {
      hud.flash(`Layout ${savePressed ? 'save' : 'load'} failed: ${result.reason}`);
    } else if (savePressed) {
      hud.flash(result.cloud
        ? `Layout "${layoutId}" saved to Cloud`
        : `Layout "${layoutId}" saved locally (Cloud unavailable)`);
    } else {
      hud.flash(`Layout "${layoutId}" loaded from ${result.source}`);
    }
  }

  if (editor.isEditMode) {
    if (await editor.handleInput(input, player.position)) {
      hud.flash('Cell edited');
    }
  } else if (!camRig.blocksMovement) {
    // In XR, translate along the headset's heading so W moves where you are
    // looking, not where the avatar points. Desktop keeps the avatar basis.
    const heading = scene.isPresentingXR?.() ? scene.getViewYaw() : null;
    player.update(input, maze.walls, heading);
  }

  // Steps are whole cells travelled, not frames (frame-rate independent).
  hud.recordStep(player.position);
  ghosts.recordPosition(player.position);

  player.updateGrace(input.deltaTime ?? 0.016);
  maze.updateWaves(input.deltaTime ?? 0.016);
  maze.sentinels.forEach(sentinel => {
    sentinel.update(player.position, maze.walls, input.deltaTime ?? 0.016);
  });
  // Brief invulnerability plus a recall, so a sentinel that caught the player
  // cannot immediately re-catch them at the spawn cell.
  //
  // A catch costs a life. The last life ends the run - and a defeated run
  // is never submitted to the leaderboard, because the board ranks on
  // elapsed time and a short failed run would sit at the top of it.
  let caught = 0;
  let grace = CAUGHT_GRACE;
  resolveCatches(player, maze.sentinels, {
    grace: CAUGHT_GRACE,
    onCatch: (_sentinel, g) => { caught++; grace = g; }
  });
  for (let i = 0; i < caught; i++) {
    const livesLeft = GameState.registerCatch();
    if (catchOutcome(livesLeft) === OUTCOME.DEFEAT) {
      GameState.setDefeat();
      // Freeze the clock at the moment of the catch: the end screen shows
      // the time survived, not the time since the page loaded.
      const seconds = scoring.finalSeconds();
      await endRun.finish(OUTCOME.DEFEAT, {
        seconds, steps: hud.steps, catches: GameState.catches
      });
      // No early return: the frame finishes so the scene renders one last
      // time. The next frame stops at the isGameOver() guard.
    } else {
      hud.showCaught(grace, livesLeft);
    }
  }
  ghosts.update();

  if (avatarPressed) {
    avatars.cycleAvatar();
  }

  hud.update(input, player.position, player.rotation);

  if (maze.checkGoal(player.position)) {
    if (GameState.nextLevel()) {
      // Crossfade to next level theme
      // No per-level themes are registered yet, so keep the one track that
      // actually resolves. Re-add level themes here once their audio exists.
      await playMusicTrack('maze_awareness', { category: 'music', volume: 0.35, fade: 2 });
      await initLevel();
    } else if (!GameState.isGameOver()) {
      GameState.setVictory();
      // No victory stinger is registered yet; `loop:false` on an existing
      // track would also stop the music when the stinger ends.
      await playMusicTrack('maze_awareness', { category: 'music', volume: 0.35, fade: 1 });
      // Score IS the elapsed run time: a time trial ranks fastest-first via
      // the ascending leaderboard. Steps ride along as display metadata and
      // are deliberately not added in.
      const finalScore = scoring.finalSeconds();
      // The end screen goes up first; the submission happens behind it.
      await endRun.finish(OUTCOME.VICTORY, {
        seconds: finalScore, steps: hud.steps, userId: playerId
      });
    }
  }

  // Third-person follow: the headset owns the camera pose, so locomotion
  // moves the rig. Desktop players get the selected camera mode.
  camRig.update(player.position, player.rotation);

  // Perf overlay reads renderer.info (draw calls, triangles, geometries,
  // textures). Updated after scene.update() so the sample reflects this frame.
  hud.updatePerf(scene.renderer?.info, input.deltaTime ?? 0.016);

  scene.update(input.deltaTime ?? 0.016);
}

start().catch(e => console.error('Boot failed:', e));
