'use strict';
/* The single door between a data source and the AI endpoints.
 *
 * Adapter interface: { name: string, fictional?: boolean, load(): snapshot | Promise<snapshot> }
 *   snapshot = { as_of, objects: [object], events: [event] }
 *   object   = { object_ref:{type,id}, line, state, as_of, group?, title?, summary?,
 *                last_activity_at?, pending_since?, metrics?: {name: number | {value,unit,basis}} }
 *   event    = { event_id, type, object_ref, at, text? }
 *
 * Case-line objects are cut to the four fields HERE, before anything is indexed or counted. Filtering only the
 * output would still let a caller learn hidden text by asking about it and watching what matches. */
const P = require('./policy');
const { HelmError, parseTime, isPlain, isId, refKey, deepFreeze } = require('./util');
const { isCaseLine, projectCase } = require('./acl');

function cleanRef(r) { return isPlain(r) && isId(r.type) && isId(r.id) ? { type: r.type, id: r.id } : null; }

function cleanObject(o) {
  const out = { object_ref: cleanRef(o.object_ref), line: o.line.trim(), state: P.STATES.includes(o.state) ? o.state : 'unknown', as_of: o.as_of };
  for (const k of ['group', 'title', 'summary', 'last_activity_at', 'pending_since']) if (typeof o[k] === 'string' && o[k].trim()) out[k] = o[k];
  if (isPlain(o.metrics)) out.metrics = structuredClone(o.metrics);
  return out;
}

/* objectValidator is the object layer's own check, when that line lands: (object) => boolean. It runs on what this
 * layer already filtered, so either one alone is enough to keep a case-line field in. */
async function openGateway(adapter, { objectValidator } = {}) {
  const raw = await adapter.load();
  if (!isPlain(raw) || !Array.isArray(raw.objects) || !Array.isArray(raw.events) || parseTime(raw.as_of) === null) throw new HelmError(502, 'BAD_SOURCE', 'adapter returned no usable snapshot');
  const objects = [], events = [], byKey = new Map(), caseKeys = new Set();
  const dropped = { objects: 0, events: 0 };
  for (const o of raw.objects) {
    if (!isPlain(o) || !cleanRef(o.object_ref)) { dropped.objects++; continue; }
    const isCase = isCaseLine(o), clean = isCase ? projectCase(o) : cleanObject(o), key = refKey(clean.object_ref);
    if (isCase) caseKeys.add(key);
    /* No time point means it can never be cited, so it is not evidence. */
    if (parseTime(clean.as_of) === null || byKey.has(key) || (objectValidator && objectValidator(clean) !== true)) { dropped.objects++; continue; }
    objects.push(clean); byKey.set(key, clean);
  }
  /* One case-line record under a ref makes the ref case-line, whatever a duplicate says. */
  for (const key of caseKeys) if (byKey.has(key) && !isCaseLine(byKey.get(key))) {
    const cut = projectCase(byKey.get(key)); objects[objects.indexOf(byKey.get(key))] = cut; byKey.set(key, cut);
  }
  const eventIds = new Set();
  for (const e of raw.events) {
    const ref = isPlain(e) ? cleanRef(e.object_ref) : null;
    /* Events of case-line objects are outside the four fields: they do not pass, and are not counted as dropped. */
    if (ref && caseKeys.has(refKey(ref))) continue;
    if (!ref || !isId(e.event_id) || !isId(e.type) || parseTime(e.at) === null || eventIds.has(e.event_id) || !byKey.has(refKey(ref))) { dropped.events++; continue; }
    eventIds.add(e.event_id);
    events.push({ event_id: e.event_id, type: e.type, object_ref: ref, at: e.at, text: typeof e.text === 'string' ? e.text : '' });
  }
  deepFreeze(objects); deepFreeze(events);
  return {
    source: { adapter: adapter.name, fictional: adapter.fictional === true, as_of: raw.as_of, dropped },
    objects, events, caseKeys,
    get: ref => byKey.get(refKey(ref)) || null,
    isCase: ref => caseKeys.has(refKey(ref)),
    eventsOf: ref => events.filter(e => refKey(e.object_ref) === refKey(ref))
  };
}

module.exports = { openGateway };
