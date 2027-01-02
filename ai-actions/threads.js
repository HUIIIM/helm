'use strict';
/* Threads and timelines are READ OUT of the action log; nothing is stored a second time. Every sentence on an
 * object, every run and every receipt therefore has one trace, the same one the audit face shows. */
const { contractObject, eventOfThread } = require('./gateway');
const { isCaseId } = require('./object-model');
const { CATALOG } = require('./actions-catalog');

const CLOSED = { revoked: '已撤销', invalidated: '已作废', expired: '已过期作废' };
const STATE = { proposed: '已提出，未执行', dry_run: '仅模拟，未送达', armed: '待执行', executed: '通道已回执，未核实', verified: '已核实', failed: '失败', timeout: '超时' };
const status = a => a.closed || (a.state === 'dry_run' ? 'simulated' : a.state);
const label = a => a.closed ? CLOSED[a.closed] : STATE[a.state];
const receiptUrl = a => a.result ? '/api/actions/' + a.action_id + '/receipt' : null;
const threadId = a => 'thread:' + a.action_id;

/* One event per log record, in the object layer's form: kind "communication", the object, the time, and no words.
 * `trace` leads from the event to its log record; it goes to the object face only. */
function communications(audit) {
  const events = [], trace = new Map();
  for (const r of audit.entries()) {
    const a = audit.get(r.action_id), opening = r.event === 'proposed' && CATALOG[r.kind].communication;
    const e = opening ? eventOfThread({ thread_id: threadId(a), object_ref: r.target, created_at: r.at }) : { event_id: 'event:audit-' + r.seq, at: r.at, kind: 'communication', object_refs: [r.target] };
    const outcome = r.event === 'proposed' ? '已提出' : r.event === 'transition' ? STATE[r.to] : r.event === 'refused' ? '系统拒绝推进' : CLOSED[r.event];
    events.push(e);
    trace.set(e.event_id, {
      seq: r.seq, action_id: r.action_id, action: r.kind + '.' + (r.event === 'transition' ? r.to : r.event), label: CATALOG[r.kind].label + '：' + outcome, reason: r.reason, actor: r.initiator.principal,
      state_change: r.result, content_hash: r.content_hash, receipt_url: r.event === 'transition' ? receiptUrl(a) : null
    });
  }
  return { events, trace };
}
/* Thread entries of the log, in the object layer's thread form without the body. Its statuses start at "sent", and
 * nothing here was sent, so `status` is unknown there and `action_status` says what did happen. */
function thread(audit, contentOf, ref) {
  return audit.all().filter(a => CATALOG[a.kind].communication && a.target === ref).map(a => ({
    thread_id: threadId(a), object_ref: a.target, author: a.initiator.principal, kind: a.kind, created_at: a.created_at, status: 'unknown', receipt_ref: null,
    action_status: contentOf(a) ? status(a) : 'content_changed', receipt_url: receiptUrl(a), content_hash: a.content_hash
  }));
}

/* What a caller sees on opening an object. */
function openObject(view, ref, { audit, contentOf, actionsFor }) {
  const seq = e => (view.traceOf(e.event_id) || { seq: 0 }).seq, byTime = (a, b) => Date.parse(a.at) - Date.parse(b.at) || seq(a) - seq(b);
  const kase = isCaseId(ref) ? view.getCase(ref) : null;
  if (kase) return { object: kase, actions_status: 'case_line_excluded', actions: [], simulated_state: null, thread: [], timeline: view.caseEvents.filter(e => e.object_refs.includes(ref)).sort(byTime) };
  const obj = view.get(ref);
  if (!obj) return null;
  const found = actionsFor ? actionsFor(view, ref) : { status: 'no_actions_face', actions: [] };
  /* The real state is never touched by a dry run; what it would become is shown beside it. */
  const last = audit.all().filter(a => a.target === ref && a.state === 'dry_run' && !a.closed && a.result.state_from === obj.state && a.result.state_to !== obj.state).pop();
  return {
    object: contractObject(obj), as_of: obj.as_of, signals: view.signalsOf(ref), actions_status: found.status, actions: found.actions,
    simulated_state: last ? { state: last.result.state_to, applied: false, action_id: last.action_id } : null,
    thread: [...view.threads.filter(t => t.object_ref === ref), ...thread(audit, contentOf, ref)].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)),
    timeline: view.events.filter(e => e.object_refs.includes(ref)).sort(byTime).map(e => { const audit = view.traceOf(e.event_id); return audit ? { ...e, audit } : e; })
  };
}

module.exports = { communications, openObject };
