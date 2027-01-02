'use strict';
// Run: node --test ai-actions/test/ai-actions.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const P = require('../policy');
const demo = require('../demo-adapter');
const { refKey, canonical, sha256 } = require('../util');
const { can, requireFaces, assertCaseSafe } = require('../acl');
const { openGateway } = require('../gateway');
const { verifyCitations } = require('../citations');
const { runQuery } = require('../query');
const { runBriefing } = require('../briefing');
const { runCompare, METRICS } = require('../compare');
const { evaluateRule, validateRule } = require('../alerts');
const { CATALOG, assertNoPayment } = require('../actions-catalog');
const { TRANSITIONS, applyRecord, verifyText } = require('../actions-audit');
const { openActions } = require('../actions');
const { createHandler, tokenPrincipal } = require('../server');

const NOW = demo.now();
const H = P.HOUR;
const iso = ms => new Date(ms).toISOString();
const code = c => e => e.code === c;
const tmp = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'helm-ai-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const withData = edit => { const s = demo.load(); edit(s); return openGateway({ name: 'edited', load: () => s }); };
const walk = (n, f) => { if (n && typeof n === 'object') { f(n); Object.values(n).forEach(v => walk(v, f)); } };
const ALL = Object.fromEntries(P.FACES.map(f => [f, true]));

test('citations: every claim of an answer cites an object_ref and the exact time in the source', async () => {
  const gw = await openGateway(demo), r = runQuery({ question: '玻璃供应商认证进展如何？' }, gw, NOW);
  assert.equal(r.grounded, true);
  assert.match(r.claims[0].text, /玻璃供应商/);
  for (const c of r.citations) { assert.ok(c.object_ref.type && c.object_ref.id && c.as_of); }
  verifyCitations(r, gw);
  assert.ok(r.citations.some(c => c.kind === 'event' && c.event_id === 'demo-ev-1' && c.as_of === '2027-01-02T04:30:00Z'));
});
test('citations: no evidence gives an explicit 无据 and no claim', async () => {
  const gw = await openGateway(demo);
  for (const question of ['火星基地的年度预算', 'Atlantis submarine schedule', '怎么样？', '？？']) {
    const r = runQuery({ question }, gw, NOW);
    assert.deepEqual([r.answer, r.grounded, r.claims.length, r.citations.length], ['无据', false, 0, 0], question);
  }
});
test('citations: one shared word in a question about something else is not evidence', async () => {
  const gw = await openGateway(demo);
  assert.equal(runQuery({ question: '火星冷链物流仓储合同玻璃' }, gw, NOW).answer, '无据');
});
test('citations: the verifier refuses missing, unknown, wrong-time and invented sources', async () => {
  const gw = await openGateway(demo), fresh = () => structuredClone(runQuery({ question: '玻璃供应商' }, gw, NOW));
  const edits = [r => { r.claims[0].cites = []; }, r => { delete r.claims[0].cites; r.claims[0].value = 3; }, r => { r.claims[0].cites = ['c99']; }, r => { r.citations[0].as_of = '2020-01-01T00:00:00Z'; }, r => { r.citations[0].object_ref.id = 'invented'; }];
  for (const edit of edits) { const r = fresh(); edit(r); assert.throws(() => verifyCitations(r, gw), code('CITATION_INTEGRITY')); }
});
test('an object without a usable time point is not evidence', async () => {
  const gw = await withData(s => { s.objects.find(o => o.object_ref.id === 'demo-task-photos').as_of = '2027-01-01'; });
  assert.equal(runQuery({ question: '产品目录重拍' }, gw, NOW).answer, '无据');
  assert.equal(gw.source.dropped.objects, 1);
});

test('briefing: four classes, fleet and domains; every number comes from a cited node', async () => {
  const gw = await openGateway(demo), r = verifyCitations(runBriefing({}, gw, NOW), gw);
  assert.deepEqual(r.anomalies.map(a => [a.class, a.numbers[0].value]), [['stalled_over_age', 1], ['cf_at_least', 1], ['pending_over_age', 1], ['fleet_unhealthy', 1]]);
  assert.equal(r.fleet.text, '舰队共 3 个：正常 2、降级 1、离线 0、未知 0');
  walk(r, n => { if (n.numbers) assert.deepEqual(n.text.match(/\d+(\.\d+)?/g) || [], n.numbers.map(x => String(x.value))); });
});
test('briefing: no fleet reading is 无据, not zero', async () => {
  const gw = await withData(s => { s.objects = s.objects.filter(o => o.object_ref.type !== 'fleet_unit'); });
  const r = runBriefing({}, gw, NOW);
  assert.equal(r.fleet.status, '无据');
  assert.equal(r.anomalies[3].status, '无据');
});

test('compare: one definition per row, missing cells are named and hold null', async () => {
  const gw = await openGateway(demo), r = verifyCitations(runCompare({ groups: ['studio', 'supply', 'care', 'ghost'] }, gw, NOW), gw);
  const row = m => r.rows.find(x => x.metric === m).cells;
  assert.deepEqual(row('closed_7d').map(c => [c.value, c.status, c.reason]), [[6, 'ok', undefined], [null, '缺失', 'different_basis'], [null, '缺失', 'not_reported'], [null, '缺失', 'not_reported']]);
  assert.deepEqual(row('cf_max').map(c => c.value), [1, 3, null, null]);
  assert.deepEqual(row('stalled_count').map(c => c.value), [1, 0, 0, null]);
  assert.equal(row('object_count')[0].value, 2, 'the case-line object is not counted into its hidden group');
  assert.equal(r.rows.length, Object.keys(METRICS).length);
});
test('compare: unknown metric, single group and unknown fields are refused', async () => {
  const gw = await openGateway(demo);
  assert.throws(() => runCompare({ groups: ['a', 'b'], metrics: ['toString'] }, gw, NOW), code('UNKNOWN_METRIC'));
  assert.throws(() => runCompare({ groups: ['a'] }, gw, NOW), code('BAD_INPUT'));
  assert.throws(() => runCompare({ groups: ['a', 'b'], fill: 0 }, gw, NOW), code('UNKNOWN_FIELD'));
});

const obj = (o = {}) => ({ object_ref: { type: 'task', id: 't' }, line: 'x', state: 'in_progress', as_of: iso(NOW), ...o });
const ev = (rule, objects, events) => evaluateRule({ rule_id: 'r', subscriber: 's', ...rule }, { objects, events }, NOW);
test('alerts: stalled is strictly over the age, on active objects only', () => {
  const at = h => obj({ last_activity_at: iso(NOW - h * H) }), rule = { criterion: 'stalled_over_age', threshold: 10 };
  assert.equal(ev(rule, [at(10)]).hits.length, 0);
  assert.equal(ev(rule, [at(10.1)]).hits.length, 1);
  assert.equal(ev(rule, [{ ...at(99), state: 'done' }]).hits.length, 0);
});
test('alerts: CF hits at 2, not at 1', () => {
  assert.deepEqual([1, 2, 3].map(cf => ev({ criterion: 'cf_at_least' }, [obj({ metrics: { cf } })]).hits.length), [0, 1, 1]);
});
test('alerts: pending over age counts from pending_since', () => {
  const p = h => obj({ state: 'pending', pending_since: iso(NOW - h * H) });
  assert.deepEqual([72, 73].map(h => ev({ criterion: 'pending_over_age' }, [p(h)]).hits.length), [0, 1]);
});
test('alerts: what cannot be judged is listed, not passed as fine', () => {
  assert.equal(ev({ criterion: 'stalled_over_age' }, [obj()]).not_evaluable[0].reason, 'no_time');
  assert.equal(ev({ criterion: 'stalled_over_age' }, [obj({ last_activity_at: iso(NOW + H) })]).not_evaluable[0].reason, 'future_time');
  assert.equal(ev({ criterion: 'cf_at_least' }, [obj({ metrics: { cf: '5' } })]).not_evaluable[0].reason, 'bad_cf');
});
test('alerts: object and event types narrow a rule; bad and disabled rules', () => {
  const o = obj({ metrics: { cf: 4 } }), e = { event_id: 'e', type: 'check_failed', object_ref: o.object_ref, at: iso(NOW - H) };
  assert.equal(ev({ criterion: 'cf_at_least', object_types: ['goal'] }, [o]).hits.length, 0);
  assert.equal(ev({ criterion: 'cf_at_least', event_types: ['check_failed'] }, [o], [e]).hits[0].event_id, 'e');
  assert.equal(ev({ criterion: 'cf_at_least', event_types: ['check_failed'] }, [o], [{ ...e, at: iso(NOW + H) }]).hits.length, 0);
  assert.equal(ev({ criterion: 'cf_at_least', enabled: false }, [o]).hits.length, 0);
  for (const bad of [{ criterion: 'constructor' }, { criterion: 'cf_at_least', threshold: 0 }, { criterion: 'cf_at_least', threshold: 1.5 }, { criterion: 'cf_at_least', event_types: [] }]) assert.throws(() => validateRule({ rule_id: 'r', subscriber: 's', ...bad }), code('BAD_RULE'));
});

test('acl: bits are independent and only a literal true grants', () => {
  for (const f of P.FACES) assert.deepEqual(P.FACES.filter(g => can({ id: 'u', faces: { [f]: true } }, g)), [f]);
  for (const v of [1, 'true', {}, null]) assert.equal(can({ id: 'u', faces: { ai: v } }, 'ai'), false);
  assert.equal(can({ id: 'u', faces: Object.create({ ai: true }) }, 'ai'), false);
  assert.throws(() => requireFaces({ id: 'u', faces: { ai: true } }, ['ai', 'object']), code('FACE_DENIED'));
  assert.throws(() => requireFaces(null, ['ai']), code('UNAUTHENTICATED'));
});
test('acl: case-line objects leave with exactly four fields, in every result', async () => {
  const gw = await openGateway(demo);
  const q = runQuery({ question: 'demo-case-1' }, gw, NOW);
  assert.deepEqual(q.objects.find(o => o.line === 'case'), { object_ref: { type: 'case', id: 'demo-case-1' }, line: 'case', state: 'pending', as_of: '2027-01-01T10:00:00Z' });
  for (const r of [q, runBriefing({}, gw, NOW), runCompare({ groups: ['studio', 'supply'] }, gw, NOW)]) {
    assert.ok(!JSON.stringify(r).includes('CANARY'));
    assert.equal(gw.source.dropped.events, 0, 'the number of hidden events is not shown either');
    assertCaseSafe(r, gw.caseKeys, refKey);
  }
});
test('acl: hidden case text cannot be found by asking for it', async () => {
  const gw = await openGateway(demo);
  for (const question of ['琥珀仓库', '灯罩纠纷', 'canary']) assert.equal(runQuery({ question }, gw, NOW).answer, '无据', question);
});
test('acl: an object with no line, or a differently written one, is case-line; a duplicate cannot lift it', async () => {
  for (const edit of [o => { delete o.line; }, o => { o.line = ' CASE '; }]) {
    const gw = await withData(s => edit(s.objects.find(o => o.object_ref.id === 'demo-task-photos')));
    assert.deepEqual(Object.keys(gw.get({ type: 'task', id: 'demo-task-photos' })), P.CASE_FIELDS);
  }
  const open = { object_ref: { type: 'task', id: 'dup' }, line: 'product', state: 'open', as_of: iso(NOW), title: 'LEAK' };
  for (const order of [[open, { ...open, line: 'case' }], [{ ...open, line: 'case' }, open]]) {
    const gw = await withData(s => s.objects.push(...order));
    assert.ok(!JSON.stringify(gw.objects).includes('LEAK'));
  }
});
test('acl: the exit check throws on an extra field, and the object layer validator can only remove', async () => {
  const gw = await openGateway(demo), c = { object_ref: { type: 'case', id: 'demo-case-1' } };
  for (const bad of [{ ...c, title: 'x' }, { line: 'case', group: 'g' }, { object_ref: { ...c.object_ref, label: 'x' } }]) assert.throws(() => assertCaseSafe({ items: [bad] }, gw.caseKeys, refKey), code('CASE_FILTER'));
  const seen = [], g2 = await openGateway(demo, { objectValidator: o => { seen.push(o); return o.line !== 'case'; } });
  assert.ok(!JSON.stringify(seen).includes('CANARY'));
  assert.equal(g2.get(c.object_ref), null);
});

const BY = { principal: 'tester', face: 'actions' };
const NUDGE = { kind: 'nudge', target: { type: 'goal', id: 'demo-goal-supplier' }, payload: { reason: 'cf_at_least', note: '请回复复测日期' } };
async function setup(t) { const dir = tmp(t), gw = await openGateway(demo); return { dir, gw, q: openActions({ dir }), log: path.join(dir, 'actions-audit.jsonl') }; }

test('actions: proposed -> dry_run, sent only as simulated, log verifies on read-back', async t => {
  const { gw, q, log } = await setup(t), a = q.propose(NUDGE, BY, gw);
  assert.deepEqual([a.state, a.sent], ['proposed', null]);
  const d = q.dryRun(a.action_id, { content_hash: a.content_hash }, BY);
  assert.deepEqual([d.state, d.sent, d.simulation.simulated, d.simulation.delivered], ['dry_run', 'simulated', true, false]);
  assert.equal(d.simulation.would_deliver.text, a.content.rendered, 'what runs is what was shown');
  const v = q.audit.verify(q.audit.head());
  assert.deepEqual([v.ok, v.records], [true, 2]);
  assert.deepEqual(v.entries[0].initiator, BY);
  assert.ok(!fs.readFileSync(log, 'utf8').includes('请回复复测日期'), 'the log keeps the hash, not the text');
});
test('actions: arming is refused and recorded; no option opens it', async t => {
  const { dir, gw, q } = await setup(t), a = q.propose(NUDGE, BY, gw);
  q.dryRun(a.action_id, { content_hash: a.content_hash }, BY);
  assert.throws(() => q.arm(a.action_id, BY), code('ARM_NOT_AVAILABLE'));
  const q2 = openActions({ dir, arm: true, live: true, executor: () => assert.fail('must not run') });
  assert.throws(() => q2.arm(a.action_id, BY), code('ARM_NOT_AVAILABLE'));
  const cur = q2.audit.get(a.action_id);
  const ruling = { ruling_id: 'R-1', ruled_by: 'someone', ruled_at: iso(NOW), action_id: a.action_id, content_hash: a.content_hash };
  assert.throws(() => q2.audit.append({ event: 'transition', action_id: a.action_id, kind: a.kind, initiator: BY, target: a.target, content_hash: a.content_hash, from: 'dry_run', to: 'armed', ruling }), /beyond what this line may reach/);
  assert.equal(cur.state, 'dry_run');
  assert.equal(q2.audit.verify().entries.filter(e => e.reason === 'ARM_NOT_AVAILABLE').length, 2);
});
test('actions: state machine - every pair outside the table fails; armed needs a ruling bound to this content', () => {
  const states = Object.keys(TRANSITIONS), base = { action_id: 'a', kind: 'nudge', target: { type: 'goal', id: 'g' }, content_hash: 'h', closed: null };
  const ruling = { ruling_id: 'R-1', ruled_by: 'someone', ruled_at: iso(NOW), action_id: 'a', content_hash: 'h' };
  const step = (from, to, over) => applyRecord({ ...base, state: from }, { ...base, event: 'transition', from, to, sent: to === 'dry_run' ? 'simulated' : null, ruling: to === 'armed' ? ruling : null, ...over });
  const legal = [];
  for (const f of states) for (const t of states) { try { step(f, t); legal.push(f + '>' + t); } catch { /* illegal */ } }
  assert.deepEqual(legal, ['proposed>dry_run', 'dry_run>armed', 'armed>executed', 'armed>failed']);
  for (const r of [null, {}, { ...ruling, ruled_by: '' }, { ...ruling, content_hash: 'other' }, { ...ruling, action_id: 'b' }]) assert.throws(() => step('dry_run', 'armed', { ruling: r }), /ruling/);
  assert.throws(() => step('proposed', 'dry_run', { sent: null }), /simulated/);
  assert.throws(() => step('proposed', 'dry_run', { sent: 'sent' }), /simulated/);
  assert.throws(() => step('armed', 'executed', { sent: 'simulated' }), /simulated/);
});
test('actions: changed content is void, a wrong hash is refused', async t => {
  const { dir, gw, q } = await setup(t), a = q.propose(NUDGE, BY, gw), f = path.join(dir, 'content', a.action_id + '.json');
  assert.throws(() => q.dryRun(a.action_id, { content_hash: 'sha256:other' }, BY), code('CONTENT_MISMATCH'));
  assert.throws(() => q.dryRun(a.action_id, {}, BY), code('CONTENT_MISMATCH'));
  const original = fs.readFileSync(f, 'utf8');
  fs.writeFileSync(f, original.replace('请回复复测日期', '请回复复测日程'));
  assert.throws(() => q.dryRun(a.action_id, { content_hash: a.content_hash }, BY), code('CONTENT_CHANGED'));
  fs.writeFileSync(f, original);
  assert.throws(() => q.dryRun(a.action_id, { content_hash: a.content_hash }, BY), code('CLOSED'), 'putting the text back does not revive it');
  assert.equal(q.audit.verify().ok, true);
});
test('actions: revoke closes; state survives a restart', async t => {
  const { dir, gw, q } = await setup(t), a = q.propose(NUDGE, BY, gw);
  q.revoke(a.action_id, BY);
  const q2 = openActions({ dir });
  assert.equal(q2.audit.get(a.action_id).closed, 'revoked');
  assert.throws(() => q2.dryRun(a.action_id, { content_hash: a.content_hash }, BY), code('CLOSED'));
  assert.throws(() => q.propose(NUDGE, BY, gw), /changed on disk/, 'a second writer is detected, the chain is not forked');
});
test('actions: closed catalogue, typed payload, no payment, no case-line target', async t => {
  const { gw, q } = await setup(t);
  assert.deepEqual(Object.keys(CATALOG), ['dispatch', 'nudge']);
  for (const d of Object.values(CATALOG)) assert.ok(d.target_face && d.effect && d.revoke);
  assert.throws(() => { CATALOG.pay = {}; }, TypeError);
  assert.throws(() => assertNoPayment({ pay: { label: 'x', effect: 'x', fields: [], target_types: [] } }), /payment/);
  assert.throws(() => assertNoPayment({ x: { label: 'x', effect: 'x', fields: ['amount'], target_types: [] } }), /payment/);
  const bad = [[{ kind: 'pay' }, 'NOT_IN_CATALOG'], [{ kind: 'constructor' }, 'NOT_IN_CATALOG'], [{ command: 'rm' }, 'UNKNOWN_FIELD'], [{ live: true }, 'UNKNOWN_FIELD'], [{ initiator: 'chairman' }, 'UNKNOWN_FIELD'], [{ payload: { reason: 'cf_at_least', amount: 5 } }, 'UNKNOWN_FIELD'], [{ payload: { reason: 'because' } }, 'BAD_PAYLOAD'], [{ target: { type: 'case', id: 'demo-case-1' } }, 'CASE_TARGET'], [{ target: { type: 'goal', id: 'none' } }, 'NO_TARGET'], [{ target: { type: 'fleet_unit', id: 'demo-seat-3' } }, 'BAD_TARGET']];
  for (const [over, c] of bad) assert.throws(() => q.propose({ ...NUDGE, ...over }, BY, gw), code(c), c);
  assert.equal(q.audit.verify().records, 0);
});
test('audit: edits, deletions, reordering, a cut tail and a forged armed record are all found', async t => {
  const { dir, gw, q, log } = await setup(t), a = q.propose(NUDGE, BY, gw);
  q.dryRun(a.action_id, { content_hash: a.content_hash }, BY); q.revoke(a.action_id, BY);
  const text = fs.readFileSync(log, 'utf8'), L = text.trim().split('\n'), head = q.audit.head(), join = x => x.join('\n') + '\n';
  assert.equal(verifyText(text, head).ok, true);
  for (const bad of [text.replace('tester', 'other'), join([L[0], L[2]]), join([L[1], L[0], L[2]]), text.slice(0, -1)]) assert.equal(verifyText(bad).ok, false);
  assert.equal(verifyText(join(L.slice(0, 2))).ok, true, 'a cut tail alone is a valid chain');
  assert.equal(verifyText(join(L.slice(0, 2)), head).ok, false, 'and is found against the kept head');
  const { hash: _h, ...one } = JSON.parse(L[0]), rewritten = { ...one, initiator: { principal: 'other', face: 'actions' } };
  assert.deepEqual(verifyText(join([JSON.stringify({ ...rewritten, hash: sha256(canonical(rewritten)) }), L[1], L[2]])).problems, ['line 2: chain broken'], 'a rehashed edit breaks the link to the next line');
  const { hash, ...r } = JSON.parse(L[1]);
  const forged = { ...r, seq: 3, from: 'dry_run', to: 'armed', sent: null, prev_hash: hash, ruling: { ruling_id: 'R', ruled_by: 'x', ruled_at: iso(NOW), action_id: a.action_id, content_hash: a.content_hash } };
  assert.match(verifyText(join([L[0], L[1], JSON.stringify({ ...forged, hash: sha256(canonical(forged)) })])).problems.join(), /beyond/);
  fs.writeFileSync(log, text.replace('tester', 'other'));
  assert.throws(() => openActions({ dir }), /does not verify/);
});
test('module has no outbound path: no client, socket or process API in any source file', () => {
  const dir = path.join(__dirname, '..');
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.doesNotMatch(src, /\bfetch\s*\(|https?\.(request|get)\b|require\('(node:)?(https|net|tls|dgram|http2|child_process|worker_threads)'\)|WebSocket/, f);
    if (f !== 'server.js') assert.doesNotMatch(src, /require\('(node:)?http'\)/, f);
  }
});

function call(port, method, url, { token = 'tok', body } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: url, headers: token ? { Authorization: 'Bearer ' + token } : {} }, res => { let b = ''; res.on('data', c => b += c); res.on('end', () => resolve({ status: res.statusCode, json: b ? JSON.parse(b) : null })); });
    r.on('error', reject); r.end(body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body));
  });
}
async function serve(t, faces) {
  const handle = createHandler({ adapter: demo, now: demo.now, actions: openActions({ dir: tmp(t) }), resolvePrincipal: faces && tokenPrincipal('tok', faces) });
  const s = http.createServer(async (q, r) => { if (!await handle(q, r)) { r.writeHead(404); r.end(); } });
  await new Promise(r => s.listen(0, '127.0.0.1', r)); t.after(() => s.close());
  return (...a) => call(s.address().port, ...a);
}
test('http: three endpoints answer; auth, method, body and path errors', async t => {
  const go = await serve(t, P.FACES);
  assert.equal((await go('POST', '/api/query', { body: { question: '玻璃供应商' } })).json.grounded, true);
  assert.equal((await go('POST', '/api/briefing')).json.source.fictional, true);
  assert.equal((await go('POST', '/api/compare', { body: { groups: ['studio', 'care'] } })).status, 200);
  assert.equal((await go('POST', '/api/query', { token: null, body: {} })).status, 401);
  assert.equal((await go('POST', '/api/query', { token: 'bad', body: {} })).status, 401);
  assert.equal((await go('GET', '/api/query')).status, 405);
  assert.equal((await go('POST', '/api/query', { body: '{' })).status, 400);
  assert.equal((await go('POST', '/api/query', { body: 'null' })).status, 400);
  assert.equal((await go('POST', '/api/query', { body: 'x'.repeat(70000) })).status, 413);
  assert.equal((await go('GET', '//')).status, 404);
});
test('http: each endpoint needs the AI bit and the bit of the face it reads', async t => {
  const body = { '/api/query': { question: '玻璃' }, '/api/briefing': {}, '/api/compare': { groups: ['studio', 'care'] }, '/api/actions/propose': NUDGE };
  const needs = { '/api/query': ['ai', 'object'], '/api/briefing': ['ai', 'overview'], '/api/compare': ['ai', 'group'], '/api/actions/propose': ['actions', 'object'] };
  for (const [url, faces] of Object.entries(needs)) {
    assert.equal((await (await serve(t, faces))('POST', url, { body: body[url] })).status, 200, url);
    for (const f of faces) assert.equal((await (await serve(t, P.FACES.filter(x => x !== f)))('POST', url, { body: body[url] })).status, 403, url + ' without ' + f);
  }
  assert.equal((await (await serve(t, null))('POST', '/api/briefing')).status, 401, 'no resolver means no access');
});
test('http: action flow end to end; arm is 403', async t => {
  const go = await serve(t, P.FACES), a = (await go('POST', '/api/actions/propose', { body: NUDGE })).json, at = '/api/actions/' + a.action_id;
  assert.equal(a.initiator.principal, 'demo-user');
  assert.equal((await go('POST', at + '/dry-run', { body: { content_hash: a.content_hash } })).json.sent, 'simulated');
  assert.equal((await go('POST', at + '/arm')).status, 403);
  const log = (await go('GET', '/api/actions/audit')).json;
  assert.deepEqual([log.ok, log.records], [true, 3]);
});
