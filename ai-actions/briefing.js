'use strict';
/* One-tap situation briefing: anomalies in four classes, fleet counts, points per domain. Template only.
 * Every number sits in a { value, cites } node; text refers to them as {n0}, {n1}, ... and is filled from the nodes. */
const P = require('./policy');
const M = require('./object-model');
const { onlyKeys } = require('./util');
const { createLedger } = require('./citations');
const { requireAiView, segmentOf } = require('./gateway');
const { CLASSES, anomalyIndex } = require('./alerts');

function line(template, numbers) {
  return { text: template.replace(/\{n(\d+)\}/g, (_, i) => numbers[i].value === null ? P.MISSING : String(numbers[i].value)), numbers, cites: [...new Set(numbers.flatMap(n => n.cites))] };
}
const LABEL = { awaiting_chairman: '等董事长', overdue: '已逾期', errored: '出错', stalled: '停滞' };

function runBriefing(input, gw, now) {
  requireAiView(gw);
  onlyKeys(input, [], 'body');
  const ledger = createLedger(gw);
  const all = gw.objects, fleet = all.filter(o => segmentOf(o) === 'fleet'), work = all.filter(M.isWork);
  const count = (segment, filter, pool, hits) => ({ value: hits.length, cites: [ledger.segment(segment, filter, pool, hits)] });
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
      lines: r.entries.map(e => { const o = gw.get(e.object_ref); return line(M.nameOf(o).replace(/[{}]/g, '') + '：已 {n0} 小时', [{ value: e.age_hours, unit: 'hours', cites: [ledger.object(o)] }]); })
    };
  });

  /* The fleet is the groups of the object layer. */
  const fleetSection = fleet.length
    ? { status: 'ok', ...line('舰队共 {n0} 组：活跃 {n1}、空闲 {n2}、受阻 {n3}、离线 {n4}、未知 {n5}', [count('fleet', 'all', fleet, fleet), ...M.STATES.group.map(s => count('fleet', 'state=' + s, fleet, fleet.filter(o => o.state === s)))]) }
    : { status: P.NO_EVIDENCE, text: '舰队：' + P.NO_EVIDENCE };

  /* A domain is a group. An object of two groups counts in both; one of none is listed under 未归组. */
  const bucket = o => M.isEnded(o) ? 'ended' : M.isPending(o) ? 'pending' : o.state === 'blocked' ? 'blocked' : o.state === 'unknown' ? 'unknown' : 'moving';
  const domains = [...[...new Set(work.flatMap(M.groupsOf))].sort(), null].map(group => {
    const pool = work.filter(o => group ? M.groupsOf(o).includes(group) : !M.groupsOf(o).length), pick = (f, p) => count('tracked', 'group=' + (group || 'none') + ',' + f, pool, pool.filter(p));
    return pool.length ? { domain: group, ...line((group || '未归组') + '：共 {n0} 件，推进中 {n1}、受阻 {n2}、待决 {n3}、已结 {n4}、未知 {n5}', [pick('all', () => true), ...['moving', 'blocked', 'pending', 'ended', 'unknown'].map(b => pick(b, o => bucket(o) === b))]) } : null;
  }).filter(Boolean);

  return { endpoint: 'briefing', anomalies, fleet: fleetSection, domains, domains_status: work.length ? 'ok' : P.NO_EVIDENCE, citations: ledger.list, visibility: ledger.visibility(['ai', 'overview'], ledger.list.length ? [] : gw.objects) };
}

module.exports = { runBriefing };
