'use strict';
/* Action queue and dry-run executor. Mechanism: docs/actions-writeback-mechanism.md.
 *
 * There is no real executor in this module, no option that selects one, and no function that arms an action:
 * arm() records the refusal and throws. Real sending is connected elsewhere, under a named ruling. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { HelmError, canonical, sha256, isId, isPlain, onlyKeys } = require('./util');
const { getAction, CATALOG_VERSION } = require('./actions-catalog');
const { openAudit } = require('./actions-audit');

/* Executor interface: execute(content) -> { simulated, would_deliver }. This is its only implementation. */
const dryRunExecutor = Object.freeze({
  execute: content => ({ simulated: true, delivered: false, would_deliver: { to: content.target_face, text: content.rendered } })
});

function openActions({ dir, now }) {
  const audit = openAudit(path.join(dir, 'actions-audit.jsonl'), { now });
  const contentDir = path.join(dir, 'content');
  fs.mkdirSync(contentDir, { recursive: true });
  const file = id => path.join(contentDir, id + '.json');

  function lookup(id) {
    const a = typeof id === 'string' ? audit.get(id) : null;
    if (!a) throw new HelmError(404, 'NO_ACTION', 'no such action');
    return a;
  }
  const record = (a, rec) => audit.append({ action_id: a.action_id, kind: a.kind, target: a.target, content_hash: a.content_hash, from: a.state, to: a.state, ...rec });
  function refuse(a, by, status, code, reason) {
    record(a, { event: 'refused', initiator: by, reason: code });
    throw new HelmError(status, code, reason);
  }
  const view = a => ({ action_id: a.action_id, kind: a.kind, state: a.state, closed: a.closed, sent: a.sent, target: a.target, content_hash: a.content_hash, initiator: a.initiator });

  return {
    audit,
    /* initiator = { principal, face }, set by the server from the caller's identity, never from the request body. */
    propose(input, initiator, gw) {
      onlyKeys(input, ['kind', 'target', 'payload'], 'body');
      const def = getAction(input.kind);
      onlyKeys(input.target, ['type', 'id'], 'target');
      const obj = isId(input.target.type) && isId(input.target.id) ? gw.get(input.target) : null;
      if (!obj) throw new HelmError(404, 'NO_TARGET', 'target object not found');
      if (gw.isCase(input.target)) throw new HelmError(403, 'CASE_TARGET', 'case-line objects are not an action target');
      if (!def.target_types.includes(input.target.type)) throw new HelmError(400, 'BAD_TARGET', input.kind + ' does not apply to ' + input.target.type);
      def.validate(input.payload);
      const target = { type: obj.object_ref.type, id: obj.object_ref.id };
      const rendered = def.render({ name: (obj.title || target.id) + '（' + target.type + ':' + target.id + '）' }, input.payload) + '\n发起面：' + initiator.face + ' / ' + initiator.principal;
      const content = { catalog_version: CATALOG_VERSION, kind: input.kind, target, target_face: def.target_face, payload: structuredClone(input.payload), rendered };
      const action_id = 'act-' + crypto.randomUUID(), content_hash = sha256(canonical(content));
      fs.writeFileSync(file(action_id), JSON.stringify(content, null, 2), { flag: 'wx' });
      const a = audit.append({ event: 'proposed', action_id, kind: input.kind, initiator, target, content_hash, to: 'proposed' });
      return { ...view(a), content, effect: def.effect, revoke: def.revoke };
    },
    /* The caller names the hash of what was shown to them; the stored content must still produce it. */
    dryRun(id, input, by) {
      onlyKeys(input, ['content_hash'], 'body');
      const a = lookup(id);
      if (a.closed) refuse(a, by, 409, 'CLOSED', 'the action is closed: ' + a.closed);
      if (a.state !== 'proposed') refuse(a, by, 409, 'BAD_STATE', 'a dry run starts from proposed, this is ' + a.state);
      if (input.content_hash !== a.content_hash) refuse(a, by, 409, 'CONTENT_MISMATCH', 'content_hash is not the one that was shown');
      let content = null;
      try { content = JSON.parse(fs.readFileSync(file(id), 'utf8')); } catch { /* unreadable counts as changed */ }
      if (!isPlain(content) || sha256(canonical(content)) !== a.content_hash) {
        record(a, { event: 'invalidated', initiator: by, reason: 'CONTENT_CHANGED' });
        throw new HelmError(409, 'CONTENT_CHANGED', 'the stored content changed after the proposal; propose again');
      }
      const simulation = dryRunExecutor.execute(content);
      return { ...view(record(a, { event: 'transition', initiator: by, to: 'dry_run', sent: 'simulated' })), simulation };
    },
    revoke(id, by) {
      const a = lookup(id);
      if (a.closed) refuse(a, by, 409, 'CLOSED', 'the action is closed: ' + a.closed);
      return view(record(a, { event: 'revoked', initiator: by, reason: 'REVOKED' }));
    },
    arm(id, by) { refuse(lookup(id), by, 403, 'ARM_NOT_AVAILABLE', 'arming needs a named ruling and is not available in this module'); }
  };
}

module.exports = { openActions, dryRunExecutor };
