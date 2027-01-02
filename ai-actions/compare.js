'use strict';
/* Groups side by side. One definition per metric for all groups; a cell without data says so and holds null. */
const P = require('./policy');
const { HelmError, onlyKeys, isId, parseTime, isPlain, round1 } = require('./util');
const { createLedger } = require('./citations');
const { evaluateRule } = require('./alerts');

const missing = reason => ({ value: null, status: P.MISSING, reason });
const ids = xs => xs.map(h => h.object_ref);
const ruleHits = (criterion, c) => { const r = evaluateRule({ rule_id: 'compare', subscriber: 'compare', criterion }, { objects: c.members }, c.now); return { hits: ids(r.hits), skipped: r.not_evaluable.length }; };

/* Counted from member objects. `skipped` = members the metric should cover but cannot: shown with the value. */
const derived = compute => c => {
  if (!c.members.length) return missing('no_objects');
  const r = compute(c);
  if (r.value === null) return missing(r.reason);
  const hits = r.hits.map(ref => c.gw.get(ref));
  return { value: r.value, status: r.skipped ? 'partial' : 'ok', skipped: r.skipped || 0, cites: [c.ledger.segment('objects', 'group=' + c.group + ',' + c.metric, c.members.length, hits)] };
};
/* Reported by the group object itself. Usable only on the exact basis and unit declared here. */
const reported = (unit, basis) => c => {
  const g = c.gw.get({ type: P.GROUP_TYPE, id: c.group }), m = g && g.metrics && Object.prototype.hasOwnProperty.call(g.metrics, c.metric) ? g.metrics[c.metric] : undefined;
  if (!isPlain(m) || !Number.isFinite(m.value)) return missing('not_reported');
  if (m.unit !== unit || m.basis !== basis) return missing('different_basis');
  return { value: m.value, status: 'ok', skipped: 0, cites: [c.ledger.object(g)] };
};

const METRICS = Object.freeze({
  object_count: { unit: '件', definition: '归属该组的工作对象数（不含舰队单元与组对象）', read: derived(c => ({ value: c.members.length, hits: ids(c.members) })) },
  stalled_count: { unit: '件', definition: '停滞超过 ' + P.STALLED_HOURS + ' 小时的未完成对象数', read: derived(c => { const r = ruleHits('stalled_over_age', c); return { value: r.hits.length, ...r }; }) },
  pending_overdue_count: { unit: '件', definition: '待决超过 ' + P.PENDING_HOURS + ' 小时的对象数', read: derived(c => { const r = ruleHits('pending_over_age', c); return { value: r.hits.length, ...r }; }) },
  oldest_pending_hours: {
    unit: '小时', definition: '待决对象中最长的等待时长', read: derived(c => {
      const pending = c.members.filter(o => o.state === 'pending'), ok = pending.filter(o => { const t = parseTime(o.pending_since); return t !== null && t <= c.now; });
      if (!ok.length) return { value: null, reason: pending.length ? 'no_time' : 'no_pending_objects' };
      const top = ok.reduce((a, b) => parseTime(b.pending_since) < parseTime(a.pending_since) ? b : a);
      return { value: round1((c.now - parseTime(top.pending_since)) / P.HOUR), hits: [top.object_ref], skipped: pending.length - ok.length };
    })
  },
  cf_max: {
    unit: '次', definition: '该组对象 cf 的最大值', read: derived(c => {
      const ok = c.members.filter(o => o.metrics && Number.isInteger(o.metrics.cf) && o.metrics.cf >= 0);
      if (!ok.length) return { value: null, reason: 'no_cf' };
      const top = ok.reduce((a, b) => b.metrics.cf > a.metrics.cf ? b : a);
      return { value: top.metrics.cf, hits: [top.object_ref], skipped: c.members.length - ok.length };
    })
  },
  closed_7d: { unit: '件', definition: '组上报：近 7 天办结数', read: reported('件', 'closed_last_7d') }
});

function list(v, name, max) {
  if (!Array.isArray(v) || !v.length || v.length > max || !v.every(x => isId(x)) || new Set(v).size !== v.length) throw new HelmError(400, 'BAD_INPUT', name + ' must be 1 to ' + max + ' distinct ids');
  return v;
}

function runCompare(input, gw, now) {
  onlyKeys(input, ['groups', 'metrics'], 'body');
  const groups = list(input.groups, 'groups', 12), names = input.metrics === undefined ? Object.keys(METRICS) : list(input.metrics, 'metrics', 20);
  if (groups.length < 2) throw new HelmError(400, 'BAD_INPUT', 'groups needs at least 2 ids to compare');
  const unknown = names.filter(n => !Object.prototype.hasOwnProperty.call(METRICS, n));
  if (unknown.length) throw new HelmError(400, 'UNKNOWN_METRIC', 'not in the metric set: ' + unknown.join(', '));
  const ledger = createLedger(gw);
  const work = gw.objects.filter(o => o.object_ref.type !== P.FLEET_TYPE && o.object_ref.type !== P.GROUP_TYPE);
  const rows = names.map(metric => ({
    metric, unit: METRICS[metric].unit, definition: METRICS[metric].definition,
    cells: groups.map(group => ({ group, ...METRICS[metric].read({ gw, ledger, now, group, metric, members: work.filter(o => o.group === group) }) }))
  }));
  /* Case-line objects carry no group after filtering, so no group total can include them; say so. */
  return { endpoint: 'compare', groups, rows, note: '案件线对象不带组信息，不计入任何组。', citations: ledger.list };
}

module.exports = { runCompare, METRICS };
