'use strict';
/* One-tap situation briefing: anomalies in four classes, fleet counts, points per domain. Template only.
 * Every number sits in a { value, cites } node; text refers to them as {n0}, {n1}, ... and is filled from the nodes. */
const P = require('./policy');
const { onlyKeys } = require('./util');
const { createLedger } = require('./citations');
const { CRITERIA, evaluateRule } = require('./alerts');

function line(template, numbers) {
  return { text: template.replace(/\{n(\d+)\}/g, (_, i) => numbers[i].value === null ? P.MISSING : String(numbers[i].value)), numbers, cites: [...new Set(numbers.flatMap(n => n.cites))] };
}
/* PROVISIONAL: the brief says four classes and gives three criteria; the fourth here is a fleet unit not healthy. */
const CLASSES = [['stalled_over_age', '停滞超龄'], ['cf_at_least', 'CF 达到阈值'], ['pending_over_age', '待决超龄'], ['fleet_unhealthy', '舰队异常']];

function runBriefing(input, gw, now) {
  onlyKeys(input, [], 'body');
  const ledger = createLedger(gw);
  const fleet = gw.objects.filter(o => o.object_ref.type === P.FLEET_TYPE);
  const work = gw.objects.filter(o => o.object_ref.type !== P.FLEET_TYPE && o.object_ref.type !== P.GROUP_TYPE);
  const count = (segment, filter, pool, hits) => ({ value: hits.length, cites: [ledger.segment(segment, filter, pool.length, hits)] });

  const anomalies = CLASSES.map(([key, label]) => {
    if (key === 'fleet_unhealthy') {
      if (!fleet.length) return { class: key, label, status: P.NO_EVIDENCE, text: label + '：' + P.NO_EVIDENCE, items: [] };
      const bad = fleet.filter(o => o.state === 'degraded' || o.state === 'down');
      const unknown = fleet.filter(o => o.state === 'unknown');
      return { class: key, label, status: 'ok', ...line(label + '：{n0} 个，状态未知 {n1} 个', [count('fleet', 'state in degraded,down', fleet, bad), count('fleet', 'state=unknown', fleet, unknown)]), items: bad.map(o => ({ text: (o.title || o.object_ref.id) + '：' + o.state, cites: [ledger.object(o)] })) };
    }
    const c = CRITERIA[key], pool = work.filter(c.applies);
    const r = evaluateRule({ rule_id: 'briefing-' + key, subscriber: 'briefing', criterion: key }, { objects: work, events: gw.events }, now);
    const at = xs => xs.map(h => gw.get(h.object_ref));
    return {
      class: key, label, status: 'ok', threshold: c.default + ' ' + c.unit,
      ...line(label + '：{n0} 件，无法判定 {n1} 件', [count('objects', key + ' ' + c.default + ' ' + c.unit, pool, at(r.hits)), count('objects', key + ' not evaluable', pool, at(r.not_evaluable))]),
      items: r.hits.map(h => { const o = gw.get(h.object_ref), n = { value: h.observed, unit: h.unit, cites: [ledger.object(o)] }; return line((o.title || o.object_ref.id).replace(/[{}]/g, '') + '：{n0} ' + (h.unit === 'hours' ? '小时' : '次'), [n]); })
    };
  });

  const states = ['healthy', 'degraded', 'down', 'unknown'];
  const fleetSection = fleet.length
    ? { status: 'ok', ...line('舰队共 {n0} 个：正常 {n1}、降级 {n2}、离线 {n3}、未知 {n4}', [count('fleet', 'all', fleet, fleet), ...states.slice(0, 3).map(s => count('fleet', 'state=' + s, fleet, fleet.filter(o => o.state === s))), count('fleet', 'state=other', fleet, fleet.filter(o => !states.slice(0, 3).includes(o.state)))]) }
    : { status: P.NO_EVIDENCE, text: '舰队：' + P.NO_EVIDENCE };

  const domains = [...new Set(work.map(o => o.line))].sort().map(name => {
    const pool = work.filter(o => o.line === name), pick = (f, p) => count('objects', 'line=' + name + ',' + f, pool, pool.filter(p));
    return {
      domain: name,
      ...line((name === P.CASE_LINE ? '案件线' : name.replace(/[{}]/g, '')) + '：共 {n0} 件，推进中 {n1}、受阻 {n2}、待决 {n3}、已完成 {n4}', [pick('all', () => true), pick('state in open,in_progress', o => o.state === 'open' || o.state === 'in_progress'), pick('state=blocked', o => o.state === 'blocked'), pick('state=pending', o => o.state === 'pending'), pick('state=done', o => o.state === 'done')])
    };
  });

  return { endpoint: 'briefing', anomalies, fleet: fleetSection, domains, domains_status: work.length ? 'ok' : P.NO_EVIDENCE, citations: ledger.list };
}

module.exports = { runBriefing, CLASSES };
