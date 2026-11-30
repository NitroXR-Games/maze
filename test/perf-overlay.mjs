// Perf overlay: P toggles a renderer.info readout. It must be independent from
// HUD visibility (H hides debug chrome, P shows perf) and must never affect
// scoring or the game loop. Run: node test/perf-overlay.mjs
import { HUD } from '../src/HUD.js';
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
async function check(name, fn) {
  try { await fn(); pass++; console.log(`ok: ${name}`); }
  catch (e) { fail++; console.error(`FAIL: ${name}: ${e.message}`); }
}
function assert(c, m) { if (!c) throw new Error(m); }

function installDOM() {
  const classes = new Set();
  const body = {
    children: [],
    appendChild(el) { this.children.push(el); return el; },
    classList: {
      toggle(name, on) { if (on) classes.add(name); else classes.delete(name); },
      contains: (n) => classes.has(n),
    },
  };
  globalThis.document = {
    createElement: () => ({
      style: {}, textContent: '', id: '',
      appendChild() {}, addEventListener() {}, setAttribute() {}, focus() {},
    }),
    body,
  };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  return { body, classes };
}
function teardown() { delete globalThis.document; delete globalThis.localStorage; }

const fakeInfo = (overrides = {}) => ({
  render: { calls: 97, triangles: 63491, lines: 0, points: 0, ...overrides.render },
  memory: { geometries: 12, textures: 5, ...overrides.memory },
});

await check('perf overlay is off by default', () => {
  installDOM();
  try {
    const h = new HUD();
    assert(h.perfVisible === false, 'default should be off');
  } finally { teardown(); }
});

await check('togglePerf flips and returns the new state', () => {
  installDOM();
  try {
    const h = new HUD();
    assert(h.togglePerf() === true, 'first toggle should show');
    assert(h.perfVisible === true);
    assert(h.togglePerf() === false, 'second toggle should hide');
  } finally { teardown(); }
});

await check('updatePerf renders renderer.info counters', () => {
  installDOM();
  try {
    const h = new HUD();
    h.setPerfVisible(true);
    h.updatePerf(fakeInfo(), 0.016);
    const t = h.perfEl.textContent;
    assert(t.includes('draw calls 97'), `missing draw calls: ${t}`);
    assert(t.includes('triangles  63,491') || t.includes('triangles  63,491'.replace('  ', ' ')), `missing triangles: ${t}`);
    assert(t.includes('geoms 12'), `missing geoms: ${t}`);
    assert(t.includes('textures 5'), `missing textures: ${t}`);
  } finally { teardown(); }
});

await check('updatePerf does not write when hidden', () => {
  installDOM();
  try {
    const h = new HUD();
    let writes = 0;
    h.perfEl = { style: {}, set textContent(v) { writes++; this._v = v; }, get textContent() { return this._v || ''; } };
    h.updatePerf(fakeInfo(), 0.016);
    assert(writes === 0, `hidden perf overlay wrote ${writes} times`);
    h.setPerfVisible(true);
    h.updatePerf(fakeInfo(), 0.016);
    assert(writes > 0, 'visible perf overlay should write');
  } finally { teardown(); }
});

await check('perf overlay is independent from HUD visibility (H does not hide P)', () => {
  installDOM();
  try {
    const h = new HUD();
    h.setPerfVisible(true);
    h.updatePerf(fakeInfo(), 0.016);
    h.setVisible(false); // H
    // perfVisible state stays on, and the element is outside the HUD root
    assert(h.perfVisible === true, 'H must not turn perf off');
    h.setVisible(true);
    assert(h.perfVisible === true, 'perf still on after HUD returns');
  } finally { teardown(); }
});

await check('perf overlay never touches scoring state', () => {
  installDOM();
  try {
    const h = new HUD();
    h.recordStep({ x: 0, z: 0 });
    h.recordStep({ x: 1, z: 0 });
    const stepsBefore = h.steps;
    h.setPerfVisible(true);
    for (let i = 0; i < 20; i++) h.updatePerf(fakeInfo({ render: { calls: i } }), 0.016);
    h.togglePerf();
    h.togglePerf();
    assert(h.steps === stepsBefore, `steps changed: ${stepsBefore} -> ${h.steps}`);
  } finally { teardown(); }
});

await check('main.js edge-detects P like H', () => {
  const src = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert(/perfPressed\s*=\s*input\.togglePerf\s*&&\s*!gameLoop\._prevPerf/.test(src),
    'P is not edge-detected');
  assert(/_prevPerf\s*=\s*input\.togglePerf/.test(src), 'previous perf state never latched');
  assert(/hud\.updatePerf\(scene\.renderer\?\.info/.test(src), 'renderer.info not fed to HUD');
});

await check('index.html and HUD help mention P', () => {
  const hud = readFileSync(new URL('../src/HUD.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert(hud.includes('Perf: P'), 'HUD help line missing P');
  assert(html.includes('P — perf') || html.includes('P &mdash; perf'), 'index hint missing P');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
