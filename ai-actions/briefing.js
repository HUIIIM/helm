'use strict';
/* One-tap situation briefing: anomalies in four classes, fleet counts, points per domain. Template only.
 * Every number sits in a { value, cites } node; text refers to them as {n0}, {n1}, ... and is filled from the nodes. */
const P = require('./policy');
const { onlyKeys } = require('./util');
const { createLedger } = require('./citations');
const { requireAiView } = require('./gateway');
const { CLASSES, anomalyIndex } = require('./alerts');

function line(template, numbers) {
  return { text: template.replace(/\{n(\d+)\}/g, (_, i) => numbers[i].value === null ? P.MISSING : String(numbers[i].value)), numbers, cites: [...new Set(numbers.flatMap(n => n.cites))] };
}
const LABEL = { awaiting_chairman: '等董事长', overdue: '已逾期', errored: '出错', stalled: '停滞' };

function runBriefing(input, gw, now) {
  requireAiView(gw);
  onlyKeys(input, [], 'body');
  const ledger = createLedger(gw);
  const fleet = gw.objects.filter(o => o.object_ref.type === P.FLEET_TYPE);
  const work = gw.objects.filter(o => o.object_ref.type !== P.FLEET_TYPE && o.object_ref.type !== P.GROUP_TYPE);
  const count = (segment, filter, pool, hits) => ({ value: hits.length, cites: [ledger.segment(segment, filter, pool, hits)] });

  const all = gw.objects, segmentOf = o => o.object_ref.type === P.FLEET_TYPE ? 'fleet' : o.object_ref.type === P.GROUP_TYPE ? 'directory' : 'tracked';
  /* A class is counted over every segment; each segment is cited, as each has its own age. */
  const countAll = (filter, hits) => ({ value: hits.length, cites: ['tracked', 'fleet', 'directory'].filter(s => all.some(o => segmentOf(o) === s)).map(s => ledger.segment(s, filter, all.filter(o => segmentOf(o) === s), hits.filter(o => segmentOf(o) === s))) });
  const anomalies = CLASSES.map(cls => {
    const label = LABEL[cls];
    if (!all.length) return { class: cls, label, status: P.NO_EVIDENCE, text: label + '：' + P.NO_EVIDENCE, items: [], lines: [], discrepancies: [] };
    const r = anomalyIndex(cls, gw, now), at = xs => xs.map(x => gw.get(x.object_ref));
    return {
      class: cls, label, status: r.discrepancies.length ? 'discrepancy' : 'ok',
      ...line(label + '：{n0} 件，无法判定 {n1} 件，报差 {n2} 件', [countAll(cls, at(r.entries)), countAll(cls + ' not evaluable', at(r.not_evaluable)), countAll(cls + ' discrepancy', at(r.discrepancies))]),
      /* `items` is the contract's index form and nothing else; `lines` says the same in words, in order, cited. */
      items: r.entries, discrepancies: r.discrepancies,
      lines: r.entries.map(e => { const o = gw.get(e.object_ref); return line((o.display_name || o.object_ref.id).replace(/[{}]/g, '') + '：已 {n0} 小时', [{ value: e.age_hours, unit: 'hours', cites: [ledger.object(o)] }]); })
    };
  });

  const states = ['healthy', 'degraded', 'down', 'unknown'];
  const fleetSection = fleet.length
    ? { status: 'ok', ...line('舰队共 {n0} 个：正常 {n1}、降级 {n2}、离线 {n3}、未知 {n4}', [count('fleet', 'all', fleet, fleet), ...states.slice(0, 3).map(s => count('fleet', 'state=' + s, fleet, fleet.filter(o => o.state === s))), count('fleet', 'state=other', fleet, fleet.filter(o => !states.slice(0, 3).includes(o.state)))]) }
    : { status: P.NO_EVIDENCE, text: '舰队：' + P.NO_EVIDENCE };

  const domains = [...new Set(work.map(o => o.line))].sort().map(name => {
    const pool = work.filter(o => o.line === name), pick = (f, p) => count('tracked', 'line=' + name + ',' + f, pool, pool.filter(p));
    return {
      domain: name,
      ...line(name.replace(/[{}]/g, '') + '：共 {n0} 件，推进中 {n1}、受阻 {n2}、待决 {n3}、已完成 {n4}', [pick('all', () => true), pick('state in open,in_progress', o => o.state === 'open' || o.state === 'in_progress'), pick('state=blocked', o => o.state === 'blocked'), pick('state=pending', o => o.state === 'pending'), pick('state=done', o => o.state === 'done')])
    };
  });

  return { endpoint: 'briefing', anomalies, fleet: fleetSection, domains, domains_status: work.length ? 'ok' : P.NO_EVIDENCE, citations: ledger.list, visibility: ledger.visibility(['ai', 'overview'], ledger.list.length ? [] : gw.objects) };
}

module.exports = { runBriefing };
