'use strict';
/* Groups side by side. One definition per metric for all groups; a cell without data says so and holds null. */
const P = require('./policy');
const M = require('./object-model');
const { HelmError, onlyKeys, isId, parseTime, isPlain, round1 } = require('./util');
const { createLedger } = require('./citations');
const { requireAiView } = require('./gateway');
const { evaluateRule, waitingSince, cfOf } = require('./alerts');

const missing = reason => ({ value: null, status: P.MISSING, reason });
const ids = xs => xs.map(h => h.object_ref);
const ruleHits = (criterion, c) => { const r = evaluateRule({ rule_id: 'compare', subscriber: 'compare', criterion }, { objects: c.members, events: c.gw.events, signalsOf: c.gw.signalsOf }, c.now); return { hits: ids(r.hits), skipped: r.not_evaluable.length }; };

/* Counted from member objects. `skipped` = members the metric should cover but cannot: shown with the value. */
const derived = compute => c => {
  if (!c.members.length) return missing('no_objects');
  const r = compute(c);
  if (r.value === null) return missing(r.reason);
  const hits = r.hits.map(ref => c.gw.get(ref));
  return { value: r.value, status: r.skipped ? 'partial' : 'ok', skipped: r.skipped || 0, cites: [c.ledger.segment('tracked', 'group=' + c.group + ',' + c.metric, c.members, hits)] };
};
/* Reported by the group object itself. Usable only on the exact basis and unit declared here. */
const reported = (unit, basis) => c => {
  const g = c.gw.get(c.group), all = g && c.gw.signalsOf(g.id).metrics, m = all && Object.prototype.hasOwnProperty.call(all, c.metric) ? all[c.metric] : undefined;
  if (!isPlain(m) || !Number.isFinite(m.value)) return missing('not_reported');
  if (m.unit !== unit || m.basis !== basis) return missing('different_basis');
  return { value: m.value, status: 'ok', skipped: 0, cites: [c.ledger.object(g)] };
};

/* The group object's own counts in the object layer, which states no period for them. */
const counted = (key, what) => ({
  unit: '件', definition: '组对象自报：' + what + '（counts.' + key + '，起算时段未声明）',
  read: c => { const g = c.gw.get(c.group), v = g && g.counts && g.counts[key]; return Number.isInteger(v) ? { value: v, status: 'ok', skipped: 0, cites: [c.ledger.object(g)] } : missing('not_reported'); }
});

const METRICS = Object.freeze({
  object_count: { unit: '件', definition: '隶属或派给该组的工作对象数（目标、跟踪项、交付物、任务）', read: derived(c => ({ value: c.members.length, hits: c.members.map(o => o.id) })) },
  stalled_count: { unit: '件', definition: '停滞对象数：有节律的静默超过 ' + P.STALLED_RHYTHM_HOURS + ' 小时，无节律的超过 ' + P.STALLED_HOURS + ' 小时', read: derived(c => { const r = ruleHits('stalled', c); return { value: r.hits.length, ...r }; }) },
  overdue_count: { unit: '件', definition: '过期限而未完成的对象数', read: derived(c => { const r = ruleHits('overdue', c); return { value: r.hits.length, ...r }; }) },
  oldest_pending_hours: {
    unit: '小时', definition: '待决对象中最长的等待时长', read: derived(c => {
      const since = o => parseTime(waitingSince(o, c.gw.signalsOf(o.id), c.gw.events, c.now)), pending = c.members.filter(M.isPending), ok = pending.filter(o => { const t = since(o); return t !== null && t <= c.now; });
      if (!ok.length) return { value: null, reason: pending.length ? 'no_time' : 'no_pending_objects' };
      const top = ok.reduce((a, b) => since(b) < since(a) ? b : a);
      return { value: round1((c.now - since(top)) / P.HOUR), hits: [top.id], skipped: pending.length - ok.length };
    })
  },
  cf_max: {
    unit: '次', definition: '该组对象连续失败次数（CF）的最大值', read: derived(c => {
      const cf = o => cfOf(c.gw.signalsOf(o.id)), ok = c.members.filter(o => !cf(o).skip);
      if (!ok.length) return { value: null, reason: 'no_cf' };
      const top = ok.reduce((a, b) => cf(b).observed > cf(a).observed ? b : a);
      return { value: cf(top).observed, hits: [top.id], skipped: c.members.length - ok.length };
    })
  },
  reported_tasks_open: counted('tasks_open', '未结任务数'), reported_tasks_blocked: counted('tasks_blocked', '受阻任务数'), reported_tasks_done: counted('tasks_done', '已完成任务数'),
  closed_7d: { unit: '件', definition: '组上报：近 7 天办结数', read: reported('件', 'closed_last_7d') }
});

function list(v, name, max) {
  if (!Array.isArray(v) || !v.length || v.length > max || !v.every(x => isId(x)) || new Set(v).size !== v.length) throw new HelmError(400, 'BAD_INPUT', name + ' must be 1 to ' + max + ' distinct ids');
  return v;
}

function runCompare(input, gw, now) {
  requireAiView(gw);
  onlyKeys(input, ['groups', 'metrics'], 'body');
  const groups = list(input.groups, 'groups', 12), names = input.metrics === undefined ? Object.keys(METRICS) : list(input.metrics, 'metrics', 20);
  if (groups.length < 2) throw new HelmError(400, 'BAD_INPUT', 'groups needs at least 2 ids to compare');
  if (groups.some(g => !M.isObjectId(g) || !g.startsWith('group:'))) throw new HelmError(400, 'BAD_INPUT', 'groups takes group ids, like group:north');
  const unknown = names.filter(n => !Object.prototype.hasOwnProperty.call(METRICS, n));
  if (unknown.length) throw new HelmError(400, 'UNKNOWN_METRIC', 'not in the metric set: ' + unknown.join(', '));
  const ledger = createLedger(gw);
  const work = gw.objects.filter(M.isWork);
  const rows = names.map(metric => ({
    metric, unit: METRICS[metric].unit, definition: METRICS[metric].definition,
    cells: groups.map(group => ({ group, ...METRICS[metric].read({ gw, ledger, now, group, metric, members: work.filter(o => M.groupsOf(o).includes(group)) }) }))
  }));
  return { endpoint: 'compare', groups, rows, citations: ledger.list, visibility: ledger.visibility(['ai', 'group'], work) };
}

module.exports = { runCompare, METRICS };
