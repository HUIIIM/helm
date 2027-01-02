'use strict';
/* The single door between a data source and everything that answers a caller.
 *
 * Adapter interface: the object layer's own, plus one optional method.
 *   load()          -> the object set {source, generated_at, objects, events, case_line, threads?} (ontology/README.md)
 *   loadSignals?()  -> what the object model has no field for, kept apart so that the set stays valid:
 *     { source_read_at?, segments?: {fleet|tracked|directory: {source_read_at?, max_age_seconds?}},
 *       objects?: {<id or case ref>: {markings?, last_success_at?, rhythmic?, last_status?, cf?, errored_since?,
 *                                     waiting_since?, due_at?, period_ends_at?, metrics?: {name: {value,unit,basis}}}},
 *       events?:  {<event_id>: {markings?}} }
 *   Without it nothing is marked and what cannot be judged is reported as such.
 *
 * validateSet: the object layer's validator. With it the set passes through that first. What follows here applies the
 * same whitelists either way, so leaving it out never lets a field through.
 *
 * There is no unfiltered read. Callers get a view for one principal:
 *   view(principal)    object face: what the principal's markings allow; case lines apart, as four fields
 *   aiView(principal)  the same objects, and no trace of a case
 * Filtering happens before anything is indexed or counted, so hidden text cannot be found by asking about it. */
const P = require('./policy');
const M = require('./object-model');
const { HelmError, parseTime, isPlain, isId, deepFreeze } = require('./util');
const { projectCase, holds } = require('./acl');

const own = (o, k) => isPlain(o) && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined;
const only = (o, allowed) => Object.keys(o).every(k => allowed.includes(k));
const text = v => typeof v === 'string' && v.trim() !== '';
const count = v => Number.isSafeInteger(v) && v >= 0;
/* [] when there are none; null when the field is there but unreadable, which hides the source. */
function readMarkings(v) { return v === undefined ? [] : Array.isArray(v) && v.every(m => isId(m)) ? v : null; }
const segmentOf = o => o.type === 'group' ? 'fleet' : o.type === 'person' ? 'directory' : 'tracked';

const CHECK = {
  display_name: text, number: text, last_activity_at: v => parseTime(v) !== null, due_at: v => parseTime(v) !== null,
  keywords: v => Array.isArray(v) && v.every(text), age_days: count, gate: v => M.CHAIRMAN_GATES.includes(v),
  counts: v => isPlain(v) && only(v, M.COUNT_KEYS) && Object.values(v).every(count),
  edges: v => Array.isArray(v) && v.every(e => isPlain(e) && only(e, ['rel', 'to']) && M.RELATIONS.includes(e.rel) && M.isLinkId(e.to))
};
/* The object, or null. One violation rejects it whole, as in the object layer. */
function readObject(o, names) {
  if (!isPlain(o) || !M.TARGET_TYPES.includes(o.type) || !M.isObjectId(o.id) || !o.id.startsWith(o.type + ':') || !only(o, M.FIELDS[o.type]) || !('state' in o && 'source' in o && 'edges' in o) || names(o)) return null;
  for (const [k, ok] of Object.entries(CHECK)) if (k in o && !ok(o[k])) return null;
  if ((o.state === 'awaiting_chairman') !== ('gate' in o)) return null;
  return { ...structuredClone(o), state: M.STATES[o.type].includes(o.state) ? o.state : 'unknown', source: M.SOURCES.includes(o.source) ? o.source : 'unknown' };
}
const SIGNAL = { last_success_at: isId, last_status: isId, errored_since: isId, waiting_since: isId, due_at: isId, period_ends_at: isId, rhythmic: v => v === true, cf: () => true, metrics: isPlain };
const readSignals = s => Object.fromEntries(Object.entries(SIGNAL).filter(([k, ok]) => own(s, k) !== undefined && ok(s[k])).map(([k]) => [k, structuredClone(s[k])]));

/* A segment states its own age limit; the contract default fills in what the source leaves out. */
function readSegments(given, readAt) {
  const out = {};
  for (const [name, d] of Object.entries(P.SEGMENTS)) {
    const g = own(given, name) || {};
    out[name] = { class: d.class, source_read_at: g.source_read_at === undefined ? readAt : parseTime(g.source_read_at) === null ? null : g.source_read_at, max_age_seconds: Number.isFinite(g.max_age_seconds) && g.max_age_seconds > 0 ? g.max_age_seconds : d.max_age_seconds };
  }
  return out;
}
/* fresh | stale | unknown. A reading from the future is unknown, not fresh. */
function freshness(segments, now) {
  return Object.fromEntries(Object.entries(segments).map(([name, s]) => {
    const t = parseTime(s.source_read_at), age = t === null || t > now ? null : Math.floor((now - t) / 1000);
    return [name, { ...s, age_seconds: age, status: age === null ? 'unknown' : age > s.max_age_seconds ? 'stale' : 'fresh' }];
  }));
}

/* communications: { events, trace } made from the action log (threads.js). */
async function openGateway(adapter, { validateSet, communications = { events: [], trace: new Map() } } = {}) {
  const bad = m => { throw new HelmError(502, 'BAD_SOURCE', m); };
  const raw = await adapter.load(), side = adapter.loadSignals ? await adapter.loadSignals() : {};
  if (!isPlain(raw) || !isPlain(side) || ['objects', 'events', 'case_line'].some(k => !Array.isArray(raw[k])) || (raw.threads !== undefined && !Array.isArray(raw.threads))) bad('adapter returned no usable object set');
  /* The event of a case is closed like the case: no other record may name it. */
  const index = M.caseIndex(raw), names = v => M.mentionsCase(v, index);
  const dropped = { objects: 0, events: 0, threads: 0 };
  /* Left out of the count: anything that touches a case, as the number would speak of it. */
  const drop = (section, record) => { if (!names(record)) dropped[section]++; };
  let set = raw;
  if (validateSet) {
    try { set = validateSet(raw); } catch { bad('the object layer refused the whole set'); }
    for (const r of set.rejected) if (r.section in dropped) drop(r.section, raw[r.section][r.index]);
  }
  const readAt = side.source_read_at === undefined ? raw.generated_at : side.source_read_at;
  if (parseTime(readAt) === null) bad('the object set states no time of reading');
  const segments = readSegments(side.segments, readAt);

  const objects = new Map(), cases = new Map(), need = new Map(), hidden = new Set(), signals = new Map();
  const mark = id => { const m = readMarkings(own(own(side.objects, id), 'markings')); if (m === null) hidden.add(id); else need.set(id, [...m].sort()); };
  for (const c of set.case_line) {
    if (!isPlain(c) || !M.isCaseId(c.ref) || cases.has(c.ref) || !only(c, M.CASE_FIELDS) || !text(c.display_name) || ('last_activity_at' in c && parseTime(c.last_activity_at) === null)) continue;
    cases.set(c.ref, deepFreeze(projectCase(c))); mark(c.ref);
  }
  for (const o of set.objects) {
    const clean = readObject(o, names);
    if (!clean || objects.has(clean.id)) { drop('objects', o); continue; }
    objects.set(clean.id, { ...clean, as_of: segments[segmentOf(clean)].source_read_at }); mark(clean.id);
    signals.set(clean.id, deepFreeze(readSignals(own(side.objects, clean.id))));
  }
  const threads = [];
  for (const t of set.threads || []) {
    const ok = isPlain(t) && only(t, M.THREAD_FIELDS) && isId(t.thread_id) && /^thread:/.test(t.thread_id) && objects.has(t.object_ref) && text(t.author) && M.THREAD_KINDS.includes(t.kind) && parseTime(t.created_at) !== null && !names(t);
    if (!ok) { drop('threads', t); continue; }
    /* The body stays in the record (envelope.v1 section 4). */
    threads.push(deepFreeze({ thread_id: t.thread_id, object_ref: t.object_ref, author: t.author, kind: t.kind, created_at: t.created_at, status: M.THREAD_STATES.includes(t.status) ? t.status : 'unknown', receipt_ref: isId(t.receipt_ref) ? t.receipt_ref : null }));
  }

  const events = [], caseEvents = [], seen = new Set(), eventNeed = new Map();
  /* The log's own events go first, so a source event cannot take one's id. */
  for (const e of [...communications.events, ...set.events, ...threads.map(eventOfThread)]) {
    const shaped = isPlain(e) && only(e, M.EVENT_FIELDS) && isId(e.event_id) && /^event:/.test(e.event_id) && parseTime(e.at) !== null && Array.isArray(e.object_refs) && !!e.object_refs.length;
    if (shaped && seen.has(e.event_id)) { if (!threads.some(t => eventOfThread(t).event_id === e.event_id)) drop('events', e); continue; }
    const marks = shaped ? readMarkings(own(own(side.events, e.event_id), 'markings')) : null;
    if (names(e)) {
      /* Only a bare state change of known cases passes; the rest is left out without a count. */
      if (marks === null || e.kind !== P.CASE_EVENT_KIND || 'summary' in e || !e.object_refs.every(r => cases.has(r))) continue;
      caseEvents.push(deepFreeze({ event_id: e.event_id, at: e.at, kind: e.kind, object_refs: [...e.object_refs] }));
    } else {
      const refs = shaped ? [...new Set(e.object_refs)].filter(r => objects.has(r)) : [];
      if (marks === null || !refs.length || ('summary' in e && !text(e.summary))) { drop('events', e); continue; }
      const kind = M.EVENT_KINDS.includes(e.kind) ? e.kind : 'unknown';
      /* A communication says that words were exchanged, never which. */
      events.push(deepFreeze({ event_id: e.event_id, at: e.at, kind, object_refs: refs, ...(e.summary !== undefined && kind !== 'communication' ? { summary: e.summary } : {}) }));
    }
    seen.add(e.event_id);
    /* An event that names several objects needs the markings of all of them. */
    eventNeed.set(e.event_id, e.object_refs.some(r => hidden.has(r)) ? null : [...new Set([...marks, ...e.object_refs.flatMap(r => need.get(r) || [])])].sort());
  }
  const source = deepFreeze({ adapter: adapter.name || 'unnamed', origin: M.SOURCES.includes(set.source) ? set.source : 'unknown', fictional: set.source === 'demo', validated_by: validateSet ? 'object_layer' : 'built_in', source_read_at: readAt, segments, dropped });

  function makeView(principal, ai) {
    const see = id => !hidden.has(id) && holds(principal, need.get(id) || []), seeEvent = e => { const n = eventNeed.get(e.event_id); return n !== null && holds(principal, n); };
    /* No time of reading means it cannot be cited, so it is not evidence; the object face still shows it. */
    const ids = new Set([...objects.values()].filter(o => see(o.id) && !(ai && o.as_of === null)).map(o => o.id));
    /* An edge to something this caller does not see would name it. */
    const mine = new Map([...ids].map(id => { const o = objects.get(id); return [id, deepFreeze({ ...o, edges: o.edges.filter(e => ids.has(e.to)).map(e => ({ ...e })) })]; }));
    const myCases = new Map(ai ? [] : [...cases].filter(([ref]) => see(ref)));
    return {
      ai, source, namesCase: names, objects: [...mine.values()],
      events: events.filter(e => e.object_refs.every(r => mine.has(r)) && seeEvent(e)),
      threads: ai ? [] : threads.filter(t => mine.has(t.object_ref)),
      get: id => mine.get(id) || null,
      getCase: ref => myCases.get(ref) || null,
      caseEvents: caseEvents.filter(e => e.object_refs.every(r => myCases.has(r)) && seeEvent(e)),
      signalsOf: id => mine.has(id) ? signals.get(id) : {},
      traceOf: eventId => communications.trace.get(eventId) || null,
      markingsOf: o => need.get(o.id) || [],
      markingsOfEvent: e => eventNeed.get(e.event_id) || []
    };
  }
  return { source, view: p => makeView(p, false), aiView: p => makeView(p, true) };
}
/* Same id as the object layer's events.fromThread, so the two never list one utterance twice. */
function eventOfThread(t) { return { event_id: 'event:' + t.thread_id.replace(':', '-'), at: t.created_at, kind: 'communication', object_refs: [t.object_ref] }; }

/* The object as the object layer states it, without the reading time this module adds. */
function contractObject(o) { const { as_of: _a, ...rest } = o; return rest; }

/* The answer builders accept nothing but an AI view. */
function requireAiView(view) { if (!view || view.ai !== true) throw new Error('an AI answer can only be built from an AI view'); }

module.exports = { openGateway, requireAiView, freshness, segmentOf, contractObject, eventOfThread };
