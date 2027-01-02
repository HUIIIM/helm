'use strict';
/* Fictional data for self-tests. Pinewick Lanterns is the same invented company as demo-snapshot.json. */
const AS_OF = '2027-01-02T06:00:00Z';
const ref = (type, id) => ({ type, id });

const SNAPSHOT = {
  as_of: AS_OF,
  objects: [
    { object_ref: ref('group', 'studio'), line: 'product', state: 'in_progress', as_of: '2027-01-02T05:00:00Z', title: '设计组', metrics: { closed_7d: { value: 6, unit: '件', basis: 'closed_last_7d' } } },
    { object_ref: ref('group', 'supply'), line: 'operations', state: 'in_progress', as_of: '2027-01-02T05:00:00Z', title: '供应组', metrics: { closed_7d: { value: 9, unit: '件', basis: 'closed_last_30d' } } },
    { object_ref: ref('group', 'care'), line: 'operations', state: 'in_progress', as_of: '2027-01-02T05:00:00Z', title: '客服组' },
    { object_ref: ref('goal', 'demo-goal-spring'), line: 'product', group: 'studio', state: 'in_progress', as_of: '2027-01-01T20:00:00Z', title: '春季灯笼系列上市', summary: '样品已批四件，余两件待复核', last_activity_at: '2027-01-01T20:00:00Z', metrics: { cf: 0 } },
    { object_ref: ref('task', 'demo-task-photos'), line: 'product', group: 'studio', state: 'blocked', as_of: '2027-01-01T09:00:00Z', title: '产品目录重拍', summary: '摄影棚档期未定', last_activity_at: '2026-12-22T06:00:00Z', metrics: { cf: 1 } },
    { object_ref: ref('goal', 'demo-goal-supplier'), line: 'operations', group: 'supply', state: 'in_progress', as_of: '2027-01-02T04:30:00Z', title: '第二家玻璃供应商认证', summary: '两家送样，首轮耐热测试未过', last_activity_at: '2027-01-02T04:30:00Z', metrics: { cf: 3 } },
    { object_ref: ref('decision', 'demo-dec-hinges'), line: 'operations', group: 'supply', state: 'pending', as_of: '2027-01-01T12:00:00Z', title: '备用铰链采购数量', summary: '等负责人定数量', pending_since: '2026-12-28T06:00:00Z', metrics: { cf: 0 } },
    { object_ref: ref('task', 'demo-task-parcels'), line: 'operations', group: 'care', state: 'done', as_of: '2027-01-01T18:00:00Z', title: '迟到包裹致歉信', summary: '六位客户均已草拟', last_activity_at: '2027-01-01T18:00:00Z' },
    { object_ref: ref('fleet_unit', 'demo-seat-1'), line: 'fleet', state: 'healthy', as_of: '2027-01-02T05:55:00Z', title: '一号席' },
    { object_ref: ref('fleet_unit', 'demo-seat-2'), line: 'fleet', state: 'healthy', as_of: '2027-01-02T05:55:00Z', title: '二号席' },
    { object_ref: ref('fleet_unit', 'demo-seat-3'), line: 'fleet', state: 'degraded', as_of: '2027-01-02T05:50:00Z', title: '三号席' },
    /* Deliberately over-filled: everything beyond the four fields must be gone from every response. */
    { object_ref: { type: 'case', id: 'demo-case-1', label: 'CASE-CANARY-LABEL' }, line: 'case', group: 'studio', state: 'pending', as_of: '2027-01-01T10:00:00Z', title: 'CASE-CANARY-TITLE 灯罩纠纷', summary: 'CASE-CANARY-SUMMARY 琥珀仓库', pending_since: '2026-12-01T00:00:00Z', metrics: { cf: 9 } }
  ],
  events: [
    { event_id: 'demo-ev-1', type: 'check_failed', object_ref: ref('goal', 'demo-goal-supplier'), at: '2027-01-02T04:30:00Z', text: '耐热测试第三次未通过' },
    { event_id: 'demo-ev-2', type: 'sample_approved', object_ref: ref('goal', 'demo-goal-spring'), at: '2027-01-01T20:00:00Z', text: '第四件样品获批' },
    { event_id: 'demo-ev-3', type: 'filed', object_ref: ref('case', 'demo-case-1'), at: '2027-01-01T10:00:00Z', text: 'CASE-CANARY-EVENT' }
  ]
};

module.exports = { name: 'demo-pinewick', fictional: true, now: () => Date.parse(AS_OF), load: () => structuredClone(SNAPSHOT) };
