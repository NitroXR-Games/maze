#!/usr/bin/env node
// Performance harness.
//
// There is no GPU in this environment (no /dev/dri, and headless Chromium
// cannot create a WebGL context), so this measures what does not need one:
// the size of the scene graph and the cost of the game's per-frame work.
//
//   node tools/perf/measure.mjs
//   node tools/perf/measure.mjs --level 3 --json
//
// The draw-call column is the WORST CASE (the top-down camera frames the
// whole maze, so every wall is inside the frustum and Three.js draws every
// one of them). The chase camera culls most of them away, but the top-down
// and orbit modes are exactly the case where the wall count hurts.
//
// The scene stub mirrors nitroxr-runtime client/src/index.js (createEntity /
// getEntity / removeEntity / clear) the same way test/audit.mjs does, so the
// entity counts match the browser.
import * as THREE from 'three';
import { Player } from '../../src/Player.js';
import { Sentinel } from '../../src/Sentinel.js';
import { MazeEngine } from '../../src/MazeEngine.js';
import { CameraRig } from '../../src/CameraRig.js';
import GameState from '../../src/GameState.js';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const LEVELS = arg('level') ? [Number(arg('level'))] : [1, 2, 3];
const FRAMES = Number(arg('frames', '400'));
const SEED = Number(arg('seed', '42'));
const AS_JSON = args.includes('--json');

const ASSET_BASE = 'https://games-assets.nitroxr.com/nitroxr-games/maze/models';
const CONFIG = { mazeWidth: 10, mazeHeight: 10, wallSize: 1.0, playerSpeed: 0.05, rotationSpeed: 0.03, lives: 3 };

// A wall cell is 1 x 0.96 x 1 (the model is a 1m plate scaled 8x in Y), so a
// bounding sphere of half the diagonal encloses it tightly.
const WALL_RADIUS = 0.86;
const VIEW_MODES = ['chase', 'firstperson', 'topdown', 'orbit'];

// --- scene stub (mirrors the runtime) ---------------------------------------
function makeScene() {
  const entities = new Map();
  const parent = { children: [] };
  const vec3 = () => ({ x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } });
  let created = 0;
  return {
    parent, entities, vec3,
    get createdCount() { return created; },
    rig: { position: vec3(), rotation: vec3() },
    camera: { fov: 75, aspect: 16 / 9, position: vec3(), rotation: { x: 0, y: 0, z: 0 }, lookAt: null },
    renderer: { xr: { isPresenting: false } },
    async createEntity(id, props = {}) {
      created++;
      const mesh = {
        name: id, isMesh: true, visible: true,
        position: { set() {} }, rotation: { y: 0 }, material: { color: { set() {} } }
      };
      parent.children.push(mesh);
      const entity = {
        id, position: [...(props.position ?? [0, 0, 0])], model: props.model,
        material: props.material ?? 'default', mesh,
        physics: { velocity: [0, 0, 0], mass: 1, isStatic: false, ...(props.physics ?? {}) },
        setPosition(p) { entity.position = [...p]; mesh.position.set(...p); },
        update(np) { Object.assign(entity, np); }
      };
      entities.set(id, entity);
      return entity;
    },
    getEntity(id) { return entities.get(id); },
    removeEntity(id) {
      const e = entities.get(id);
      if (e) { parent.children = parent.children.filter(c => c !== e.mesh); entities.delete(id); }
    },
    clear() {
      entities.forEach(e => { parent.children = parent.children.filter(c => c !== e.mesh); });
      entities.clear();
    }
  };
}

// --- GLB inspector ----------------------------------------------------------
// A GLB is a binary container: a 12-byte header, then chunks of
// [length, type, data]. The first chunk is the JSON. Counting the meshes a
// model draws with does not need a GLTF parser.
function parseGLB(buffer) {
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== 0x46546c67) throw new Error('not a GLB');
  let offset = 12;
  let json = null;
  while (offset < buffer.byteLength) {
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, start, length)));
    offset = start + length + ((4 - (length % 4)) % 4);
  }
  if (!json) throw new Error('no JSON chunk');
  return json;
}

// Draw calls for a node tree: every mesh instance is one draw call, and a
// mesh with several primitives is several draw calls.
function glbStats(json) {
  let drawCalls = 0;
  let triangles = 0;
  const walk = (nodeIndex) => {
    const node = json.nodes[nodeIndex];
    if (!node) return;
    if (node.mesh !== undefined) {
      const mesh = json.meshes[node.mesh];
      for (const prim of mesh.primitives) {
        drawCalls++;
        const count = prim.indices !== undefined
          ? json.accessors[prim.indices].count
          : json.accessors[prim.attributes.POSITION].count;
        triangles += count / 3;
      }
    }
    for (const child of node.children ?? []) walk(child);
  };
  for (const scene of json.scenes ?? []) for (const root of scene.nodes ?? []) walk(root);
  return { drawCalls, triangles };
}

async function inspectModel(name) {
  const res = await fetch(`${ASSET_BASE}/${name}.glb`);
  if (!res.ok) return null;
  const stats = glbStats(parseGLB(await res.arrayBuffer()));
  return { name, ...stats };
}

// How many walls does each desktop camera mode actually put in the frustum?
// This is the number three.js draws per eye; the top-down/orbit modes are the
// worst case because they frame the whole maze.
function measureVisibility(scene, maze, playerPos, playerRot) {
  const rig = new THREE.Group();
  const camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 1000);
  camera.position.set(0, 1.6, 0);
  rig.add(camera);
  scene.rig = rig;
  scene.camera = camera;
  const cameraRig = new CameraRig(scene, maze);

  const rows = [];
  for (const mode of VIEW_MODES) {
    cameraRig.setMode(mode);
    cameraRig.update(playerPos, playerRot);
    rig.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
    const projection = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const frustum = new THREE.Frustum().setFromProjectionMatrix(projection);
    let visible = 0;
    for (const wall of maze.walls) {
      const sphere = new THREE.Sphere(new THREE.Vector3(wall.x, 0.5, wall.z), WALL_RADIUS);
      if (frustum.intersectsSphere(sphere)) visible++;
    }
    rows.push({ mode, visible, total: maze.walls.length, wallTriangles: visible * (modelStats?.triangles ?? 0) });
  }
  return rows;
}

// --- measurement ------------------------------------------------------------
async function measureLevel(level) {
  GameState.currentLevel = level;
  GameState.hasWon = false;
  GameState.hasLost = false;

  const scene = makeScene();
  const maze = new MazeEngine(scene, CONFIG);
  const t0 = performance.now();
  await maze.generate(SEED);
  const generateMs = performance.now() - t0;

  const player = new Player(scene, CONFIG);
  await player.ready;

  // Worst case: the top-down camera frames the whole maze, so every wall is
  // in the frustum and every wall mesh is drawn.
  const wallDrawCalls = maze.walls.length * (modelStats?.drawCalls ?? 1);
  const wallTriangles = maze.walls.length * (modelStats?.triangles ?? 0);

  const input = { moveX: 0, moveZ: -1, turn: 0, deltaTime: 0.016 };

  // Warm up.
  for (let i = 0; i < 40; i++) {
    player.update(input, maze.walls, null);
    for (const s of maze.sentinels) s.update(player.position, maze.walls, 0.016);
  }

  let playerMs = 0;
  let sentinelMs = 0;
  const tStart = performance.now();
  for (let i = 0; i < FRAMES; i++) {
    const a = performance.now();
    player.update(input, maze.walls, null);
    const b = performance.now();
    for (const s of maze.sentinels) s.update(player.position, maze.walls, 0.016);
    const c = performance.now();
    playerMs += b - a;
    sentinelMs += c - b;
  }
  const totalMs = performance.now() - tStart;

  return {
    level,
    walls: maze.walls.length,
    entities: scene.entities.size,
    sceneMeshes: scene.parent.children.length,
    sentinels: maze.sentinels.length,
    drawCalls: wallDrawCalls + 1 + 1 + maze.sentinels.length, // walls + goal + player + sentinels
    // What the GPU has to process in the worst case (top-down sees it all).
    triangles: wallTriangles + (modelStats?.playerTriangles ?? 0) + (modelStats?.goalTriangles ?? 0),
    visibility: measureVisibility(scene, maze, { x: 1, z: 1 }, 0),
    generateMs: +generateMs.toFixed(2),
    playerMsPerFrame: +(playerMs / FRAMES).toFixed(4),
    sentinelMsPerFrame: +(sentinelMs / FRAMES).toFixed(4),
    gameLogicMsPerFrame: +(totalMs / FRAMES).toFixed(4),
    maxLogicFps: +(1000 / (totalMs / FRAMES)).toFixed(0)
  };
}

let modelStats = null;
async function main() {
  const wallModel = await inspectModel('maze_wall_concrete');
  const playerModel = await inspectModel('nitro_player_avatar');
  const goalModel = await inspectModel('maze_goal_portal');
  modelStats = {
    ...(wallModel ?? { drawCalls: 1, triangles: 0 }),
    playerTriangles: playerModel?.triangles ?? 0,
    goalTriangles: goalModel?.triangles ?? 0
  };

  const rows = [];
  for (const level of LEVELS) rows.push(await measureLevel(level));

  if (AS_JSON) {
    console.log(JSON.stringify({
      models: { wall: wallModel, player: playerModel, goal: goalModel },
      levels: rows
    }, null, 2));
    return;
  }

  console.log('\n=== NitroXR maze performance (no GPU: scene graph + CPU) ===');
  console.log(`seed ${SEED}, ${FRAMES} sampled frames`);
  console.log(`wall model: ${modelStats?.drawCalls ?? '?'} draw call(s), ${modelStats?.triangles ?? '?'} triangles each`);
  console.log(`player model: ${modelStats.playerTriangles} tris, goal model: ${modelStats.goalTriangles} tris\n`);
  const cols = ['level', 'walls', 'draw calls', 'triangles/frame', 'meshes', 'entities', 'gen ms', 'logic ms/frame'];
  const widths = [6, 7, 12, 16, 8, 10, 8, 15];
  console.log(cols.map((c, i) => c.padEnd(widths[i])).join(''));
  console.log('-'.repeat(84));
  for (const r of rows) {
    console.log([
      String(r.level).padEnd(widths[0]),
      String(r.walls).padEnd(widths[1]),
      String(r.drawCalls).padEnd(widths[2]),
      r.triangles.toLocaleString('en-US').padEnd(widths[3]),
      String(r.sceneMeshes).padEnd(widths[4]),
      String(r.entities).padEnd(widths[5]),
      String(r.generateMs).padEnd(widths[6]),
      String(r.gameLogicMsPerFrame).padEnd(widths[7])
    ].join(''));
  }
  console.log('\ndraw calls / triangles = worst case (top-down camera sees the whole maze).');
  console.log('logic ms = the game\'s own per-frame work: collision + sentinels.\n');

  console.log('=== walls inside the frustum, per camera mode (player at spawn) ===');
  console.log('level  mode          visible  of    %visible  wall tris/frame');
  console.log('-'.repeat(66));
  for (const r of rows) {
    for (const v of r.visibility) {
      console.log([
        String(r.level).padEnd(6),
        v.mode.padEnd(13),
        String(v.visible).padEnd(8),
        String(v.total).padEnd(5),
        `${((v.visible / v.total) * 100).toFixed(0)}%`.padEnd(9),
        v.wallTriangles.toLocaleString('en-US')
      ].join(' '));
    }
  }
  console.log('\nXR renders the scene once per eye, so double the triangle column.');
  console.log('First-person (the XR pose) sees a corridor\'s worth of walls; the');
  console.log('chase/top-down/orbit cameras see over the open-topped maze.\n');
}

main().catch((e) => { console.error(e); process.exit(1); });
