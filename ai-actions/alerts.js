'use strict';
/* Subscription rules and the hit decision. Pure: same rule, data and clock give the same result; nothing is sent. */
const P = require('./policy');
const M = require('./object-model');
const { HelmError, parseTime, isId, onlyKeys, round1 } = require('./util');

/* Each criterion returns { observed } or { skip: reason }. What cannot be judged is reported, not counted as fine. */
function age(stamp, now) {
  const t = parseTime(stamp);
  if (t === null) return { skip: 'no_time' };
  if (t > now) return { skip: 'future_time' };
  return { observed: (now - t) / P.HOUR };
}
const cfOf = ({ cf: v }) => { return v === undefined || v === null ? { skip: 'no_cf' } : Number.isInteger(v) && v >= 0 ? { observed: v } : { skip: 'bad_cf' }; };
/* People are not judged: a person who is away is not an anomaly. */
const judged = o => o.type !== 'person', live = o => judged(o) && !M.isEnded(o);
/* The last successful activity. Without a rhythm, plain activity stands in when no success is recorded; with a rhythm
 * it does not, because a run that keeps failing is active too. */
const quietSince = (o, s) => s.last_success_at || (s.rhythmic ? undefined : o.last_activity_at);
const stallLimit = s => s.rhythmic ? P.STALLED_RHYTHM_HOURS : P.STALLED_HOURS;
/* The object model has no "waiting since". The source's signal counts; without one, the object entered its present
 * state at its latest state change. */
function waitingSince(o, s, events, now) {
  if (s.waiting_since) return s.waiting_since;
  const last = events.filter(e => e.kind === 'state_change' && e.object_refs.includes(o.id) && parseTime(e.at) <= now).sort((a, b) => parseTime(b.at) - parseTime(a.at))[0];
  return last && last.at;
}
const deadline = (o, s) => o.due_at || s.due_at || s.period_ends_at;

/* Each gets (object, signals, events, now). The first four are the anomaly classes of HELM-SUP-006 section 3; `since`
 * is where their age counts from. cf_at_least and pending_over_age are alert criteria only. CF = consecutive_failures
 * of the scheduler. */
const CRITERIA = Object.freeze({
  awaiting_chairman: { unit: 'hours', applies: o => o.state === 'awaiting_chairman' && M.CHAIRMAN_GATES.includes(o.gate), since: waitingSince, read: (o, s, ev, now) => age(waitingSince(o, s, ev, now), now), hit: () => true },
  overdue: {
    unit: 'hours', applies: (o, s) => live(o) && deadline(o, s) !== undefined, since: deadline,
    read: (o, s, ev, now) => { const t = parseTime(deadline(o, s)); return t === null ? { skip: 'no_time' } : { observed: (now - t) / P.HOUR }; }, hit: v => v > 0
  },
  errored: {
    unit: 'signal', applies: live, since: (o, s) => s.errored_since,
    read: (o, s) => {
      const cf = cfOf(s), failed = s.last_status === 'failed' || cf.observed >= P.ERRORED_CF;
      if (failed) return { observed: 1 };
      return cf.skip === 'bad_cf' || (cf.skip && s.last_status === undefined) ? { skip: cf.skip } : { observed: 0 };
    },
    hit: v => v === 1
  },
  stalled: { unit: 'hours', applies: o => live(o) && !M.isPending(o), since: quietSince, read: (o, s, ev, now) => age(quietSince(o, s), now), hit: (v, t, s) => v > (t === undefined ? stallLimit(s) : t) },
  cf_at_least: { unit: 'count', default: P.ALERT_CF, applies: live, read: (o, s) => cfOf(s), hit: (v, t) => v >= t },
  pending_over_age: { unit: 'hours', needsThreshold: true, applies: M.isPending, read: (o, s, ev, now) => age(waitingSince(o, s, ev, now), now), hit: (v, t) => v > t }
});
const CLASSES = Object.freeze(['awaiting_chairman', 'overdue', 'errored', 'stalled']);
const TAKES_THRESHOLD = ['stalled', 'cf_at_least', 'pending_over_age'];

/* One anomaly class over a view: index entries only, no facts. An entry that does not agree with itself - no start
 * time, a start in the future, an object that is not in the view - is not produced; it is reported instead. */
function anomalyIndex(cls, view, now) {
  if (!CLASSES.includes(cls)) throw new Error('not an anomaly class: ' + cls);
  const r = evaluateRule({ rule_id: cls, subscriber: 'anomalies', criterion: cls }, view, now), entries = [], discrepancies = [];
  for (const h of r.hits) {
    const o = view.get(h.object_ref), since = o && CRITERIA[cls].since(o, view.signalsOf(o.id), view.events, now), a = age(since, now);
    if (!o || a.skip) discrepancies.push({ object_ref: h.object_ref, reason: o ? 'since_' + a.skip : 'no_object' });
    else entries.push({ object_ref: h.object_ref, since, age_hours: round1(a.observed) });
  }
  return { entries, discrepancies, not_evaluable: r.not_evaluable };
}

function validateRule(r) {
  onlyKeys(r, ['rule_id', 'subscriber', 'enabled', 'criterion', 'threshold', 'object_types', 'event_kinds'], 'rule');
  const bad = m => { throw new HelmError(400, 'BAD_RULE', m); };
  if (!isId(r.rule_id)) bad('rule_id missing');
  if (!isId(r.subscriber)) bad('subscriber missing');
  if (r.enabled !== undefined && typeof r.enabled !== 'boolean') bad('enabled must be a boolean');
  if (!Object.prototype.hasOwnProperty.call(CRITERIA, r.criterion)) bad('criterion not in the closed set');
  const c = CRITERIA[r.criterion];
  if (r.threshold === undefined ? c.needsThreshold : !TAKES_THRESHOLD.includes(r.criterion)) bad(c.needsThreshold ? 'this criterion needs a threshold' : 'this criterion takes no threshold');
  if (r.threshold !== undefined && !(Number.isFinite(r.threshold) && r.threshold > 0 && (c.unit !== 'count' || Number.isInteger(r.threshold)))) bad('threshold must be a positive number, whole for counts');
  /* An empty list would read as "everything" to one person and "nothing" to another. */
  for (const [k, set] of [['object_types', M.TARGET_TYPES], ['event_kinds', M.EVENT_KINDS]]) if (r[k] !== undefined && !(Array.isArray(r[k]) && r[k].length && r[k].every(x => set.includes(x)))) bad(k + ' must be a non-empty list from the closed set, or left out for all');
  return { enabled: true, threshold: c.default, ...r };
}

/* event_kinds narrows a rule to objects that have such an event at or before `now`; the event is given as evidence. */
function evaluateRule(rule, { objects, events, signalsOf }, now) {
  const r = validateRule(rule), c = CRITERIA[r.criterion], out = { rule_id: r.rule_id, hits: [], not_evaluable: [] };
  if (!Number.isFinite(now)) throw new Error('now must be a time in milliseconds');
  if (!r.enabled) return out;
  for (const o of objects) {
    if (r.object_types && !r.object_types.includes(o.type)) continue;
    const s = signalsOf(o.id);
    if (!c.applies(o, s)) continue;
    let evidence = null;
    if (r.event_kinds) {
      evidence = events.filter(e => e.object_refs.includes(o.id) && r.event_kinds.includes(e.kind) && parseTime(e.at) <= now)
        .sort((a, b) => parseTime(b.at) - parseTime(a.at))[0];
      if (!evidence) continue;
    }
    const got = c.read(o, s, events, now);
    if (got.skip) { out.not_evaluable.push({ object_ref: o.id, reason: got.skip }); continue; }
    if (c.hit(got.observed, r.threshold, s)) out.hits.push({ rule_id: r.rule_id, criterion: r.criterion, object_ref: o.id, observed: round1(got.observed), threshold: r.threshold === undefined ? null : r.threshold, unit: c.unit, as_of: o.as_of, event_id: evidence ? evidence.event_id : null });
  }
  return out;
}

module.exports = { CRITERIA, waitingSince, cfOf, CLASSES, anomalyIndex, validateRule, evaluateRule };
