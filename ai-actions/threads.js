'use strict';
/* Threads and timelines are READ OUT of the action log; nothing is stored a second time. Every sentence on an
 * object, every run and every receipt therefore has one trace, the same one the audit face shows. */
const { refKey } = require('./util');
const { CATALOG } = require('./actions-catalog');

const CLOSED = { revoked: '已撤销', invalidated: '已作废', expired: '已过期作废' };
const STATE = { proposed: '已提出，未执行', dry_run: '仅模拟，未送达', armed: '待执行', executed: '通道已回执，未核实', verified: '已核实', failed: '失败', timeout: '超时' };
const status = a => a.closed || (a.state === 'dry_run' ? 'simulated' : a.state);
const label = a => a.closed ? CLOSED[a.closed] : STATE[a.state];
const receiptUrl = a => a.result ? '/api/actions/' + a.action_id + '/receipt' : null;
/* The words of an action, as proposed. */
const words = c => c.payload.body || c.payload.brief || c.payload.note || '';

/* One event per log record, kind "communication". contentOf(action) gives the bound content, or null if it changed. */
function communications(audit, contentOf) {
  return audit.entries().map(r => {
    const a = audit.get(r.action_id), name = CATALOG[r.kind].label;
    let text;
    if (r.event === 'proposed') { const c = contentOf(a); text = name + '（' + label(a) + '）' + (c ? (words(c) ? '：' + words(c) : '') : '：内容已变更，不显示'); }
    else if (r.event === 'transition') text = name + '回执：' + STATE[r.to] + (r.result && r.result.state_from !== r.result.state_to ? '；若真执行，状态将由 ' + r.result.state_from + ' 变为 ' + r.result.state_to : '');
    else if (r.event === 'refused') text = name + '：系统拒绝推进（' + r.reason + '）';
    else text = name + '回执：' + CLOSED[r.event] + '（' + r.reason + '）';
    return { event_id: 'comm-' + r.seq, kind: 'communication', action: r.kind + '.' + (r.event === 'transition' ? r.to : r.event), object_ref: { ...r.target }, at: r.at, actor: r.initiator.principal, summary: text, action_id: r.action_id, content_hash: r.content_hash, receipt_url: r.event === 'transition' ? receiptUrl(a) : null, audit_seq: r.seq };
  });
}
/* The five communication kinds as thread entries. */
function thread(audit, contentOf, ref) {
  return audit.all().filter(a => CATALOG[a.kind].communication && refKey(a.target) === refKey(ref)).map(a => {
    const c = contentOf(a);
    return { entry_id: a.action_id, object_ref: a.target, author: a.initiator.principal, kind: a.kind, body: c ? words(c) : null, created_at: a.created_at, status: c ? status(a) : 'content_changed', receipt_url: receiptUrl(a), content_hash: a.content_hash };
  });
}

/* What a caller sees on opening an object. */
function openObject(view, ref, { audit, contentOf, actionsFor }) {
  const byTime = (a, b) => Date.parse(a.at) - Date.parse(b.at) || (a.audit_seq || 0) - (b.audit_seq || 0);
  const kase = view.getCase(ref);
  if (kase) return { object: kase, actions_status: 'case_line_excluded', actions: [], simulated_state: null, thread: [], timeline: view.caseEvents.filter(e => refKey(e.ref) === refKey(ref)).sort(byTime) };
  const obj = view.get(ref);
  if (!obj) return null;
  const found = actionsFor ? actionsFor(view, ref) : { status: 'no_actions_face', actions: [] };
  /* The real state is never touched by a dry run; what it would become is shown beside it. */
  const last = audit.all().filter(a => refKey(a.target) === refKey(ref) && a.state === 'dry_run' && !a.closed && a.result.state_from === obj.state && a.result.state_to !== obj.state).pop();
  return {
    object: obj, actions_status: found.status, actions: found.actions,
    simulated_state: last ? { state: last.result.state_to, applied: false, action_id: last.action_id } : null,
    thread: thread(audit, contentOf, ref),
    timeline: view.events.filter(e => refKey(e.object_ref) === refKey(ref)).sort(byTime)
  };
}

module.exports = { communications, openObject };
