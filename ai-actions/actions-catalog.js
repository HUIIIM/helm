'use strict';
/* The closed action catalogue (SUP-006 addendum, rule 2): which actions an object type carries, their typed payload,
 * the conditions for submitting them, and the state change they stand for. An action not listed here does not exist;
 * there is no free-form command. Rule 4: nothing here pays, and the module refuses to load if an entry could. */
const P = require('./policy');
const { HelmError, onlyKeys, isId, parseTime, deepFreeze } = require('./util');

const CATALOG_VERSION = 2;
const NUDGE_REASONS = { stalled: '停滞', errored: '出错', overdue: '已逾期', pending_over_age: '待决超龄' };
const WORK = ['goal', 'task', 'decision'], ANY = [...WORK, 'group', 'fleet_unit'];
const LIVE = ['open', 'in_progress', 'blocked', 'pending'];
const REVOKE = '真执行之前可随时撤销（revoke），撤销后不可再推进；真执行之后不可收回，只能在同一对象上另发更正';
const body = (label, required = true) => ({ body: { type: 'text', label, max: 2000, required } });
const due = { due_at: { type: 'time', label: '期限', required: false } };

/* states: object states in which the action may be submitted; null = any.
 * state_effect: {from: to}; a state not listed stays as it is. PROVISIONAL until the object layer defines it. */
const CATALOG = {
  annotate: { label: '批注', communication: true, target_types: ANY, states: null, state_effect: {}, target_face: '对象所属组的收件面', effect: '在对象上留一条批注，供所属组知悉', params: body('批注') },
  question: { label: '提问', communication: true, target_types: ANY, states: null, state_effect: {}, target_face: '对象所属组的收件面', effect: '请所属组就该对象作答', params: body('问题') },
  instruct: { label: '指令', communication: true, target_types: ANY, states: [...LIVE, 'healthy', 'degraded'], state_effect: { open: 'in_progress' }, target_face: '对象所属组的收件面', effect: '请所属组按指令推进该对象', params: { ...body('指令'), ...due } },
  approve: { label: '批准', communication: true, target_types: WORK, states: ['pending'], state_effect: { pending: 'in_progress' }, target_face: '对象所属组的收件面', effect: '同意该待决对象按所示内容推进', params: body('附言', false) },
  reject: { label: '驳回', communication: true, target_types: WORK, states: ['pending'], state_effect: { pending: 'blocked' }, target_face: '对象所属组的收件面', effect: '退回该待决对象，须按理由修改后重提', params: body('理由') },
  dispatch: { label: '派单', communication: false, target_types: ['goal', 'task'], states: LIVE, state_effect: {}, target_face: '受派组的收件面', effect: '向受派组投递一张派单，请其处理该对象', params: { assignee_line: { type: 'id', label: '受派组', max: 64, required: true }, brief: { type: 'text', label: '要求', max: 2000, required: true }, ...due } },
  nudge: { label: '催办', communication: false, target_types: WORK, states: LIVE, state_effect: {}, target_face: '对象所属组的收件面', effect: '向所属组投递一条提醒，不代其作决定', params: { reason: { type: 'enum', label: '原因', values: NUDGE_REASONS, required: true }, note: { type: 'text', label: '说明', max: 500, required: false } } }
};
for (const d of Object.values(CATALOG)) d.revoke = REVOKE;

const MONEY = /pay|spend|amount|price|currency|invoice|transfer|refund|purchase|fund|付款|支付|转账|金额|退款|采购/i;
function assertNoPayment(catalog) {
  for (const [kind, d] of Object.entries(catalog)) if ([kind, d.label, d.effect, ...Object.keys(d.params), ...d.target_types].some(s => MONEY.test(s))) throw new Error('payment-class action is excluded from the catalogue: ' + kind);
}
assertNoPayment(CATALOG);
deepFreeze(CATALOG);

function getAction(kind) {
  if (typeof kind !== 'string' || !Object.prototype.hasOwnProperty.call(CATALOG, kind)) throw new HelmError(400, 'NOT_IN_CATALOG', 'action is not in the closed catalogue');
  return CATALOG[kind];
}
function checkPayload(def, p) {
  onlyKeys(p, Object.keys(def.params), 'payload');
  const bad = m => { throw new HelmError(400, 'BAD_PAYLOAD', m); };
  for (const [name, t] of Object.entries(def.params)) {
    const v = p[name];
    if (v === undefined) { if (t.required) bad(name + ' is required'); continue; }
    if (t.type === 'text' && (typeof v !== 'string' || !v.trim() || v.length > t.max)) bad(name + ' must be 1 to ' + t.max + ' characters');
    if (t.type === 'id' && !isId(v, t.max)) bad(name + ' must be an id');
    if (t.type === 'time' && parseTime(v) === null) bad(name + ' must be an ISO time with a zone');
    if (t.type === 'enum' && (typeof v !== 'string' || !Object.prototype.hasOwnProperty.call(t.values, v))) bad(name + ' is not in the closed set');
  }
}
/* Submission conditions, each with its own result, so a face can say why a button is off. */
function conditions(kind, obj) {
  const d = CATALOG[kind];
  return [
    { condition: 'target_type', ok: d.target_types.includes(obj.object_ref.type) },
    { condition: 'object_state', ok: d.states === null || d.states.includes(obj.state) },
    /* An object whose gate is a payment click moves only by that click, never by an action from here. */
    { condition: 'not_payment_gate', ok: obj.gate !== 'payment_click' || ['annotate', 'question', 'reject', 'nudge'].includes(kind) }
  ];
}
/* Case-line objects carry no action of any kind. This is fixed here, not read from the catalogue or a setting. */
function actionsFor(view, ref) {
  if (view.getCase(ref)) return { status: 'case_line_excluded', actions: [] };
  const obj = view.get(ref);
  if (!obj) return { status: 'no_target', actions: [] };
  return {
    status: 'ok',
    actions: Object.entries(CATALOG).filter(([, d]) => d.target_types.includes(obj.object_ref.type)).map(([kind, d]) => {
      const cs = conditions(kind, obj);
      return { kind, label: d.label, available: cs.every(c => c.ok), conditions: cs, params: d.params, effect: d.effect, target_face: d.target_face, state_change: { from: obj.state, to: expectedState(kind, obj.state) }, revoke: d.revoke };
    })
  };
}
function expectedState(kind, state) { return CATALOG[kind].state_effect[state] || state; }

function render(kind, t, p, tail) {
  const d = CATALOG[kind], lines = ['【' + d.label + '】' + t];
  for (const [name, x] of Object.entries(d.params)) if (p[name] !== undefined) lines.push(x.label + '：' + (x.type === 'enum' ? x.values[p[name]] : p[name]));
  if (kind === 'approve') lines.push('本批准不构成任何付款授权');
  return [...lines, ...tail].join('\n');
}
function describe() {
  return { catalog_version: CATALOG_VERSION, actions: Object.entries(CATALOG).map(([kind, d]) => ({ kind, ...d })) };
}

module.exports = { CATALOG, CATALOG_VERSION, getAction, checkPayload, conditions, actionsFor, expectedState, render, describe, assertNoPayment };
