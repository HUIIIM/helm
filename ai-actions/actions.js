'use strict';
/* Action queue and dry-run executor. Mechanism: docs/actions-writeback-mechanism.md.
 *
 * There is no real executor in this module, no option that selects one, and no function that arms an action:
 * arm() records the refusal and throws. Real sending is connected elsewhere, under a named ruling. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { HelmError, canonical, sha256, isId, isPlain, onlyKeys, parseTime } = require('./util');
const { getAction, checkPayload, conditions, actionsFor, expectedState, render, CATALOG_VERSION } = require('./actions-catalog');
const M = require('./object-model');
const { openAudit, SERVER } = require('./actions-audit');
const { communications, openObject } = require('./threads');

/* Executor interface: execute(content) -> { simulated, delivered, would_deliver }. Its only implementation. */
const dryRunExecutor = Object.freeze({
  execute: content => ({ simulated: true, delivered: false, would_deliver: { channel: content.route.channel, to: content.route.to, text: content.rendered } })
});
/* Has the source shown the change this action stands for? For the later step executed -> verified. An action without
 * a state change can never be observed; it needs a named person. */
function observeEffect(result, obj, executedAt) {
  if (result.state_from === result.state_to) return { observable: false, observed: false };
  return { observable: true, observed: !!obj && obj.state === result.state_to && parseTime(obj.as_of) > executedAt };
}

function openActions({ dir, now = () => Date.now() }) {
  const audit = openAudit(path.join(dir, 'actions-audit.jsonl'), { now });
  const contentDir = path.join(dir, 'content');
  fs.mkdirSync(contentDir, { recursive: true });
  const file = id => path.join(contentDir, id + '.json');

  /* The stored content, if it still produces the hash in the log; otherwise null. */
  function contentOf(a) {
    try { const c = JSON.parse(fs.readFileSync(file(a.action_id), 'utf8')); return isPlain(c) && sha256(canonical(c)) === a.content_hash ? c : null; } catch { return null; }
  }
  const record = (a, rec) => audit.append({ action_id: a.action_id, kind: a.kind, target: a.target, content_hash: a.content_hash, idempotency_key: a.idempotency_key, expires_at: a.expires_at, from: a.state, to: a.state, ...rec });
  /* Expired actions are closed on the next call of any kind, by the server, with a record on the object's timeline. */
  function sweep() {
    for (const a of audit.all()) if (!a.closed && ['proposed', 'dry_run'].includes(a.state) && now() >= parseTime(a.expires_at)) record(a, { event: 'expired', initiator: SERVER, reason: 'EXPIRED' });
  }
  /* An action on an object the caller cannot see does not exist for that caller. A case is never
   * the target of one. */
  function lookup(id, view) {
    sweep();
    const a = typeof id === 'string' ? audit.get(id) : null;
    if (!a || !view.get(a.target)) throw new HelmError(404, 'NO_ACTION', 'no such action');
    return a;
  }
  function refuse(a, by, status, code, reason) {
    record(a, { event: 'refused', initiator: by, reason: code });
    throw new HelmError(status, code, reason);
  }
  function invalidate(a, by, code, reason) {
    record(a, { event: 'invalidated', initiator: by, reason: code });
    throw new HelmError(409, code, reason);
  }
  const view_ = a => ({ action_id: a.action_id, kind: a.kind, state: a.state, closed: a.closed, sent: a.sent, target: a.target, content_hash: a.content_hash, idempotency_key: a.idempotency_key, expires_at: a.expires_at, initiator: a.initiator });

  return {
    audit, sweep,
    communications: () => communications(audit),
    openObject: (view, ref, withActions) => openObject(view, ref, { audit, contentOf, actionsFor: withActions ? actionsFor : null }),

    /* initiator = { principal, face }, set by the server from the caller's identity, never from the request body. */
    propose(input, initiator, view) {
      sweep();
      onlyKeys(input, ['kind', 'target', 'payload', 'idempotency_key', 'expires_at'], 'body');
      const def = getAction(input.kind);
      const target = input.target;
      if (typeof target === 'string' && M.mentionsCase(target)) throw new HelmError(403, 'CASE_TARGET', 'a case carries no actions');
      if (!M.isObjectId(target)) throw new HelmError(400, 'BAD_INPUT', 'target must be an object id, like task:demo-1');
      const obj = view.get(target);
      if (!obj) throw new HelmError(404, 'NO_TARGET', 'target object not found');
      if (!isId(input.idempotency_key) || view.namesCase(input.idempotency_key)) throw new HelmError(400, 'BAD_INPUT', 'idempotency_key is required');
      if (parseTime(input.expires_at) === null) throw new HelmError(400, 'BAD_INPUT', 'expires_at is required, an ISO time with a zone');
      checkPayload(def, input.payload, view);

      /* Same key: the first action is the answer, whatever became of it. Same key for something else is an error. */
      const request = { kind: input.kind, target, payload: input.payload, idempotency_key: input.idempotency_key, expires_at: input.expires_at, initiator };
      const before = audit.all().find(a => a.idempotency_key === input.idempotency_key);
      if (before) {
        const c = contentOf(before);
        if (!c || canonical(c.request) !== canonical(request)) throw new HelmError(409, 'KEY_REUSED', 'idempotency_key was already used for a different request');
        return { ...view_(before), duplicate: true, content: c };
      }
      if (parseTime(input.expires_at) <= now()) throw new HelmError(400, 'BAD_INPUT', 'expires_at is already past');
      const off = conditions(input.kind, obj).filter(c => !c.ok).map(c => c.condition);
      if (off.length) throw new HelmError(409, 'CONDITION', 'not available on this object: ' + off.join(', '));

      /* Only edges say which group an object belongs to. Without one there is no recipient yet, and the text says so. */
      const route = { channel: 'fleet', to: input.payload.assignee_group ? [input.payload.assignee_group] : obj.type === 'group' ? [obj.id] : M.groupsOf(obj) };
      const content = {
        catalog_version: CATALOG_VERSION, request, payload: request.payload, route,
        baseline: { state: obj.state, as_of: obj.as_of }, state_change: { from: obj.state, to: expectedState(input.kind, obj) },
        rendered: render(input.kind, (obj.display_name ? obj.display_name + '（' + target + '）' : target), input.payload, ['送达：' + (route.to.join('、') || '未定（对象未归组）'), '有效期至：' + input.expires_at, '发起：' + initiator.principal + ' / ' + initiator.face])
      };
      const action_id = 'act-' + crypto.randomUUID(), content_hash = sha256(canonical(content));
      fs.writeFileSync(file(action_id), JSON.stringify(content, null, 2), { flag: 'wx' });
      const a = audit.append({ event: 'proposed', action_id, kind: input.kind, initiator, target, content_hash, idempotency_key: input.idempotency_key, expires_at: input.expires_at, to: 'proposed' });
      return { ...view_(a), duplicate: false, content, effect: def.effect, revoke: def.revoke };
    },
    /* The caller names the hash of what was shown to them; the stored content must still produce it, and the object
     * must still be in the state it was shown in. */
    dryRun(id, input, by, view) {
      onlyKeys(input, ['content_hash'], 'body');
      const a = lookup(id, view);
      if (a.closed) refuse(a, by, 409, 'CLOSED', 'the action is closed: ' + a.closed);
      if (a.state !== 'proposed') refuse(a, by, 409, 'BAD_STATE', 'a dry run starts from proposed, this is ' + a.state);
      if (input.content_hash !== a.content_hash) refuse(a, by, 409, 'CONTENT_MISMATCH', 'content_hash is not the one that was shown');
      const content = contentOf(a);
      if (!content) invalidate(a, by, 'CONTENT_CHANGED', 'the stored content changed after the proposal; propose again');
      const obj = view.get(a.target);
      if (obj.state !== content.baseline.state || !conditions(a.kind, obj).every(c => c.ok)) invalidate(a, by, 'OBJECT_CHANGED', 'the object is no longer as it was shown; propose again');
      const simulation = dryRunExecutor.execute(content);
      const next = record(a, { event: 'transition', initiator: by, to: 'dry_run', sent: 'simulated', result: { state_from: content.state_change.from, state_to: content.state_change.to, applied: false } });
      return { ...view_(next), simulation, receipt_url: '/api/actions/' + id + '/receipt' };
    },
    revoke(id, by, view) {
      const a = lookup(id, view);
      if (a.closed) refuse(a, by, 409, 'CLOSED', 'the action is closed: ' + a.closed);
      return view_(record(a, { event: 'revoked', initiator: by, reason: 'REVOKED' }));
    },
    arm(id, by, view) { refuse(lookup(id, view), by, 403, 'ARM_NOT_AVAILABLE', 'arming needs a named ruling and is not available in this module'); },
    /* Read from the log record of the run itself. */
    receipt(id, view) {
      const a = lookup(id, view), r = audit.entries().find(e => e.action_id === id && e.event === 'transition' && e.to === 'dry_run');
      if (!r) throw new HelmError(404, 'NO_RECEIPT', 'the action has not been run');
      return { receipt_id: 'rcpt-' + r.seq, action_id: id, kind: r.kind, object_ref: r.target, at: r.at, by: r.initiator.principal, sent: r.sent, delivered: false, state_change: r.result, content_hash: r.content_hash, closed: a.closed, audit: { seq: r.seq, hash: r.hash } };
    }
  };
}

module.exports = { openActions, dryRunExecutor, observeEffect };
