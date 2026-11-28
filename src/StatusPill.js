// Runtime status indicator.
//
// The page used to hardcode "LIVE RUNTIME (cloud.nitroxr.com)" in the markup.
// Nothing ever queried the Worker, so the pill said LIVE even when the
// Worker was down - a static label that lied. This module turns it into a
// real probe of GET /health.
//
// Three states, and the initial one is the important one: CHECKING. The
// static HTML must never claim LIVE before a check has actually succeeded,
// because "no answer yet" and "verified alive" are different facts.
import { NitroXR } from './nitroxr.js';

export const STATES = ['checking', 'live', 'offline'];

const TEXT = {
  checking: 'CHECKING RUNTIME…',
  live: 'LIVE RUNTIME ({host})',
  offline: 'RUNTIME OFFLINE ({host})'
};

// The endpoint the game is configured against, not a hardcoded host: the pill
// must name the server it actually probed.
export function endpointHost() {
  const endpoint = NitroXR?.Cloud?.endpoint;
  if (!endpoint) return 'cloud.nitroxr.com';
  try {
    return new URL(endpoint).host || 'cloud.nitroxr.com';
  } catch {
    return endpoint;
  }
}

// Prefers the SDK's Cloud.checkHealth(). The fallback exists for one reason:
// a stale runtime. A CDN-cached old bundle leaves `checkHealth` undefined, and
// an earlier version of this game shipped exactly that kind of silent
// version drift - the feature was there server-side and missing in the
// browser. Rather than leave the pill stuck on CHECKING forever, probe the
// endpoint directly. It still cannot say LIVE unless the Worker said so.
export async function defaultProbe(timeoutMs = 5000) {
  if (typeof NitroXR?.Cloud?.checkHealth === 'function') {
    return NitroXR.Cloud.checkHealth(timeoutMs);
  }
  const endpoint = NitroXR?.Cloud?.endpoint;
  if (!endpoint || typeof fetch !== 'function') {
    return { ok: false, status: 0, error: 'no health probe available' };
  }
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const response = await fetch(
      `${endpoint}/health`,
      controller ? { signal: controller.signal } : undefined
    );
    if (!response.ok) return { ok: false, status: response.status, service: null, error: `HTTP ${response.status}` };
    const body = await response.json();
    return { ok: body?.ok === true, status: response.status, service: body?.service ?? null, error: null };
  } catch (e) {
    return { ok: false, status: 0, service: null, error: e.message };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export class StatusPill {
  constructor(el = null, opts = {}) {
    this.el = el ?? (typeof document !== 'undefined' ? document.getElementById('status-pill') : null);
    this.timeoutMs = opts.timeoutMs ?? 5000;
    this.intervalMs = opts.intervalMs ?? 60000;
    this.probe = opts.probe ?? defaultProbe;
    this.state = 'checking';
    this.lastResult = null;
    this._timer = null;
    this._inFlight = false;
    this._onFocus = null;
    this._render();
  }

  setState(state) {
    if (!STATES.includes(state)) throw new Error(`unknown status state: ${state}`);
    this.state = state;
    this._render();
    return this.state;
  }

  _render() {
    if (!this.el) return;
    this.el.textContent = TEXT[this.state].replace('{host}', endpointHost());
    // Remove every state class first: a pill that keeps a stale `live` class
    // while showing OFFLINE is exactly the kind of half-truth this replaces.
    for (const s of STATES) this.el.classList.remove(s);
    this.el.classList.add(this.state);
    this.el.setAttribute?.('data-state', this.state);
  }

  // Never rejects. A status indicator that throws would take the game with
  // it; the worst case is a pill that says OFFLINE, which is safe.
  async check() {
    if (this._inFlight) return this.state;
    this._inFlight = true;
    try {
      const result = await this.probe(this.timeoutMs);
      this.lastResult = result ?? null;
      this.setState(result?.ok === true ? 'live' : 'offline');
    } catch (e) {
      this.lastResult = { ok: false, status: 0, error: e.message };
      this.setState('offline');
    } finally {
      this._inFlight = false;
    }
    return this.state;
  }

  // Kicks off the first check and schedules re-checks. The first check is NOT
  // awaited: the game must boot even when the Worker is unreachable.
  start() {
    if (this._timer) return this;
    this.check();
    this._timer = setInterval(() => this.check(), this.intervalMs);
    // A backgrounded tab can be asleep for minutes; re-check on return so
    // the pill reflects now, not when the tab was last foregrounded.
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      this._onFocus = () => this.check();
      window.addEventListener('focus', this._onFocus);
    }
    return this;
  }

  stop() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
    if (this._onFocus && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('focus', this._onFocus);
    }
    this._onFocus = null;
    return this;
  }
}
