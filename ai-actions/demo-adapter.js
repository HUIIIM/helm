'use strict';
/* Fictional data for self-tests. Pinewick Lanterns is the same invented company as demo-snapshot.json. */
const AS_OF = '2027-01-02T06:00:00Z';
const ref = (type, id) => ({ type, id });

const SNAPSHOT = {
  source_read_at: AS_OF,
  objects: [
    { object_ref: ref('group', 'studio'), line: 'product', state: 'in_progress', as_of: '2027-01-02T05:00:00Z', last_success_at: '2027-01-02T05:00:00Z', last_status: 'ok', display_name: '设计组', metrics: { closed_7d: { value: 6, unit: '件', basis: 'closed_last_7d' } } },
    { object_ref: ref('group', 'supply'), line: 'operations', state: 'in_progress', as_of: '2027-01-02T05:00:00Z', last_success_at: '2027-01-02T05:00:00Z', last_status: 'ok', display_name: '供应组', metrics: { closed_7d: { value: 9, unit: '件', basis: 'closed_last_30d' } } },
    { object_ref: ref('group', 'care'), line: 'operations', state: 'in_progress', as_of: '2027-01-02T05:00:00Z', last_success_at: '2027-01-02T05:00:00Z', last_status: 'ok', display_name: '客服组' },
    { object_ref: ref('goal', 'demo-goal-spring'), line: 'product', group: 'studio', state: 'in_progress', as_of: '2027-01-01T20:00:00Z', display_name: '春季灯笼系列上市', summary: '样品已批四件，余两件待复核', last_activity_at: '2027-01-01T20:00:00Z', metrics: { cf: 0 } },
    { object_ref: ref('task', 'demo-task-photos'), line: 'product', group: 'studio', state: 'blocked', as_of: '2027-01-01T09:00:00Z', display_name: '产品目录重拍', summary: '摄影棚档期未定', last_activity_at: '2026-12-17T06:00:00Z', metrics: { cf: 0 } },
    { object_ref: ref('goal', 'demo-goal-supplier'), line: 'operations', group: 'supply', state: 'in_progress', as_of: '2027-01-02T04:30:00Z', display_name: '第二家玻璃供应商认证', summary: '两家送样，首轮耐热测试未过', last_activity_at: '2027-01-02T04:30:00Z', last_status: 'failed', errored_since: '2027-01-01T04:30:00Z', metrics: { cf: 3 } },
    { object_ref: ref('decision', 'demo-dec-hinges'), line: 'operations', group: 'supply', state: 'pending', as_of: '2027-01-01T12:00:00Z', display_name: '备用铰链采购数量', summary: '等负责人定数量', pending_since: '2026-12-28T06:00:00Z', due_at: '2027-01-01T06:00:00Z', metrics: { cf: 0 } },
    { object_ref: ref('task', 'demo-task-parcels'), line: 'operations', group: 'care', state: 'done', as_of: '2027-01-01T18:00:00Z', display_name: '迟到包裹致歉信', summary: '六位客户均已草拟', last_activity_at: '2027-01-01T18:00:00Z' },
    { object_ref: ref('task', 'demo-task-sizeguide'), line: 'product', group: 'care', state: 'open', as_of: '2027-01-01T15:00:00Z', display_name: '折叠灯笼尺寸指南', summary: '待排期', last_activity_at: '2027-01-01T15:00:00Z', last_status: 'ok' },
    { object_ref: ref('decision', 'demo-dec-kiln'), line: 'operations', group: 'care', state: 'pending', gate: 'physical', as_of: '2027-01-01T06:00:00Z', display_name: '窑炉钥匙当面交接', summary: '须本人到场', pending_since: '2027-01-01T06:00:00Z' },
    { object_ref: ref('decision', 'demo-dec-deposit'), line: 'finance', markings: ['demo-finance'], state: 'pending', gate: 'payment_click', as_of: '2027-01-01T06:00:00Z', display_name: '样品押金付款点按', pending_since: '2027-01-01T06:00:00Z' },
    { object_ref: ref('goal', 'demo-goal-cash'), line: 'finance', markings: ['demo-finance'], state: 'in_progress', as_of: '2027-01-01T22:00:00Z', display_name: '保留六个月运营现金', summary: '现金储备复核中', last_activity_at: '2027-01-01T22:00:00Z' },
    { object_ref: ref('fleet_unit', 'demo-seat-1'), line: 'fleet', state: 'healthy', as_of: '2027-01-02T05:55:00Z', rhythmic: true, last_success_at: '2027-01-02T05:55:00Z', last_status: 'ok', display_name: '一号席' },
    { object_ref: ref('fleet_unit', 'demo-seat-2'), line: 'fleet', state: 'healthy', as_of: '2027-01-02T05:55:00Z', rhythmic: true, last_success_at: '2027-01-02T05:55:00Z', last_status: 'ok', display_name: '二号席' },
    { object_ref: ref('fleet_unit', 'demo-seat-3'), line: 'fleet', state: 'degraded', as_of: '2027-01-02T05:50:00Z', rhythmic: true, last_success_at: '2027-01-02T05:50:00Z', last_status: 'ok', display_name: '三号席' },
    /* Deliberately over-filled: everything beyond the four fields must be gone from every response. */
    { object_ref: { type: 'case', id: 'demo-case-1', label: 'CASE-CANARY-LABEL' }, line: 'case', group: 'studio', state: 'pending', as_of: '2027-01-01T10:00:00Z', display_name: '虚构案件一', title: 'CASE-CANARY-TITLE 灯罩纠纷', last_activity_at: '2027-01-01T10:00:00Z', summary: 'CASE-CANARY-SUMMARY 琥珀仓库', pending_since: '2026-12-01T00:00:00Z', metrics: { cf: 9 } }
  ],
  events: [
    { event_id: 'demo-ev-1', kind: 'check_failed', object_ref: ref('goal', 'demo-goal-supplier'), at: '2027-01-02T04:30:00Z', summary: '耐热测试第三次未通过' },
    { event_id: 'demo-ev-2', kind: 'sample_approved', object_ref: ref('goal', 'demo-goal-spring'), at: '2027-01-01T20:00:00Z', summary: '第四件样品获批' },
    { event_id: 'demo-ev-4', kind: 'assigned', object_ref: ref('task', 'demo-task-photos'), at: '2027-01-01T09:00:00Z', summary: '指派给 demo-user 跟进', to: 'demo-user' },
    { event_id: 'demo-ev-5', kind: 'state_change', object_ref: ref('case', 'demo-case-1'), at: '2027-01-01T10:00:00Z', summary: 'CASE-CANARY-CHANGE' },
    { event_id: 'demo-ev-3', kind: 'filed', object_ref: ref('case', 'demo-case-1'), at: '2027-01-01T10:00:00Z', summary: 'CASE-CANARY-EVENT' }
  ]
};

module.exports = { name: 'demo-pinewick', fictional: true, now: () => Date.parse(AS_OF), load: () => structuredClone(SNAPSHOT) };
