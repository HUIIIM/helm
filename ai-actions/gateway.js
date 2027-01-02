'use strict';
/* The single door between a data source and everything that answers a caller.
 *
 * Adapter interface: { name: string, fictional?: boolean, load(): snapshot | Promise<snapshot> }
 *   snapshot = { source_read_at, objects: [object], events: [event],
 *                segments?: {fleet|tracked|directory: {source_read_at?, max_age_seconds?}} }
 *   object   = { object_ref:{type,id}, line, state, as_of, display_name?, markings?: [string], group?, summary?,
 *                last_activity_at?, last_success_at?, rhythmic?, last_status?, errored_since?, pending_since?, gate?,
 *                due_at?, period_ends_at?, metrics?: {cf?: number, name: {value,unit,basis}} }
 *   event    = { event_id, kind, object_ref, at, summary?, to?, markings?: [string] }
 *
 * There is no unfiltered read. Callers get a view for one principal:
 *   view(principal)    object face: what the principal's markings allow; case-line objects apart, as four fields
 *   aiView(principal)  the same objects, and no trace of a case-line one
 * Filtering happens before anything is indexed or counted, so hidden text cannot be found by asking about it. */
const P = require('./policy');
const { HelmError, parseTime, isPlain, isId, refKey, deepFreeze } = require('./util');
const { isCaseLine, projectCase, holds } = require('./acl');

function cleanRef(r) { return isPlain(r) && isId(r.type) && isId(r.id) ? { type: r.type, id: r.id } : null; }
/* [] when there are none; null when the field is there but unreadable, which hides the source. */
function readMarkings(v) { return v === undefined ? [] : Array.isArray(v) && v.every(m => isId(m)) ? v : null; }

function cleanObject(o) {
  const out = { object_ref: cleanRef(o.object_ref), line: o.line.trim(), state: P.STATES.includes(o.state) ? o.state : 'unknown', as_of: o.as_of };
  for (const k of ['display_name', 'group', 'summary', 'last_activity_at', 'last_success_at', 'last_status', 'errored_since', 'pending_since', 'gate', 'due_at', 'period_ends_at']) if (typeof o[k] === 'string' && o[k].trim()) out[k] = o[k];
  if (o.rhythmic === true) out.rhythmic = true;
  if (isPlain(o.metrics)) out.metrics = structuredClone(o.metrics);
  return out;
}

/* A segment states its own age limit; the contract default fills in what the source leaves out. */
function readSegments(raw) {
  const given = isPlain(raw.segments) ? raw.segments : {}, out = {};
  for (const [name, d] of Object.entries(P.SEGMENTS)) {
    const g = isPlain(given[name]) ? given[name] : {};
    out[name] = { class: d.class, source_read_at: g.source_read_at === undefined ? raw.source_read_at : parseTime(g.source_read_at) === null ? null : g.source_read_at, max_age_seconds: Number.isFinite(g.max_age_seconds) && g.max_age_seconds > 0 ? g.max_age_seconds : d.max_age_seconds };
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

/* communications: events made from the action log (threads.js). objectValidator: the object layer's own check, when
 * that line lands, (object) => boolean; it runs on what this layer already filtered and can only remove. */
async function openGateway(adapter, { objectValidator, communications = [] } = {}) {
  const raw = await adapter.load();
  if (!isPlain(raw) || !Array.isArray(raw.objects) || !Array.isArray(raw.events) || parseTime(raw.source_read_at) === null) throw new HelmError(502, 'BAD_SOURCE', 'adapter returned no usable snapshot');
  const byKey = new Map(), cases = new Map(), need = new Map(), hidden = new Set(), dropped = { objects: 0, events: 0 };
  /* One case-line record under a ref makes the ref case-line, whatever a duplicate says. */
  const caseKeys = new Set(raw.objects.filter(o => isPlain(o) && cleanRef(o.object_ref) && isCaseLine(o)).map(o => refKey(o.object_ref)));
  for (const o of raw.objects) {
    if (!isPlain(o) || !cleanRef(o.object_ref)) { dropped.objects++; continue; }
    const key = refKey(o.object_ref), isCase = caseKeys.has(key), marks = readMarkings(o.markings), into = isCase ? cases : byKey;
    /* A ref listed twice needs the markings of both records. */
    if (marks === null) hidden.add(key); else need.set(key, [...new Set([...(need.get(key) || []), ...marks])].sort());
    if (into.has(key)) { if (!isCase) dropped.objects++; continue; }
    const clean = isCase ? projectCase(o) : cleanObject(o), passes = !objectValidator || objectValidator(clean) === true;
    /* No time point means it can never be cited, so it is not evidence. Case-line objects are never cited. */
    if (!passes || (!isCase && parseTime(clean.as_of) === null)) { if (!isCase) dropped.objects++; continue; }
    into.set(key, deepFreeze(clean));
  }
  const events = [], caseEvents = [], eventIds = new Set(), eventNeed = new Map();
  /* Communications go first: a source event cannot take one's id, and cannot claim their kind. */
  const own = new Set(communications);
  for (const e of [...communications, ...raw.events]) {
    const ref = isPlain(e) ? cleanRef(e.object_ref) : null, key = ref && refKey(ref), marks = ref ? readMarkings(e.markings) : null;
    const usable = ref && marks !== null && isId(e.event_id) && isId(e.kind) && parseTime(e.at) !== null && !eventIds.has(e.event_id);
    if (key && caseKeys.has(key)) {
      /* Only a bare state change passes; the rest is left out without a count. */
      if (!usable || own.has(e) || e.kind !== P.CASE_EVENT_KIND || !cases.has(key)) continue;
      caseEvents.push(deepFreeze({ event_id: e.event_id, kind: P.CASE_EVENT_KIND, ref, at: e.at }));
    } else {
      if (!usable || !byKey.has(key) || (e.kind === 'communication' && !own.has(e))) { dropped.events++; continue; }
      events.push(deepFreeze(own.has(e) ? { ...e } : { event_id: e.event_id, kind: e.kind, object_ref: ref, at: e.at, summary: typeof e.summary === 'string' ? e.summary : '', to: isId(e.to) ? e.to : null }));
    }
    eventIds.add(e.event_id);
    eventNeed.set(e.event_id, [...new Set([...(need.get(key) || []), ...marks])].sort());
  }
  const source = deepFreeze({ adapter: adapter.name, fictional: adapter.fictional === true, source_read_at: raw.source_read_at, segments: readSegments(raw), dropped });

  function makeView(principal, ai) {
    const see = key => !hidden.has(key) && holds(principal, need.get(key) || []), seeEvent = e => holds(principal, eventNeed.get(e.event_id));
    const mine = new Map([...byKey].filter(([key]) => see(key))), myCases = new Map(ai ? [] : [...cases].filter(([key]) => see(key)));
    return {
      ai, source, objects: [...mine.values()],
      events: events.filter(e => mine.has(refKey(e.object_ref)) && seeEvent(e)),
      get: ref => mine.get(refKey(ref)) || null,
      getCase: ref => myCases.get(refKey(ref)) || null,
      caseEvents: caseEvents.filter(e => myCases.has(refKey(e.ref)) && seeEvent(e)),
      markingsOf: o => need.get(refKey(o.object_ref)) || [],
      markingsOfEvent: e => eventNeed.get(e.event_id) || []
    };
  }
  return { source, caseKeys, view: p => makeView(p, false), aiView: p => makeView(p, true) };
}

/* The answer builders accept nothing but an AI view. */
function requireAiView(view) { if (!view || view.ai !== true) throw new Error('an AI answer can only be built from an AI view'); }

module.exports = { openGateway, requireAiView, freshness };
