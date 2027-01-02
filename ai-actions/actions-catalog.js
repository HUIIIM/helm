'use strict';
/* The closed action catalogue (SUP-006 addendum, rule 2). An action not listed here does not exist; there is no
 * free-form command. Rule 4: nothing here pays, and the module refuses to load if an entry is added that could. */
const { HelmError, onlyKeys, isId, parseTime, deepFreeze } = require('./util');

const CATALOG_VERSION = 1;
const NUDGE_REASONS = { stalled_over_age: '停滞超龄', cf_at_least: 'CF 达到阈值', pending_over_age: '待决超龄' };
const text = (v, name, max) => { if (typeof v !== 'string' || !v.trim() || v.length > max) throw new HelmError(400, 'BAD_PAYLOAD', name + ' must be 1 to ' + max + ' characters'); };

const CATALOG = {
  dispatch: {
    label: '派单',
    target_types: ['goal', 'task'],
    target_face: '受派线自有收件面',
    effect: '向受派线投递一张派单，请其处理目标对象；不改变对象状态',
    revoke: 'dry_run 前后均可撤销（revoke），撤销后不可再推进；真执行后的撤销须由受派线面另发撤单，本模块不提供',
    fields: ['assignee_line', 'brief', 'due_at'],
    validate(p) {
      onlyKeys(p, this.fields, 'payload');
      if (!isId(p.assignee_line, 64)) throw new HelmError(400, 'BAD_PAYLOAD', 'assignee_line missing');
      text(p.brief, 'brief', 2000);
      if (p.due_at !== undefined && parseTime(p.due_at) === null) throw new HelmError(400, 'BAD_PAYLOAD', 'due_at must be an ISO time with a zone');
    },
    render: (t, p) => '【派单】' + t.name + '\n受派线：' + p.assignee_line + '\n要求：' + p.brief + (p.due_at ? '\n期限：' + p.due_at : '')
  },
  nudge: {
    label: '催办',
    target_types: ['goal', 'task', 'decision'],
    target_face: '目标对象负责线自有收件面',
    effect: '向负责线投递一条催办提醒；不改变对象状态，不代替其作决定',
    revoke: 'dry_run 前后均可撤销（revoke），撤销后不可再推进；真执行后的提醒不可收回，只能另发更正',
    fields: ['reason', 'note'],
    validate(p) {
      onlyKeys(p, this.fields, 'payload');
      if (!Object.prototype.hasOwnProperty.call(NUDGE_REASONS, p.reason)) throw new HelmError(400, 'BAD_PAYLOAD', 'reason not in the closed set');
      if (p.note !== undefined) text(p.note, 'note', 500);
    },
    render: (t, p) => '【催办】' + t.name + '\n原因：' + NUDGE_REASONS[p.reason] + (p.note ? '\n说明：' + p.note : '')
  }
};

const MONEY = /pay|spend|amount|price|currency|invoice|transfer|refund|purchase|fund|付款|支付|转账|金额|退款|采购/i;
function assertNoPayment(catalog) {
  for (const [kind, d] of Object.entries(catalog)) if ([kind, d.label, d.effect, ...d.fields, ...d.target_types].some(s => MONEY.test(s))) throw new Error('payment-class action is excluded from the catalogue: ' + kind);
}
assertNoPayment(CATALOG);
deepFreeze(CATALOG);

function getAction(kind) {
  if (typeof kind !== 'string' || !Object.prototype.hasOwnProperty.call(CATALOG, kind)) throw new HelmError(400, 'NOT_IN_CATALOG', 'action is not in the closed catalogue');
  return CATALOG[kind];
}
function describe() {
  return { catalog_version: CATALOG_VERSION, actions: Object.entries(CATALOG).map(([kind, d]) => ({ kind, label: d.label, target_types: d.target_types, target_face: d.target_face, effect: d.effect, revoke: d.revoke, payload_fields: d.fields })) };
}

module.exports = { CATALOG, CATALOG_VERSION, getAction, describe, assertNoPayment };
