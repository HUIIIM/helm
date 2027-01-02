'use strict';
/* Fictional data for self-tests, in the object layer's form. Pinewick Lanterns is the same invented company as
 * demo-snapshot.json. */
const AS_OF = '2027-01-02T06:00:00Z';
const o = (id, state, fields = {}, edges = []) => ({ id, type: id.split(':')[0], state, source: 'demo', ...fields, edges: edges.map(([rel, to]) => ({ rel, to })) });

const SET = {
  source: 'demo',
  generated_at: AS_OF,
  objects: [
    o('group:studio', 'active', { age_days: 90, counts: { members: 1, tasks_open: 1, tasks_blocked: 1, tasks_done: 4 } }),
    o('group:supply', 'blocked', { age_days: 60, counts: { members: 1, tasks_open: 1 } }),
    o('group:care', 'active', { age_days: 30 }),
    o('person:demo-lin', 'active', { display_name: '虚构成员林' }, [['belongs_to', 'group:studio']]),
    o('goal:demo-spring', 'active', { number: 'PW-G-01', display_name: '春季灯笼系列上市', keywords: ['样品'], last_activity_at: '2027-01-01T20:00:00Z' }, [['assigned_to', 'group:studio']]),
    o('goal:demo-rental', 'proposed', { number: 'PW-G-02', display_name: '灯笼租赁试点', last_activity_at: '2027-01-01T15:00:00Z' }, [['assigned_to', 'group:care']]),
    o('goal:demo-supplier', 'active', { number: 'PW-G-03', display_name: '第二家玻璃供应商认证', keywords: ['耐热测试'], last_activity_at: '2027-01-02T04:30:00Z' }, [['assigned_to', 'group:supply']]),
    o('goal:demo-cash', 'active', { number: 'PW-G-04', display_name: '保留六个月运营现金', last_activity_at: '2027-01-01T22:00:00Z' }),
    o('task:demo-photos', 'blocked', { number: 'PW-T-01', display_name: '产品目录重拍', keywords: ['摄影棚'], last_activity_at: '2026-12-17T06:00:00Z' }, [['belongs_to', 'goal:demo-spring'], ['assigned_to', 'group:studio'], ['assigned_to', 'person:demo-lin']]),
    o('task:demo-sizeguide', 'queued', { number: 'PW-T-02', display_name: '折叠灯笼尺寸指南', last_activity_at: '2027-01-01T15:00:00Z' }, [['assigned_to', 'group:care'], ['references', 'goal:demo-cash']]),
    o('task:demo-parcels', 'done', { number: 'PW-T-03', display_name: '迟到包裹致歉信', last_activity_at: '2027-01-01T18:00:00Z' }, [['assigned_to', 'group:care']]),
    o('task:demo-deposit', 'awaiting_chairman', { number: 'PW-T-04', gate: 'payment_click', display_name: '样品押金付款点按' }),
    o('tracked_item:demo-kiln', 'awaiting_chairman', { number: 'PW-K-01', gate: 'physical_gate', display_name: '窑炉钥匙当面交接' }, [['assigned_to', 'group:care']]),
    o('deliverable:demo-hinges', 'in_review', { number: 'PW-D-01', display_name: '备用铰链采购清单', last_activity_at: '2027-01-01T12:00:00Z' }, [['assigned_to', 'group:supply']])
  ],
  events: [
    { event_id: 'event:demo-1', at: '2027-01-02T04:30:00Z', kind: 'reply', object_refs: ['goal:demo-supplier', 'group:supply'], summary: '首轮耐热测试未通过' },
    { event_id: 'event:demo-2', at: '2027-01-01T20:00:00Z', kind: 'decision', object_refs: ['goal:demo-spring'], summary: '第四件样品获批' },
    { event_id: 'event:demo-3', at: '2027-01-01T06:00:00Z', kind: 'state_change', object_refs: ['tracked_item:demo-kiln'] },
    { event_id: 'event:demo-4', at: '2026-12-28T06:00:00Z', kind: 'state_change', object_refs: ['deliverable:demo-hinges'] },
    { event_id: 'event:demo-5', at: '2027-01-01T10:00:00Z', kind: 'state_change', object_refs: ['case:demo-1'] }
  ],
  case_line: [{ ref: 'case:demo-1', display_name: '虚构案件一', state: 'active', last_activity_at: '2027-01-01T10:00:00Z' }]
};
/* What the object model has no field for; see gateway.js. */
const SIGNALS = {
  objects: {
    'group:studio': { last_success_at: '2027-01-02T05:00:00Z', last_status: 'ok', metrics: { closed_7d: { value: 6, unit: '件', basis: 'closed_last_7d' } } },
    'group:supply': { last_success_at: '2027-01-02T05:00:00Z', last_status: 'ok', metrics: { closed_7d: { value: 9, unit: '件', basis: 'closed_last_30d' } } },
    'group:care': { last_success_at: '2027-01-02T05:00:00Z', last_status: 'ok' },
    'goal:demo-spring': { cf: 0 },
    'task:demo-photos': { cf: 0 },
    'goal:demo-supplier': { cf: 3, last_status: 'failed', errored_since: '2027-01-01T04:30:00Z' },
    'deliverable:demo-hinges': { cf: 0, due_at: '2027-01-01T06:00:00Z' },
    'task:demo-sizeguide': { last_status: 'ok' },
    'goal:demo-cash': { markings: ['demo-finance'] },
    'task:demo-deposit': { markings: ['demo-finance'], waiting_since: '2027-01-01T06:00:00Z' }
  }
};

module.exports = { name: 'demo-pinewick', now: () => Date.parse(AS_OF), load: () => structuredClone(SET), loadSignals: () => structuredClone(SIGNALS) };
