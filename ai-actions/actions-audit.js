'use strict';
/* Append-only audit log for actions: one JSON line per event, each line carrying the hash of the one before it.
 * verify() re-reads the file from disk and replays every action through the state machine. */
const fs = require('fs');
const path = require('path');
const { canonical, sha256, isPlain, isId, parseTime } = require('./util');

/* proposed -> dry_run -> armed (named ruling) -> executed | failed */
const TRANSITIONS = Object.freeze({ proposed: ['dry_run'], dry_run: ['armed'], armed: ['executed', 'failed'], executed: [], failed: [] });
/* How far THIS line may go. The rest of the machine is defined so later records have one meaning, not so it can run. */
const REACHABLE = Object.freeze(['proposed', 'dry_run']);
const EVENTS = Object.freeze(['proposed', 'transition', 'refused', 'revoked', 'invalidated']);
const FIELDS = ['seq', 'at', 'event', 'action_id', 'kind', 'initiator', 'target', 'content_hash', 'from', 'to', 'sent', 'ruling', 'reason', 'prev_hash', 'hash'];
const GENESIS = 'sha256:' + '0'.repeat(64);

/* A ruling names who decided, and is bound to one action and one content. */
function rulingProblem(ruling, action) {
  if (!isPlain(ruling) || !isId(ruling.ruling_id) || !isId(ruling.ruled_by) || parseTime(ruling.ruled_at) === null) return 'arming needs a named ruling';
  if (ruling.action_id !== action.action_id || ruling.content_hash !== action.content_hash) return 'the ruling is for another action or other content';
  return null;
}

/* Applies one record to the state of its action. Returns the new state, or throws with the reason it is illegal. */
function applyRecord(cur, r) {
  const fail = m => { throw new Error(m); };
  if (!EVENTS.includes(r.event)) fail('unknown event');
  if (r.sent !== null && !(r.sent === 'simulated' && r.event === 'transition' && r.to === 'dry_run')) fail('sent is allowed only as "simulated", on the step into dry_run');
  if (r.event === 'proposed') {
    if (cur) fail('action proposed twice');
    if (r.from !== null || r.to !== 'proposed') fail('an action starts as proposed');
    return { action_id: r.action_id, kind: r.kind, initiator: r.initiator, target: r.target, content_hash: r.content_hash, state: 'proposed', closed: null, sent: null };
  }
  if (!cur) fail('event for an action that was never proposed');
  if (r.kind !== cur.kind || r.content_hash !== cur.content_hash || canonical(r.target) !== canonical(cur.target)) fail('kind, target or content_hash changed after the proposal');
  if (r.from !== cur.state) fail('from does not match the current state');
  if (r.event === 'transition') {
    if (cur.closed) fail('the action is closed (' + cur.closed + ')');
    if (!(TRANSITIONS[r.from] || []).includes(r.to)) fail('transition ' + r.from + ' -> ' + r.to + ' is not allowed');
    if (r.to === 'dry_run' && r.sent !== 'simulated') fail('a dry run must be marked simulated');
    if (r.to === 'armed') { const p = rulingProblem(r.ruling, cur); if (p) fail(p); }
    return { ...cur, state: r.to, sent: r.sent || cur.sent };
  }
  if (r.to !== r.from) fail(r.event + ' must not change the state');
  if (r.event === 'refused') return cur;
  if (cur.closed) fail('the action is already closed');
  return { ...cur, closed: r.event };
}

/* Integrity of the text of a log. Cutting lines off the end leaves a valid chain, so a caller that kept the last
 * head passes it as expectedHead. */
function verifyText(text, expectedHead) {
  const actions = new Map(), problems = [], records = [];
  let prev = GENESIS;
  const lines = text.split('\n');
  if (lines.pop() !== '') problems.push('the last line is incomplete');
  lines.forEach((line, i) => {
    const at = m => problems.push('line ' + (i + 1) + ': ' + m);
    let r; try { r = JSON.parse(line); } catch { return at('not JSON'); }
    if (!isPlain(r) || Object.keys(r).length !== FIELDS.length || !FIELDS.every(f => f in r)) return at('wrong fields');
    const { hash, ...body } = r;
    if (r.seq !== i + 1) at('seq is not continuous');
    if (r.prev_hash !== prev) at('chain broken');
    if (sha256(canonical(body)) !== hash) at('content does not match its hash');
    prev = hash;
    try { actions.set(r.action_id, applyRecord(actions.get(r.action_id), r)); } catch (e) { at(e.message); }
    if (r.event === 'transition' && !REACHABLE.includes(r.to)) at('state ' + r.to + ' is beyond what this line may reach');
    records.push(r);
  });
  if (expectedHead && expectedHead !== prev) problems.push('head differs from the expected one');
  return { ok: problems.length === 0, records: lines.length, head: prev, problems, actions, entries: records };
}

function openAudit(file, { now = () => Date.now() } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const read = () => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const verify = expectedHead => verifyText(read(), expectedHead);
  const first = verify();
  if (!first.ok) throw new Error('audit log does not verify, refusing to append: ' + first.problems.join('; '));
  const actions = first.actions;
  let seq = first.records, head = first.head, size = Buffer.byteLength(read());
  function append(rec) {
    /* One writer per file. A size that moved means someone else wrote: stop instead of forking the chain. */
    const onDisk = fs.existsSync(file) ? fs.statSync(file).size : 0;
    if (onDisk !== size) throw new Error('audit log changed on disk since the last write');
    const body = { seq: seq + 1, at: new Date(now()).toISOString(), from: null, to: null, sent: null, ruling: null, reason: null, ...rec, prev_hash: head };
    const next = applyRecord(actions.get(body.action_id), body);
    if (body.event === 'transition' && !REACHABLE.includes(body.to)) throw new Error('state ' + body.to + ' is beyond what this line may reach');
    const line = JSON.stringify({ ...body, hash: sha256(canonical(body)) }) + '\n';
    const fd = fs.openSync(file, 'a');
    try { fs.writeSync(fd, line); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    seq++; head = sha256(canonical(body)); size += Buffer.byteLength(line);
    actions.set(body.action_id, next);
    return next;
  }
  return { append, verify, get: id => actions.get(id) || null, head: () => head };
}

module.exports = { TRANSITIONS, REACHABLE, applyRecord, verifyText, openAudit };
