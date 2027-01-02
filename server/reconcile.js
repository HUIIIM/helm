// Turns source readings into the response, and keeps one rule for every adapter:
//
//   A source that could not be read says nothing about its objects.
//
// - Reading failed (rejected, timed out, malformed, or not declared complete): the objects of that source keep their last
//   known value and its original time, and the surface is marked read_ok:false (the app shows it gray). Nothing is removed.
// - Reading succeeded as a whole (complete:true): an object that was known before and is absent now is recorded as removed,
//   by name, in diff.removed, until it comes back.
// - An object never seen since this process started is unknown (null), never removed: there is nothing to compare with.
// An explicit null means "the source does not know this figure"; it is not an absence.
'use strict';
const SURFACES = {
  active_chats: ['total', 'completed', 'errored', 'running'],
  enabled_jobs: ['total', 'cf_ge1', 'cf_ge2'],
  personal_goals: ['total'],
  tracked_active: ['total'],
  anomalies: ['awaiting_tap', 'overdue', 'stalled'],
};
const READ_TIMEOUT_MS = 8000; // below the 10 s after which the app gives up

// An offset is required: a local time without one would be read in the server's own zone.
function isoTime(v, what) {
  const ms = typeof v === 'string' && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(v) ? Date.parse(v) : NaN;
  if (Number.isNaN(ms)) throw new Error(what + ' is not an ISO 8601 time with zone');
  return new Date(ms).toISOString();
}

// Checks a whole reading before anything of it is used. Fields outside SURFACES never leave the server.
function parse(raw, surfaces) {
  if (!raw || typeof raw !== 'object') throw new Error('no object returned');
  if (raw.complete !== true) throw new Error('reading not declared complete');
  const at = {}, values = new Map();
  for (const key of surfaces) {
    const src = raw[key] === undefined ? {} : raw[key];
    if (!src || typeof src !== 'object') throw new Error(key + ' is not an object');
    at[key] = isoTime(src.read_at || raw.read_at, key + '.read_at');
    for (const f of SURFACES[key]) {
      const v = src[f];
      if (v === undefined) continue;
      if (v !== null && !(Number.isSafeInteger(v) && v >= 0)) throw new Error(key + '.' + f + ' is not a count');
      values.set(key + '.' + f, v);
    }
  }
  return { at, values, read_at: raw.read_at || null, origin: typeof raw.origin === 'string' ? raw.origin : null };
}

function withTimeout(promise, ms) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

// Returns overview(): Promise<response>. It rejects only when no source has ever been read.
module.exports = function createReconciler({ adapter, now = Date.now, log = console.error, timeoutMs = READ_TIMEOUT_MS }) {
  const owner = {};
  for (const s of adapter.sources) for (const k of s.surfaces) {
    if (!Object.hasOwn(SURFACES, k) || owner[k]) throw new Error('surface "' + k + '" is unknown or has two sources');
    owner[k] = s.name;
  }
  const state = adapter.sources.map((source) => ({ source, last: null, ok: false, removed: new Map() }));

  async function readOne(s) {
    let next;
    try { next = parse(await withTimeout(Promise.resolve().then(() => s.source.read()), timeoutMs), s.source.surfaces); }
    catch (e) { s.ok = false; log('source ' + s.source.name + ': ' + e.message); return; }
    for (const id of s.last ? s.last.values.keys() : []) {
      if (!next.values.has(id)) s.removed.set(id, { object: id, source: s.source.name, since: next.at[id.split('.')[0]] });
    }
    for (const id of next.values.keys()) s.removed.delete(id);
    s.last = next; s.ok = true;
  }

  async function build() {
    await Promise.all(state.map(readOne));
    if (!state.some((s) => s.last)) throw new Error('no source has been read');
    const surfaces = {};
    for (const [key, fields] of Object.entries(SURFACES)) {
      const s = state.find((x) => x.source.name === owner[key]);
      const out = { source: owner[key] || null, read_ok: !!s && s.ok, generated_at: s && s.last ? s.last.at[key] : null };
      for (const f of fields) { const v = s && s.last ? s.last.values.get(key + '.' + f) : null; out[f] = v === undefined ? null : v; }
      surfaces[key] = out;
    }
    const removed = state.flatMap((s) => [...s.removed.values()]);
    const read = state.filter((s) => s.last);
    return {
      ok: true,
      source: { adapter: adapter.name, origin: [...new Set(read.map((s) => s.last.origin).filter(Boolean))].join(', ') || null },
      sources: state.map((s) => ({ name: s.source.name, read_ok: s.ok, read_at: s.last ? s.last.read_at : null })),
      // the oldest surface: the response as a whole is no fresher than that
      generated_at: Object.values(surfaces).map((x) => x.generated_at).filter(Boolean).sort()[0],
      // the reading behind it, as the source wrote it
      read_at: read.map((s) => s.last.read_at).filter(Boolean).sort((a, b) => Date.parse(a) - Date.parse(b))[0] || null,
      served_at: new Date(now()).toISOString(),
      diff: { removed_count: removed.length, removed },
      surfaces,
    };
  }

  // parallel requests share one reading, so an older answer can never overwrite a newer one
  let busy = null;
  return { overview() { if (!busy) busy = build().finally(() => { busy = null; }); return busy; } };
};
