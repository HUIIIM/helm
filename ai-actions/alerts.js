'use strict';
/* Subscription rules and the hit decision. Pure: same rule, data and clock give the same result; nothing is sent. */
const P = require('./policy');
const { HelmError, parseTime, isId, onlyKeys, refKey, round1 } = require('./util');

/* Each criterion returns { observed } or { skip: reason }. What cannot be judged is reported, not counted as fine. */
function age(stamp, now) {
  const t = parseTime(stamp);
  if (t === null) return { skip: 'no_time' };
  if (t > now) return { skip: 'future_time' };
  return { observed: (now - t) / P.HOUR };
}
const CRITERIA = Object.freeze({
  stalled_over_age: { unit: 'hours', default: P.STALLED_HOURS, applies: o => P.ACTIVE_STATES.includes(o.state), read: (o, now) => age(o.last_activity_at, now), hit: (v, t) => v > t },
  cf_at_least: {
    unit: 'count', default: P.CF_MIN, applies: o => o.state !== 'done',
    read: o => { const v = o.metrics && o.metrics.cf; return v === undefined || v === null ? { skip: 'no_cf' } : (Number.isInteger(v) && v >= 0 ? { observed: v } : { skip: 'bad_cf' }); },
    hit: (v, t) => v >= t
  },
  pending_over_age: { unit: 'hours', default: P.PENDING_HOURS, applies: o => o.state === 'pending', read: (o, now) => age(o.pending_since, now), hit: (v, t) => v > t }
});

function validateRule(r) {
  onlyKeys(r, ['rule_id', 'subscriber', 'enabled', 'criterion', 'threshold', 'object_types', 'event_types'], 'rule');
  const bad = m => { throw new HelmError(400, 'BAD_RULE', m); };
  if (!isId(r.rule_id)) bad('rule_id missing');
  if (!isId(r.subscriber)) bad('subscriber missing');
  if (r.enabled !== undefined && typeof r.enabled !== 'boolean') bad('enabled must be a boolean');
  if (!Object.prototype.hasOwnProperty.call(CRITERIA, r.criterion)) bad('criterion not in the closed set');
  const c = CRITERIA[r.criterion];
  if (r.threshold !== undefined && !(Number.isFinite(r.threshold) && r.threshold > 0 && (c.unit !== 'count' || Number.isInteger(r.threshold)))) bad('threshold must be a positive number, whole for counts');
  /* An empty list would read as "everything" to one person and "nothing" to another. */
  for (const k of ['object_types', 'event_types']) if (r[k] !== undefined && !(Array.isArray(r[k]) && r[k].length && r[k].every(x => isId(x)))) bad(k + ' must be a non-empty list, or left out for all');
  return { enabled: true, threshold: c.default, ...r };
}

/* event_types narrows a rule to objects that have such an event at or before `now`; the event is given as evidence. */
function evaluateRule(rule, { objects, events = [] }, now) {
  const r = validateRule(rule), c = CRITERIA[r.criterion], out = { rule_id: r.rule_id, hits: [], not_evaluable: [] };
  if (!Number.isFinite(now)) throw new Error('now must be a time in milliseconds');
  if (!r.enabled) return out;
  for (const o of objects) {
    if (o.object_ref.type === P.FLEET_TYPE || o.object_ref.type === P.GROUP_TYPE) continue;
    if (r.object_types && !r.object_types.includes(o.object_ref.type)) continue;
    if (!c.applies(o)) continue;
    let evidence = null;
    if (r.event_types) {
      evidence = events.filter(e => refKey(e.object_ref) === refKey(o.object_ref) && r.event_types.includes(e.type) && parseTime(e.at) <= now)
        .sort((a, b) => parseTime(b.at) - parseTime(a.at))[0];
      if (!evidence) continue;
    }
    const got = c.read(o, now);
    if (got.skip) { out.not_evaluable.push({ object_ref: o.object_ref, reason: got.skip }); continue; }
    if (c.hit(got.observed, r.threshold)) out.hits.push({ rule_id: r.rule_id, criterion: r.criterion, object_ref: o.object_ref, observed: round1(got.observed), threshold: r.threshold, unit: c.unit, as_of: o.as_of, event_id: evidence ? evidence.event_id : null });
  }
  return out;
}

const DEFAULT_RULES = Object.freeze(Object.keys(CRITERIA).map(criterion => Object.freeze({ rule_id: 'default-' + criterion, subscriber: 'overview', criterion })));

module.exports = { CRITERIA, DEFAULT_RULES, validateRule, evaluateRule };
