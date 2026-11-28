// Runtime status pill.
//
// The page shipped a hardcoded "LIVE RUNTIME (cloud.nitroxr.com)" that never
// queried anything, so it said LIVE even when the Worker was down. This test
// exists to make sure it can never do that again - in either direction:
//
//   - it must not claim LIVE before a check has actually succeeded, and
//   - it must not stay LIVE after the Worker stops answering.
//
// The static HTML matters here as much as the JS: the markup is what a
// player sees for the moment before the first probe resolves.
// Run: node test/status-pill.mjs
import { StatusPill, defaultProbe, endpointHost, STATES } from '../src/StatusPill.js';
import { NitroXR } from '../src/nitroxr.js';
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
async function check(name, fn) {
  try { await fn(); pass++; console.log(`ok: ${name}`); }
  catch (e) { fail++; console.error(`FAIL: ${name}: ${e.message}`); }
}
function assert(c, m) { if (!c) throw new Error(m); }

// Minimal element stand-in: the pill only needs text, classes and an
// optional attribute hook.
function makeEl() {
  const classes = new Set();
  const attrs = {};
  return {
    textContent: '',
    attrs,
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
    },
    setAttribute: (k, v) => { attrs[k] = v; },
  };
}

const realFetch = globalThis.fetch;
const realEndpoint = NitroXR.Cloud.endpoint;
const realCheckHealth = NitroXR.Cloud.checkHealth;

function teardown() {
  globalThis.fetch = realFetch;
  NitroXR.Cloud.endpoint = realEndpoint;
  if (realCheckHealth === undefined) delete NitroXR.Cloud.checkHealth;
  else NitroXR.Cloud.checkHealth = realCheckHealth;
}

// ---------------------------------------------------------------------------
// The static page
// ---------------------------------------------------------------------------

await check('the shipped HTML does not claim LIVE before anything is checked', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const m = html.match(/<span[^>]*id="status-pill"[^>]*>([^<]*)<\/span>/);
  assert(m, 'no #status-pill element in index.html');
  assert(!/LIVE/i.test(m[1]),
    `the static pill text claims LIVE: "${m[1]}"`);
  assert(/CHECKING/i.test(m[1]),
    `the static pill should say it is still checking, got "${m[1]}"`);
  assert(/status-pill\s+checking/.test(html),
    'the static pill must ship in the checking state, not the live one');
});

await check('the page is no longer branded as a debugger', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert(!/NITROXR MAZE DEBUGGER/.test(html), 'the h1 still says DEBUGGER');
  assert(!/Debug Viewer/i.test(html), 'the document title still says Debug Viewer');
  assert(/<h1>NITROXR MAZE<\/h1>/.test(html), 'the h1 should be the game name');
  assert(/<title>NitroXR Maze<\/title>/.test(html), 'the title should be the game name');
});

// ---------------------------------------------------------------------------
// The pill's own states
// ---------------------------------------------------------------------------

await check('a fresh pill says CHECKING, not LIVE', () => {
  const el = makeEl();
  const pill = new StatusPill(el, { probe: async () => ({ ok: true }) });
  assert(pill.state === 'checking', `initial state was ${pill.state}`);
  assert(/CHECKING/i.test(el.textContent), `initial text was "${el.textContent}"`);
  assert(el.classList.contains('checking'), 'missing the checking class');
  assert(!el.classList.contains('live'), 'a fresh pill must not carry the live class');
});

await check('a healthy probe turns the pill LIVE', async () => {
  const el = makeEl();
  const pill = new StatusPill(el, { probe: async () => ({ ok: true, status: 200 }) });
  await pill.check();
  assert(pill.state === 'live', `state was ${pill.state}`);
  assert(el.classList.contains('live'), 'missing the live class');
  assert(/LIVE RUNTIME/.test(el.textContent), `text was "${el.textContent}"`);
});

await check('an unhealthy probe turns the pill OFFLINE', async () => {
  const el = makeEl();
  const pill = new StatusPill(el, { probe: async () => ({ ok: false, status: 500 }) });
  await pill.check();
  assert(pill.state === 'offline', `state was ${pill.state}`);
  assert(el.classList.contains('offline'), 'missing the offline class');
  assert(/OFFLINE/i.test(el.textContent), `text was "${el.textContent}"`);
});

await check('the live class is removed when the Worker goes down', async () => {
  // A pill that keeps a stale `live` class while reading OFFLINE is exactly
  // the half-truth this change exists to remove.
  const el = makeEl();
  let ok = true;
  const pill = new StatusPill(el, { probe: async () => ({ ok, status: 200 }) });
  await pill.check();
  assert(el.classList.contains('live'), 'precondition: should be live');
  ok = false;
  await pill.check();
  assert(pill.state === 'offline', 'state should be offline');
  assert(!el.classList.contains('live'), 'the stale live class survived');
  assert(el.classList.contains('offline'), 'the offline class was not applied');
});

await check('a probe that throws never rejects and reads OFFLINE', async () => {
  const el = makeEl();
  const pill = new StatusPill(el, { probe: async () => { throw new Error('boom'); } });
  await pill.check();
  assert(pill.state === 'offline', `state was ${pill.state}`);
});

await check('the host comes from the configured endpoint', async () => {
  const el = makeEl();
  NitroXR.Cloud.endpoint = 'https://staging.example.test';
  try {
    const pill = new StatusPill(el, { probe: async () => ({ ok: true }) });
    await pill.check();
    assert(el.textContent.includes('staging.example.test'),
      `pill text should name the configured host, got "${el.textContent}"`);
  } finally { teardown(); }
});

await check('a re-check does not flip the pill back to CHECKING', async () => {
  // A 60s poll that blanks the pill every minute would flicker on screen.
  const el = makeEl();
  let resolve = null;
  const pill = new StatusPill(el, {
    probe: () => new Promise(r => { resolve = r; })
  });
  // First check: healthy.
  let pending = pill.check();
  resolve({ ok: true });
  await pending;
  assert(pill.state === 'live', `state was ${pill.state}`);
  assert(!/CHECKING/i.test(el.textContent), `text was "${el.textContent}"`);

  // Second check: leave it in flight and confirm the pill still reads LIVE.
  pending = pill.check();
  assert(pill.state === 'live', `a pending re-check reset the pill to ${pill.state}`);
  assert(!/CHECKING/i.test(el.textContent), `text was "${el.textContent}"`);
  resolve({ ok: false });
  await pending;
  assert(pill.state === 'offline', `state was ${pill.state}`);
});

await check('concurrent checks do not pile up', async () => {
  let calls = 0;
  let release;
  const pill = new StatusPill(makeEl(), {
    probe: () => { calls++; return new Promise(r => { release = r; }); }
  });
  const a = pill.check();
  const b = pill.check();
  assert(calls === 1, `probe called ${calls} times, expected 1`);
  release({ ok: true });
  await Promise.all([a, b]);
});

await check('every state has a distinct label and class', () => {
  assert(STATES.length === 3, `expected 3 states, got ${STATES.length}`);
  const texts = new Set();
  for (const s of STATES) {
    const el = makeEl();
    const pill = new StatusPill(el, { probe: async () => ({ ok: true }) });
    pill.setState(s);
    assert(el.classList.contains(s), `state ${s} did not apply its class`);
    texts.add(el.textContent);
  }
  assert(texts.size === STATES.length, `labels are not distinct: ${[...texts].join(' | ')}`);
});

await check('the pill finds its element by id', () => {
  const el = makeEl();
  const prev = globalThis.document;
  globalThis.document = { getElementById: (id) => (id === 'status-pill' ? el : null) };
  try {
    const pill = new StatusPill();
    assert(pill.el === el, 'the pill did not bind to #status-pill');
  } finally {
    if (prev === undefined) delete globalThis.document;
    else globalThis.document = prev;
  }
});

// ---------------------------------------------------------------------------
// The probe itself
// ---------------------------------------------------------------------------

await check('the probe prefers the SDK', async () => {
  let called = 0;
  NitroXR.Cloud.checkHealth = async (timeout) => {
    called++;
    assert(timeout === 5000, `timeout was ${timeout}`);
    return { ok: true, status: 200 };
  };
  let fetched = 0;
  globalThis.fetch = async () => { fetched++; return new Response('{}'); };
  try {
    const r = await defaultProbe();
    assert(r.ok === true, `result was ${JSON.stringify(r)}`);
    assert(called === 1, `SDK probe called ${called} times`);
    assert(fetched === 0, 'the fallback fetch ran even though the SDK was available');
  } finally { teardown(); }
});

await check('the probe falls back to a direct fetch when the SDK is stale', async () => {
  // A CDN-cached old runtime has no checkHealth. The pill must still work.
  delete NitroXR.Cloud.checkHealth;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(url);
    return new Response(JSON.stringify({ ok: true, service: 'nitroxr-runtime-worker' }), { status: 200 });
  };
  try {
    const r = await defaultProbe();
    assert(r.ok === true, `result was ${JSON.stringify(r)}`);
    assert(calls.length === 1, `expected 1 fetch, got ${calls.length}`);
    assert(calls[0] === `${realEndpoint}/health`, `fetched ${calls[0]}`);
  } finally { teardown(); }
});

await check('the fallback does not treat a bare 200 as healthy', async () => {
  delete NitroXR.Cloud.checkHealth;
  globalThis.fetch = async () => new Response(JSON.stringify({ service: 'x' }), { status: 200 });
  try {
    const r = await defaultProbe();
    assert(r.ok === false, 'a 200 without `ok: true` must not read as healthy');
  } finally { teardown(); }
});

await check('the fallback reports a network failure as unhealthy', async () => {
  delete NitroXR.Cloud.checkHealth;
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
  try {
    const r = await defaultProbe();
    assert(r.ok === false, 'a network failure must not read as healthy');
    assert(r.status === 0, `status was ${r.status}, expected 0`);
  } finally { teardown(); }
});

await check('endpointHost survives a broken endpoint', () => {
  NitroXR.Cloud.endpoint = 'not a url';
  try {
    assert(typeof endpointHost() === 'string' && endpointHost().length > 0,
      'endpointHost must always return something printable');
  } finally { teardown(); }
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
