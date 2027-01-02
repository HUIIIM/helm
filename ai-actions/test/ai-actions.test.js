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
const { can, canView, requireFaces, isCaseLine, assertCaseSafe, assertNoCase } = require('../acl');
const { openGateway, freshness } = require('../gateway');
const { verifyCitations } = require('../citations');
const { runQuery } = require('../query');
const { runBriefing } = require('../briefing');
const { runCompare, METRICS } = require('../compare');
const { evaluateRule, validateRule, anomalyIndex } = require('../alerts');
const { CATALOG, assertNoPayment, actionsFor } = require('../actions-catalog');
const { TRANSITIONS, SERVER, applyRecord, verifyText } = require('../actions-audit');
const { openActions, observeEffect } = require('../actions');
const { evaluateSubscription, openInbox } = require('../inbox');
const { createHandler, tokenPrincipal } = require('../server');

const NOW = demo.now();
const H = P.HOUR;
const iso = ms => new Date(ms).toISOString();
const code = c => e => e.code === c;
const tmp = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'helm-ai-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const edited = edit => { const s = demo.load(); edit(s); return { name: 'edited', load: () => s }; };
const ME = { id: 'demo-user', faces: Object.fromEntries(P.FACES.map(f => [f, true])) };
const FIN = { ...ME, id: 'finance-user', markings: ['demo-finance'] };
const CASE = { type: 'case', id: 'demo-case-1' };
const ai = async (who = ME, a = demo) => (await openGateway(a)).aiView(who);
const face = async (who = ME, a = demo) => (await openGateway(a)).view(who);
const walk = (n, f) => { if (n && typeof n === 'object') { f(n); Object.values(n).forEach(v => walk(v, f)); } };

// ---- citations and answers
test('citations: every claim of an answer cites an object_ref and the exact time in the source', async () => {
  const gw = await ai(), r = runQuery({ question: '玻璃供应商认证进展如何？' }, gw, NOW);
  assert.equal(r.grounded, true);
  assert.match(r.claims[0].text, /玻璃供应商/);
  for (const c of r.citations) assert.ok(c.object_ref.type && c.object_ref.id && c.as_of);
  verifyCitations(r, gw);
  assert.ok(r.citations.some(c => c.kind === 'event' && c.event_id === 'demo-ev-1' && c.as_of === '2027-01-02T04:30:00Z'));
});
test('citations: no evidence gives an explicit 无据 and no claim', async () => {
  const gw = await ai();
  for (const question of ['火星基地的年度计划', 'Atlantis submarine schedule', '怎么样？', '？？', '火星冷链物流仓储合同玻璃']) {
    const r = runQuery({ question }, gw, NOW);
    assert.deepEqual([r.answer, r.grounded, r.claims.length, r.citations.length], ['无据', false, 0, 0], question);
  }
});
test('citations: the verifier refuses missing, unknown, wrong-time, invented and under-marked sources', async () => {
  const gw = await ai(FIN), fresh = () => structuredClone(runQuery({ question: '六个月运营现金' }, gw, NOW));
  verifyCitations(fresh(), gw);
  const edits = [r => { r.claims[0].cites = []; }, r => { delete r.claims[0].cites; r.claims[0].value = 3; }, r => { r.claims[0].cites = ['c99']; }, r => { r.citations[0].as_of = '2020-01-01T00:00:00Z'; }, r => { r.citations[0].object_ref.id = 'invented'; }, r => { r.citations[0].requires = []; }, r => { r.visibility.markings = []; }, r => { delete r.visibility; }];
  for (const edit of edits) { const r = fresh(); edit(r); assert.throws(() => verifyCitations(r, gw), code('CITATION_INTEGRITY'), String(edit)); }
});
test('an object without a usable time point is not evidence', async () => {
  const gw = await ai(ME, edited(s => { s.objects.find(o => o.object_ref.id === 'demo-task-photos').as_of = '2027-01-01'; }));
  assert.equal(runQuery({ question: '产品目录重拍' }, gw, NOW).answer, '无据');
  assert.equal(gw.source.dropped.objects, 1);
});

// ---- permission propagation
test('visibility: an unmarked caller does not get, find or count a marked source', async () => {
  const mine = await ai(), fin = await ai(FIN), q = { question: '六个月运营现金' };
  assert.equal(runQuery(q, mine, NOW).answer, '无据');
  assert.equal(runQuery(q, fin, NOW).grounded, true);
  const domains = v => runBriefing({}, v, NOW).domains.map(d => d.domain);
  assert.deepEqual([domains(mine).includes('finance'), domains(fin).includes('finance')], [false, true]);
});
test('visibility: an answer carries the sum of what its sources need, also when it only counts or finds nothing', async () => {
  const fin = await ai(FIN);
  assert.deepEqual(runQuery({ question: '六个月运营现金' }, fin, NOW).visibility, { rule: 'all_of', faces: ['ai', 'object'], markings: ['demo-finance'] });
  assert.deepEqual(runQuery({ question: '产品目录重拍' }, fin, NOW).visibility.markings, [], 'unmarked sources alone add nothing');
  assert.deepEqual(runQuery({ question: '火星基地' }, fin, NOW).visibility.markings, ['demo-finance'], '无据 rests on everything searched');
  assert.deepEqual(runBriefing({}, fin, NOW).visibility.markings, ['demo-finance']);
  const b = runBriefing({}, fin, NOW), v = b.visibility, zero = b.citations.find(c => c.filter === 'line=finance,state=done');
  assert.deepEqual([zero.object_refs, zero.requires], [[], ['demo-finance']], 'a zero needs what it looked at');
  assert.deepEqual([canView(FIN, v), canView(ME, v), canView({ ...FIN, faces: { ai: true } }, v), canView(FIN, undefined)], [true, false, false, false]);
});
test('visibility: several markings are all needed; unreadable markings hide the source', async () => {
  const two = edited(s => { s.objects.find(o => o.object_ref.id === 'demo-goal-cash').markings.push('second'); }), bad = edited(s => { s.objects.find(o => o.object_ref.id === 'demo-goal-cash').markings = 'demo-finance'; });
  const ref = { type: 'goal', id: 'demo-goal-cash' };
  assert.equal((await face(FIN, two)).get(ref), null);
  assert.ok((await face({ ...FIN, markings: ['demo-finance', 'second'] }, two)).get(ref));
  assert.equal((await face(FIN, bad)).get(ref), null);
});
test('visibility: answers can be built from an AI view only', async () => {
  const v = await face();
  for (const f of [() => runQuery({ question: 'x' }, v, NOW), () => runBriefing({}, v, NOW), () => runCompare({ groups: ['a', 'b'] }, v, NOW)]) assert.throws(f, /AI view/);
});

// ---- case lines
test('case line: nothing of it reaches any AI answer, not even its id or a count', async () => {
  const g = await openGateway(demo), gw = g.aiView(FIN);
  assert.deepEqual([gw.getCase(CASE), gw.get(CASE), gw.caseEvents], [null, null, []]);
  for (const question of ['demo-case-1', '虚构案件一', '琥珀仓库', '灯罩纠纷', 'canary']) assert.equal(runQuery({ question }, gw, NOW).answer, '无据', question);
  for (const r of [runBriefing({}, gw, NOW), runCompare({ groups: ['studio', 'supply'] }, gw, NOW)]) {
    assert.doesNotMatch(JSON.stringify(r), /case|CANARY|案件/i);
    assertNoCase(r, g.caseKeys, refKey);
  }
  for (const bad of [{ object_refs: [CASE] }, { deep: [{ object_ref: CASE }] }]) assert.throws(() => assertNoCase(bad, g.caseKeys, refKey), code('CASE_IN_AI'));
});
test('case line: the object face gives exactly four fields and bare state changes, and no action', async t => {
  const g = await openGateway(demo), q = openActions({ dir: tmp(t), now: () => NOW }), out = q.openObject(g.view(ME), CASE, true);
  assert.deepEqual(out.object, { ref: CASE, display_name: '虚构案件一', state: 'pending', last_activity_at: '2027-01-01T10:00:00Z' });
  assert.deepEqual(out.timeline, [{ event_id: 'demo-ev-5', kind: 'state_change', ref: CASE, at: '2027-01-01T10:00:00Z' }]);
  assert.deepEqual([out.actions_status, out.actions, out.thread], ['case_line_excluded', [], []]);
  assert.ok(!JSON.stringify(out).includes('CANARY'));
  assert.deepEqual(g.source.dropped, { objects: 0, events: 0 }, 'what was cut is not shown as a number either');
  assertCaseSafe(out, g.caseKeys, refKey);
  for (const bad of [{ ref: CASE, summary: 'x' }, { object_ref: CASE, state: 'open' }, { ref: { ...CASE, label: 'x' } }, { kind: 'state_change', ref: CASE, summary: 'x' }, { target: CASE }]) assert.throws(() => assertCaseSafe({ items: [bad] }, g.caseKeys, refKey), code('CASE_FILTER'));
});
test('case line: both lines match by prefix, a missing line counts as case, a duplicate cannot lift it', async () => {
  const is = (line, type = 'task') => isCaseLine({ line, object_ref: { type, id: 'x' } });
  for (const l of ['case', ' CASE ', 'case-a', 'case_2', 'case2', '案件一线', undefined, '']) assert.equal(is(l), true, String(l));
  assert.equal(is('product', 'case-b'), true);
  for (const l of ['product', 'casework', 'showcase']) assert.equal(is(l), false, l);
  const open = { object_ref: { type: 'task', id: 'dup' }, line: 'product', state: 'open', as_of: iso(NOW), summary: 'LEAK' };
  for (const order of [[open, { ...open, line: 'case' }], [{ ...open, line: 'case' }, open]]) {
    const v = await face(ME, edited(s => s.objects.push(...order)));
    assert.equal(v.get(open.object_ref), null);
    assert.deepEqual(Object.keys(v.getCase(open.object_ref)), P.CASE_FIELDS);
  }
});
test('case line: markings still apply to it, and the object layer validator sees only the projection', async () => {
  const marked = edited(s => { s.objects.find(o => o.object_ref.id === CASE.id).markings = ['m']; });
  assert.equal((await face(ME, marked)).getCase(CASE), null);
  const seen = [], g = await openGateway(demo, { objectValidator: o => { seen.push(o); return !o.ref; } });
  assert.ok(!JSON.stringify(seen).includes('CANARY'));
  assert.equal(g.view(ME).getCase(CASE), null);
});

// ---- briefing, compare, freshness
test('briefing: the four contract classes in index form; every number comes from a cited node', async () => {
  const gw = await ai(), r = verifyCitations(runBriefing({}, gw, NOW), gw);
  assert.deepEqual(r.anomalies.map(a => [a.class, a.items]), [
    ['awaiting_chairman', [{ object_ref: { type: 'decision', id: 'demo-dec-kiln' }, since: '2027-01-01T06:00:00Z', age_hours: 24 }]],
    ['overdue', [{ object_ref: { type: 'decision', id: 'demo-dec-hinges' }, since: '2027-01-01T06:00:00Z', age_hours: 24 }]],
    ['errored', [{ object_ref: { type: 'goal', id: 'demo-goal-supplier' }, since: '2027-01-01T04:30:00Z', age_hours: 25.5 }]],
    ['stalled', [{ object_ref: { type: 'task', id: 'demo-task-photos' }, since: '2026-12-17T06:00:00Z', age_hours: 384 }]]
  ]);
  assert.equal(r.fleet.text, '舰队共 3 个：正常 2、降级 1、离线 0、未知 0');
  walk(r, n => { if (n.numbers) assert.deepEqual(n.text.match(/\d+(\.\d+)?/g) || [], n.numbers.map(x => String(x.value))); });
});
test('briefing: no fleet reading is 无据, not zero', async () => {
  const r = runBriefing({}, await ai(ME, edited(s => { s.objects = s.objects.filter(o => o.object_ref.type !== 'fleet_unit'); })), NOW);
  assert.equal(r.fleet.status, '无据');
});
test('compare: one definition per row, missing cells are named and hold null', async () => {
  const gw = await ai(), r = verifyCitations(runCompare({ groups: ['studio', 'supply', 'care', 'ghost'] }, gw, NOW), gw);
  const row = m => r.rows.find(x => x.metric === m).cells;
  assert.deepEqual(row('closed_7d').map(c => [c.value, c.status, c.reason]), [[6, 'ok', undefined], [null, '缺失', 'different_basis'], [null, '缺失', 'not_reported'], [null, '缺失', 'not_reported']]);
  assert.deepEqual(row('cf_max').map(c => c.value), [0, 3, null, null]);
  assert.deepEqual(row('stalled_count').map(c => c.value), [1, 0, 0, null]);
  assert.equal(row('object_count')[0].value, 2, 'the case-line object is not counted into its hidden group');
  assert.equal(r.rows.length, Object.keys(METRICS).length);
  assert.throws(() => runCompare({ groups: ['a', 'b'], metrics: ['toString'] }, gw, NOW), code('UNKNOWN_METRIC'));
  assert.throws(() => runCompare({ groups: ['a'] }, gw, NOW), code('BAD_INPUT'));
  assert.throws(() => runCompare({ groups: ['a', 'b'], fill: 0 }, gw, NOW), code('UNKNOWN_FIELD'));
});
test('freshness: contract limits by default, the segment may state its own, age counts from source_read_at', async () => {
  const at = async (s, ms) => Object.fromEntries(Object.entries(freshness((await openGateway(edited(x => { x.segments = s; }))).source.segments, NOW + ms)).map(([k, v]) => [k, v.status]));
  assert.deepEqual(await at(undefined, 3600e3), { fleet: 'fresh', tracked: 'fresh', directory: 'fresh' });
  assert.deepEqual(await at(undefined, 3601e3), { fleet: 'stale', tracked: 'fresh', directory: 'fresh' });
  assert.deepEqual(await at(undefined, 21601e3), { fleet: 'stale', tracked: 'stale', directory: 'fresh' });
  assert.deepEqual(await at(undefined, 86401e3), { fleet: 'stale', tracked: 'stale', directory: 'stale' });
  assert.deepEqual(await at({ fleet: { max_age_seconds: 9999 }, tracked: { source_read_at: 'bad' }, directory: { source_read_at: iso(NOW + 5 * H) } }, 3601e3), { fleet: 'fresh', tracked: 'unknown', directory: 'unknown' });
});

// ---- criteria
const obj = (o = {}) => ({ object_ref: { type: 'task', id: 't' }, line: 'x', state: 'in_progress', as_of: iso(NOW), ...o });
const ev = (rule, objects, events) => evaluateRule({ rule_id: 'r', subscriber: 's', ...rule }, { objects, events }, NOW);
const hits = (criterion, o, rule) => ev({ criterion, ...rule }, [obj(o)]).hits.length;
test('stalled: over 72 h with a rhythm, over 14 days without', () => {
  const ago = h => iso(NOW - h * H);
  assert.deepEqual([72, 72.1].map(h => hits('stalled', { rhythmic: true, last_success_at: ago(h) })), [0, 1]);
  assert.deepEqual([336, 336.1].map(h => hits('stalled', { last_activity_at: ago(h) })), [0, 1]);
  assert.deepEqual(['done', 'pending'].map(state => hits('stalled', { state, last_activity_at: ago(999) })), [0, 0]);
  assert.equal(ev({ criterion: 'stalled' }, [obj({ rhythmic: true, last_activity_at: ago(1) })]).not_evaluable[0].reason, 'no_time', 'activity is not success');
});
test('errored: failed last_status, or CF from 1, or a group in state errored', () => {
  assert.deepEqual([{ last_status: 'failed' }, { metrics: { cf: 1 } }, { object_ref: { type: 'group', id: 'g' }, state: 'errored' }].map(o => hits('errored', o)), [1, 1, 1]);
  assert.deepEqual([{ last_status: 'ok' }, { metrics: { cf: 0 } }, { state: 'done', last_status: 'failed' }].map(o => hits('errored', o)), [0, 0, 0]);
  assert.equal(ev({ criterion: 'errored' }, [obj()]).not_evaluable[0].reason, 'no_cf');
  assert.equal(ev({ criterion: 'errored' }, [obj({ metrics: { cf: '5' } })]).not_evaluable[0].reason, 'bad_cf');
});
test('overdue: past due_at or past an open period; awaiting_chairman: only the two gates', () => {
  assert.deepEqual([NOW - 1, NOW, NOW + 1].map(t => hits('overdue', { due_at: iso(t) })), [1, 0, 0]);
  assert.equal(hits('overdue', { period_ends_at: iso(NOW - H) }), 1);
  assert.equal(hits('overdue', { state: 'done', due_at: iso(NOW - H) }), 0);
  const wait = gate => hits('awaiting_chairman', { state: 'pending', pending_since: iso(NOW - H), gate });
  assert.deepEqual(['payment_click', 'physical', 'opinion', undefined].map(wait), [1, 1, 0, 0]);
});
test('alert criteria: CF from 2, pending age only with a stated threshold, narrowing by type and event', () => {
  assert.deepEqual([1, 2, 3].map(cf => hits('cf_at_least', { metrics: { cf } })), [0, 1, 1]);
  const p = h => ({ state: 'pending', pending_since: iso(NOW - h * H) });
  assert.deepEqual([10, 11].map(h => hits('pending_over_age', p(h), { threshold: 10 })), [0, 1]);
  const o = obj({ metrics: { cf: 4 } }), e = { event_id: 'e', kind: 'check_failed', object_ref: o.object_ref, at: iso(NOW - H) };
  assert.equal(ev({ criterion: 'cf_at_least', object_types: ['goal'] }, [o]).hits.length, 0);
  assert.equal(ev({ criterion: 'cf_at_least', event_kinds: ['check_failed'] }, [o], [e]).hits[0].event_id, 'e');
  assert.equal(ev({ criterion: 'cf_at_least', event_kinds: ['check_failed'] }, [o], [{ ...e, at: iso(NOW + H) }]).hits.length, 0);
  assert.equal(ev({ criterion: 'cf_at_least', enabled: false }, [o]).hits.length, 0);
  for (const bad of [{ criterion: 'constructor' }, { criterion: 'pending_over_age' }, { criterion: 'errored', threshold: 2 }, { criterion: 'cf_at_least', threshold: 0 }, { criterion: 'cf_at_least', threshold: 1.5 }, { criterion: 'cf_at_least', event_kinds: [] }]) assert.throws(() => validateRule({ rule_id: 'r', subscriber: 's', ...bad }), code('BAD_RULE'), JSON.stringify(bad));
});
test('anomaly index: an entry that does not agree with itself is reported, not produced', async () => {
  const gw = await ai(ME, edited(s => { const f = id => s.objects.find(o => o.object_ref.id === id); delete f('demo-goal-supplier').errored_since; }));
  const r = anomalyIndex('errored', gw, NOW);
  assert.deepEqual([r.entries, r.discrepancies], [[], [{ object_ref: { type: 'goal', id: 'demo-goal-supplier' }, reason: 'since_no_time' }]]);
  const a = runBriefing({}, gw, NOW).anomalies[2];
  assert.deepEqual([a.status, a.numbers.map(n => n.value)], ['discrepancy', [0, 1, 1]]);
});

// ---- faces
test('acl: bits are independent and only a literal true grants', () => {
  for (const f of P.FACES) assert.deepEqual(P.FACES.filter(g => can({ id: 'u', faces: { [f]: true } }, g)), [f]);
  for (const v of [1, 'true', {}, null]) assert.equal(can({ id: 'u', faces: { ai: v } }, 'ai'), false);
  assert.equal(can({ id: 'u', faces: Object.create({ ai: true }) }, 'ai'), false);
  assert.throws(() => requireFaces({ id: 'u', faces: { ai: true } }, ['ai', 'object']), code('FACE_DENIED'));
  assert.throws(() => requireFaces(null, ['ai']), code('UNAUTHENTICATED'));
});

// ---- actions
const BY = { principal: 'demo-user', face: 'actions' };
const SPRING = { type: 'goal', id: 'demo-goal-spring' }, HINGES = { type: 'decision', id: 'demo-dec-hinges' }, SUPPLIER = { type: 'goal', id: 'demo-goal-supplier' };
let n = 0;
const req = (over = {}) => ({ kind: 'instruct', target: SPRING, payload: { body: '周五前补齐两件样品' }, idempotency_key: 'k-' + ++n, expires_at: iso(NOW + 24 * H), ...over });
async function setup(t) {
  const dir = tmp(t), clock = { t: NOW }, q = openActions({ dir, now: () => clock.t }), v = await face();
  const run = a => q.dryRun(a.action_id, { content_hash: a.content_hash }, BY, v);
  /* The object as a caller sees it, with the log fed back in as events. */
  const open = async (ref, a = demo, who = ME) => q.openObject((await openGateway(a, { communications: q.communications() })).view(who), ref, true);
  return { dir, clock, q, v, run, open, log: path.join(dir, 'actions-audit.jsonl') };
}
test('actions: proposed -> dry_run, sent only as simulated, log verifies on read-back', async t => {
  const { q, v, run, log } = await setup(t), a = q.propose(req(), BY, v);
  assert.deepEqual([a.state, a.sent], ['proposed', null]);
  const d = run(a);
  assert.deepEqual([d.state, d.sent, d.simulation.simulated, d.simulation.delivered], ['dry_run', 'simulated', true, false]);
  assert.equal(d.simulation.would_deliver.text, a.content.rendered, 'what runs is what was shown');
  assert.deepEqual(d.simulation.would_deliver.to, 'studio');
  const r = q.audit.verify(q.audit.head());
  assert.deepEqual([r.ok, r.records], [true, 2]);
  assert.deepEqual(r.entries[0].initiator, BY);
  assert.ok(!fs.readFileSync(log, 'utf8').includes('周五前补齐'), 'the log keeps the hash, not the text');
});
test('actions: five communication kinds plus dispatch and nudge; availability follows type, state and gate', async () => {
  assert.deepEqual(Object.keys(CATALOG), ['annotate', 'question', 'instruct', 'approve', 'reject', 'dispatch', 'nudge']);
  const on = async (ref, who = ME) => actionsFor(await face(who), ref).actions.filter(a => a.available).map(a => a.kind);
  assert.deepEqual(await on(SPRING), ['annotate', 'question', 'instruct', 'dispatch', 'nudge']);
  assert.deepEqual(await on(HINGES), ['annotate', 'question', 'instruct', 'approve', 'reject', 'nudge']);
  assert.deepEqual(await on({ type: 'fleet_unit', id: 'demo-seat-3' }), ['annotate', 'question', 'instruct']);
  assert.deepEqual(await on({ type: 'task', id: 'demo-task-parcels' }), ['annotate', 'question']);
  assert.deepEqual(await on({ type: 'decision', id: 'demo-dec-deposit' }, FIN), ['annotate', 'question', 'reject', 'nudge'], 'a payment gate is not approved from here');
  assert.deepEqual(actionsFor(await face(), CASE), { status: 'case_line_excluded', actions: [] });
});
test('actions: closed catalogue, typed payload, no payment, no case-line target, key and expiry required', async t => {
  const { q, v } = await setup(t);
  assert.throws(() => { CATALOG.pay = {}; }, TypeError);
  for (const bad of [{ pay: { label: 'x', effect: 'x', params: {}, target_types: [] } }, { x: { label: 'x', effect: 'x', params: { amount: {} }, target_types: [] } }]) assert.throws(() => assertNoPayment(bad), /payment/);
  const bad = [[{ kind: 'pay' }, 'NOT_IN_CATALOG'], [{ kind: 'constructor' }, 'NOT_IN_CATALOG'], [{ command: 'rm' }, 'UNKNOWN_FIELD'], [{ live: true }, 'UNKNOWN_FIELD'], [{ initiator: 'chairman' }, 'UNKNOWN_FIELD'],
    [{ payload: { body: 'x', amount: 5 } }, 'UNKNOWN_FIELD'], [{ payload: {} }, 'BAD_PAYLOAD'], [{ payload: { body: ' ' } }, 'BAD_PAYLOAD'], [{ payload: { body: 'x', due_at: 'Friday' } }, 'BAD_PAYLOAD'], [{ kind: 'nudge', payload: { reason: 'toString' } }, 'BAD_PAYLOAD'],
    [{ target: CASE }, 'CASE_TARGET'], [{ target: { type: 'goal', id: 'none' } }, 'NO_TARGET'], [{ target: { type: 'goal', id: 'demo-goal-cash' } }, 'NO_TARGET'], [{ kind: 'approve', payload: {} }, 'CONDITION'], [{ kind: 'dispatch', target: HINGES, payload: { assignee_line: 'a', brief: 'b' } }, 'CONDITION'],
    [{ idempotency_key: undefined }, 'BAD_INPUT'], [{ expires_at: undefined }, 'BAD_INPUT'], [{ expires_at: iso(NOW) }, 'BAD_INPUT'], [{ expires_at: '2027-02-01' }, 'BAD_INPUT']];
  for (const [over, c] of bad) assert.throws(() => q.propose(req(over), BY, v), code(c), JSON.stringify(over));
  for (const kind of Object.keys(CATALOG)) assert.throws(() => q.propose(req({ kind, target: CASE }), BY, v), code('CASE_TARGET'), kind);
  assert.equal(q.audit.verify().records, 0);
});
test('actions: the same key never makes a second action, also after a restart; another request under it is refused', async t => {
  const { dir, q, v, run, clock } = await setup(t), r = req(), a = q.propose(r, BY, v);
  run(a);
  for (const x of [q, openActions({ dir, now: () => clock.t })]) {
    const again = x.propose(structuredClone(r), BY, v);
    assert.deepEqual([again.action_id, again.duplicate, again.state], [a.action_id, true, 'dry_run']);
    assert.throws(() => x.propose({ ...r, payload: { body: '改成周四' } }, BY, v), code('KEY_REUSED'));
    assert.throws(() => x.propose(r, { ...BY, principal: 'someone-else' }, v), code('KEY_REUSED'));
  }
  assert.equal(q.audit.verify().records, 2);
  assert.throws(() => run(a), code('BAD_STATE'), 'a second run is refused');
});
test('actions: an expired action is closed by the server and says so on the object timeline', async t => {
  const { q, v, run, open, clock } = await setup(t), a = q.propose(req({ expires_at: iso(NOW + H) }), BY, v), b = q.propose(req({ expires_at: iso(NOW + H) }), BY, v);
  run(b);
  clock.t = NOW + H;
  assert.throws(() => run(a), code('CLOSED'));
  assert.deepEqual([a, b].map(x => q.audit.get(x.action_id).closed), ['expired', 'expired']);
  const last = (await open(SPRING)).timeline.filter(e => e.action === 'instruct.expired');
  assert.deepEqual([last.length, last[0].actor, last[0].summary], [2, 'helm-server', '指令回执：已过期作废（EXPIRED）']);
  q.sweep(); q.sweep();
  assert.equal(q.audit.entries().filter(e => e.event === 'expired').length, 2, 'once each');
  assert.equal(q.audit.verify().ok, true);
});
test('actions: arming is refused and recorded; no option opens it', async t => {
  const { dir, q, v, run, clock } = await setup(t), a = q.propose(req(), BY, v);
  run(a);
  assert.throws(() => q.arm(a.action_id, BY, v), code('ARM_NOT_AVAILABLE'));
  const q2 = openActions({ dir, now: () => clock.t, arm: true, live: true, executor: () => assert.fail('must not run') });
  assert.throws(() => q2.arm(a.action_id, BY, v), code('ARM_NOT_AVAILABLE'));
  const c = q2.audit.get(a.action_id), ruling = { ruling_id: 'R-1', ruled_by: 'someone', ruled_at: iso(NOW), action_id: a.action_id, content_hash: a.content_hash };
  assert.throws(() => q2.audit.append({ event: 'transition', action_id: a.action_id, kind: a.kind, initiator: BY, target: a.target, content_hash: a.content_hash, idempotency_key: a.idempotency_key, expires_at: a.expires_at, from: 'dry_run', to: 'armed', ruling }), /beyond what this line may reach/);
  assert.equal(q2.audit.get(a.action_id), c);
  assert.equal(q2.audit.verify().entries.filter(e => e.reason === 'ARM_NOT_AVAILABLE').length, 2);
});
test('state machine: every pair outside the table fails; each step needs its evidence', () => {
  const states = Object.keys(TRANSITIONS), same = { action_id: 'a', kind: 'instruct', target: SPRING, content_hash: 'h', idempotency_key: 'k', expires_at: iso(NOW + H) };
  const ruling = { ruling_id: 'R-1', ruled_by: 'someone', ruled_at: iso(NOW), action_id: 'a', content_hash: 'h' }, seen = { method: 'observed', observed_state: 'in_progress', source_as_of: iso(NOW) };
  const need = { dry_run: { sent: 'simulated', result: { state_from: 'open', state_to: 'in_progress', applied: false } }, armed: { ruling }, executed: { evidence: { channel_receipt: 'x-1' } }, verified: { initiator: SERVER, evidence: seen } };
  const step = (from, to, over, cur) => applyRecord({ ...same, state: from, closed: null, executor: 'runner', observable: true, ...cur }, { ...same, at: iso(NOW), event: 'transition', initiator: BY, from, to, sent: null, ruling: null, evidence: null, result: null, ...need[to], ...over });
  const legal = [];
  for (const f of states) for (const t of states) { try { step(f, t); legal.push(f + '>' + t); } catch { /* illegal */ } }
  assert.deepEqual(legal, ['proposed>dry_run', 'dry_run>armed', 'armed>executed', 'armed>failed', 'armed>timeout', 'executed>verified', 'executed>failed', 'executed>timeout']);
  for (const r of [null, {}, { ...ruling, ruled_by: '' }, { ...ruling, content_hash: 'other' }, { ...ruling, action_id: 'b' }]) assert.throws(() => step('dry_run', 'armed', { ruling: r }), /ruling/);
  for (const sent of [null, 'sent']) assert.throws(() => step('proposed', 'dry_run', { sent }), /simulated/);
  assert.throws(() => step('armed', 'executed', { sent: 'simulated' }), /simulated/);
  assert.throws(() => step('proposed', 'dry_run', { result: { applied: true } }), /applies no change/);
  assert.throws(() => step('armed', 'executed', { evidence: null }), /receipt/);
  assert.throws(() => step('dry_run', 'armed', { at: iso(NOW + H) }), /expired/);
  // verified: by the server only, from an observed change or a named person other than the executor
  assert.throws(() => step('executed', 'verified', { initiator: { principal: 'runner', face: 'actions' } }), /only the server/);
  assert.throws(() => step('executed', 'verified', { evidence: null }), /observed change or a named/);
  assert.throws(() => step('executed', 'verified', {}, { observable: false }), /no change to observe/);
  assert.throws(() => step('executed', 'verified', { evidence: { method: 'human', confirmed_by: 'runner' } }), /its own work/);
  assert.equal(step('executed', 'verified', { evidence: { method: 'human', confirmed_by: 'miao' } }, { observable: false }).state, 'verified');
  assert.throws(() => applyRecord({ ...same, state: 'executed', closed: null }, { ...same, at: iso(NOW), event: 'revoked', initiator: BY, from: 'executed', to: 'executed', sent: null }), /too late/);
});
test('observation: counts only the expected state, seen after the execution', () => {
  const r = { state_from: 'open', state_to: 'in_progress' }, o = (state, t) => ({ state, as_of: iso(t) });
  assert.deepEqual([observeEffect(r, o('in_progress', NOW + 1), NOW), observeEffect(r, o('in_progress', NOW), NOW), observeEffect(r, o('open', NOW + 1), NOW), observeEffect(r, null, NOW)].map(x => x.observed), [true, false, false, false]);
  assert.equal(observeEffect({ state_from: 'open', state_to: 'open' }, o('open', NOW + 1), NOW).observable, false);
});
test('actions: changed content is void, a wrong hash is refused, a changed object is void', async t => {
  const { dir, q, v, run } = await setup(t), a = q.propose(req(), BY, v), f = path.join(dir, 'content', a.action_id + '.json');
  for (const input of [{ content_hash: 'sha256:other' }, {}]) assert.throws(() => q.dryRun(a.action_id, input, BY, v), code('CONTENT_MISMATCH'));
  const original = fs.readFileSync(f, 'utf8');
  fs.writeFileSync(f, original.replaceAll('周五前', '周四前'));
  assert.throws(() => run(a), code('CONTENT_CHANGED'));
  fs.writeFileSync(f, original);
  assert.throws(() => run(a), code('CLOSED'), 'putting the text back does not revive it');
  const b = q.propose(req({ kind: 'approve', target: HINGES, payload: {} }), BY, v), moved = await face(ME, edited(s => { s.objects.find(o => o.object_ref.id === HINGES.id).state = 'blocked'; }));
  const c = q.propose(req({ kind: 'annotate' }), BY, v), blocked = await face(ME, edited(s => { s.objects.find(o => o.object_ref.id === SPRING.id).state = 'blocked'; }));
  assert.throws(() => q.dryRun(c.action_id, { content_hash: c.content_hash }, BY, blocked), code('OBJECT_CHANGED'), 'also where the action would still be allowed');
  assert.match(b.content.rendered, /不构成任何付款授权/);
  assert.throws(() => q.dryRun(b.action_id, { content_hash: b.content_hash }, BY, moved), code('OBJECT_CHANGED'));
  assert.equal(q.audit.verify().ok, true);
});
test('actions: an action on an object the caller cannot see does not exist for them, nor after it became case-line', async t => {
  const { q, v } = await setup(t), fin = await face(FIN), a = q.propose(req({ target: { type: 'goal', id: 'demo-goal-cash' } }), { principal: FIN.id, face: 'actions' }, fin);
  for (const f of [() => q.dryRun(a.action_id, { content_hash: a.content_hash }, BY, v), () => q.revoke(a.action_id, BY, v), () => q.arm(a.action_id, BY, v), () => q.receipt(a.action_id, v)]) assert.throws(f, code('NO_ACTION'));
  assert.equal(q.audit.verify().records, 1);
  const b = q.propose(req(), BY, v), later = await face(ME, edited(s => { s.objects.find(o => o.object_ref.id === SPRING.id).line = 'case-b'; }));
  assert.throws(() => q.dryRun(b.action_id, { content_hash: b.content_hash }, BY, later), code('NO_ACTION'));
});
test('actions: revoke closes; state survives a restart', async t => {
  const { dir, q, v, run } = await setup(t), a = q.propose(req(), BY, v);
  q.revoke(a.action_id, BY, v);
  const q2 = openActions({ dir, now: () => NOW });
  assert.equal(q2.audit.get(a.action_id).closed, 'revoked');
  assert.throws(() => q2.dryRun(a.action_id, { content_hash: a.content_hash }, BY, v), code('CLOSED'));
  assert.throws(() => q.propose(req(), BY, v), /changed on disk/, 'a second writer is detected, the chain is not forked');
});
test('audit: edits, deletions, reordering, a cut tail and a forged armed record are all found', async t => {
  const { dir, q, v, run, log } = await setup(t), a = q.propose(req(), BY, v);
  run(a); q.revoke(a.action_id, BY, v);
  const text = fs.readFileSync(log, 'utf8'), L = text.trim().split('\n'), head = q.audit.head(), join = x => x.join('\n') + '\n', seal = o => JSON.stringify({ ...o, hash: sha256(canonical(o)) });
  assert.equal(verifyText(text, head).ok, true);
  for (const bad of [text.replace('demo-user', 'other'), join([L[0], L[2]]), join([L[1], L[0], L[2]]), text.slice(0, -1)]) assert.equal(verifyText(bad).ok, false);
  assert.equal(verifyText(join(L.slice(0, 2))).ok, true, 'a cut tail alone is a valid chain');
  assert.equal(verifyText(join(L.slice(0, 2)), head).ok, false, 'and is found against the kept head');
  const { hash: _h, ...one } = JSON.parse(L[0]);
  assert.deepEqual(verifyText(join([seal({ ...one, initiator: { principal: 'other', face: 'actions' } }), L[1], L[2]])).problems, ['line 2: chain broken'], 'a rehashed edit breaks the link to the next line');
  const { hash, ...r } = JSON.parse(L[1]);
  const forged = seal({ ...r, seq: 3, from: 'dry_run', to: 'armed', sent: null, result: null, prev_hash: hash, ruling: { ruling_id: 'R', ruled_by: 'x', ruled_at: iso(NOW), action_id: a.action_id, content_hash: a.content_hash } });
  assert.deepEqual(verifyText(join([L[0], L[1], forged])).problems, ['line 3: state armed is beyond what this line may reach']);
  fs.writeFileSync(log, text.replace('demo-user', 'other'));
  assert.throws(() => openActions({ dir, now: () => NOW }), /does not verify/);
});

// ---- threads and timelines
test('thread: words, run and receipt are on the object timeline, read out of the audit log alone', async t => {
  const { dir, q, v, run, open } = await setup(t), a = q.propose(req({ kind: 'approve', target: HINGES, payload: { body: '按二百件办' } }), BY, v);
  let o = await open(HINGES);
  assert.deepEqual(o.thread.map(e => [e.author, e.kind, e.body, e.status, e.receipt_url]), [['demo-user', 'approve', '按二百件办', 'proposed', null]]);
  run(a); assert.throws(() => q.arm(a.action_id, BY, v));
  o = await open(HINGES);
  assert.deepEqual([o.thread[0].status, o.thread[0].receipt_url], ['simulated', '/api/actions/' + a.action_id + '/receipt']);
  assert.deepEqual(o.timeline.map(e => [e.kind, e.action, e.audit_seq]), [['communication', 'approve.proposed', 1], ['communication', 'approve.dry_run', 2], ['communication', 'approve.refused', 3]]);
  assert.deepEqual([o.object.state, o.simulated_state], ['pending', { state: 'in_progress', applied: false, action_id: a.action_id }], 'the real state is untouched');
  const r = q.receipt(a.action_id, v), line = q.audit.entries()[1];
  assert.deepEqual([r.delivered, r.sent, r.state_change, r.audit], [false, 'simulated', { state_from: 'pending', state_to: 'in_progress', applied: false }, { seq: 2, hash: line.hash }]);
  q.revoke(a.action_id, BY, v);
  o = await open(HINGES);
  assert.deepEqual([o.thread[0].status, o.simulated_state], ['revoked', null]);
  const f = path.join(dir, 'content', a.action_id + '.json');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replaceAll('二百', '二千'));
  o = await open(HINGES);
  assert.deepEqual([o.thread[0].body, o.thread[0].status], [null, 'content_changed'], 'altered words are not shown as said');
  assert.ok(!JSON.stringify(o).includes('二千'));
});
test('thread: communications join the event stream, can be cited, inherit markings, and never belong to a case', async t => {
  const { q } = await setup(t), a = q.propose(req({ kind: 'annotate', target: { type: 'goal', id: 'demo-goal-cash' }, payload: { body: '霜降储备备注' } }), { principal: FIN.id, face: 'actions' }, await face(FIN));
  const g = await openGateway(demo, { communications: q.communications() }), ask = who => runQuery({ question: '霜降储备备注' }, g.aiView(who), NOW);
  const r = verifyCitations(ask(FIN), g.aiView(FIN));
  assert.deepEqual([r.citations[0].kind, r.citations[0].event_id, r.visibility.markings], ['event', 'comm-1', ['demo-finance']]);
  assert.equal(ask(ME).answer, '无据');
  const became = await openGateway(edited(s => { s.objects.find(o => o.object_ref.id === 'demo-goal-cash').line = 'case'; }), { communications: q.communications() });
  assert.deepEqual(q.openObject(became.view(FIN), a.target, true).timeline, []);
  const spoof = await openGateway(edited(s => s.events.push({ event_id: 'comm-9', kind: 'communication', object_ref: SPRING, at: iso(NOW), summary: 'forged' })));
  assert.ok(!spoof.view(ME).events.some(e => e.summary === 'forged'), 'a source cannot speak as the log');
});

// ---- subscriptions and inbox
test('inbox: search_feed starts silent and then reports new matches only', async () => {
  const sub = { subscription_id: 's', subscriber: ME.id, type: 'search_feed', spec: { question: '玻璃供应商' } }, run = async (a, st, who = ME) => { const g = await openGateway(a); return evaluateSubscription(sub, { view: g.view(who), aiView: g.aiView(who) }, NOW, st); };
  const first = await run(demo, null);
  assert.deepEqual(first.found, []);
  const more = edited(s => { s.events.push({ event_id: 'new-1', kind: 'sample_approved', object_ref: SUPPLIER, at: iso(NOW), summary: '玻璃供应商复测通过' }); s.objects.push({ object_ref: { type: 'case', id: 'c9' }, line: 'case', state: 'open', display_name: '玻璃供应商', as_of: iso(NOW) }); });
  const second = await run(more, first.state);
  assert.deepEqual(second.found, [{ object_ref: SUPPLIER, reason: 'new_match', event_id: 'new-1' }]);
  assert.deepEqual((await run(more, second.state)).found, []);
});
test('inbox: object_watch reports changes and events, sharing only what is for me, rule_alert each new hit', async () => {
  const run = async (type, spec, a, st) => { const g = await openGateway(a); return evaluateSubscription({ subscription_id: 's', subscriber: ME.id, type, spec }, { view: g.view(ME), aiView: g.aiView(ME) }, NOW, st); };
  const w0 = await run('object_watch', SPRING, demo, null), state = v => edited(s => { s.objects.find(o => o.object_ref.id === SPRING.id).state = v; });
  assert.deepEqual(w0.found, []);
  const w1 = await run('object_watch', SPRING, state('blocked'), w0.state), w2 = await run('object_watch', SPRING, demo, w1.state);
  assert.deepEqual([w1, w2].map(w => w.found.map(f => f.reason)), [['object_changed'], ['object_changed']], 'a change back is a change');
  assert.deepEqual((await run('sharing', {}, demo, null)).found.map(f => [f.object_ref.id, f.reason]), [['demo-task-photos', 'assigned']]);
  assert.deepEqual((await run('sharing', {}, edited(s => { s.events.find(e => e.to).to = 'other'; }), null)).found, []);
  const cf = k => edited(s => { s.objects.find(o => o.object_ref.id === SUPPLIER.id).metrics.cf = k; }), rule = { criterion: 'cf_at_least' };
  const r1 = await run('rule_alert', rule, cf(3), null), r2 = await run('rule_alert', rule, cf(4), r1.state), r3 = await run('rule_alert', rule, cf(0), r2.state), r4 = await run('rule_alert', rule, cf(2), r3.state);
  assert.deepEqual([r1, r2, r3, r4].map(r => r.found.length), [1, 0, 0, 1]);
});
test('inbox: kept until archived, by channel, private to its owner, text read with current permissions', async t => {
  const dir = tmp(t), g = await openGateway(demo), views = who => ({ view: g.view(who), aiView: g.aiView(who) });
  let box = openInbox({ dir, now: () => NOW });
  for (const [type, spec] of [['geofence', {}], ['toString', {}]]) assert.throws(() => box.subscribe({ type, spec }, ME.id, g.view(ME)), code('BAD_TYPE'));
  for (const ref of [CASE, { type: 'goal', id: 'demo-goal-cash' }]) assert.throws(() => box.subscribe({ type: 'object_watch', spec: ref }, ME.id, g.view(ME)), code('NO_TARGET'));
  box.subscribe({ type: 'rule_alert', spec: { criterion: 'overdue' } }, ME.id, g.view(ME)); box.subscribe({ type: 'sharing' }, ME.id, g.view(ME));
  box.subscribe({ type: 'search_feed', spec: { question: '玻璃' } }, ME.id, g.view(ME));
  assert.deepEqual(box.refresh(ME, views(ME)), { added: 2, skipped: [] });
  assert.equal(box.refresh(ME, views(ME)).added, 0);
  assert.equal(box.refresh({ ...ME, faces: { object: true } }, views(ME)).skipped.length, 1, 'a saved search needs the AI face');
  box = openInbox({ dir, now: () => NOW });
  const c = box.list(ME, g.view(ME)).channels, row = c.rule_alert[0];
  assert.deepEqual([Object.keys(c), c.rule_alert.length, c.sharing.length], [['search_feed', 'object_watch', 'sharing', 'rule_alert'], 1, 1]);
  assert.deepEqual([row.reason, row.open_url, row.actions.includes('approve')], ['overdue', '/api/objects/decision/demo-dec-hinges/panel', true]);
  const hidden = (await openGateway(edited(s => { s.objects.find(o => o.object_ref.id === HINGES.id).markings = ['m']; }))).view(ME);
  assert.equal(box.list(ME, hidden).channels.rule_alert.length, 0);
  assert.equal(box.list(FIN, g.view(FIN)).channels.rule_alert.length, 0);
  assert.throws(() => box.archive(row.notification_id, FIN.id), code('NOT_FOUND'));
  box.archive(row.notification_id, ME.id);
  assert.equal(box.list(ME, g.view(ME)).channels.rule_alert.length, 0);
});

// ---- module and HTTP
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
async function serve(t, faces, markings) {
  const dir = tmp(t), handle = createHandler({ adapter: demo, now: demo.now, actions: openActions({ dir, now: demo.now }), inbox: openInbox({ dir, now: demo.now }), resolvePrincipal: faces && tokenPrincipal('tok', faces, markings) });
  const s = http.createServer(async (q, r) => { if (!await handle(q, r)) { r.writeHead(404); r.end(); } });
  await new Promise(r => s.listen(0, '127.0.0.1', r)); t.after(() => s.close());
  return (...a) => call(s.address().port, ...a);
}
test('http: endpoints answer with both time points; auth, method, body and path errors', async t => {
  const go = await serve(t, P.FACES);
  const r = (await go('POST', '/api/query', { body: { question: '玻璃供应商' } })).json;
  assert.deepEqual([r.grounded, r.served_at, r.source_read_at, r.source.segments.fleet.max_age_seconds, r.source.segments.fleet.status], [true, iso(NOW), '2027-01-02T06:00:00Z', 3600, 'fresh']);
  assert.equal((await go('POST', '/api/briefing')).json.source.fictional, true);
  assert.equal((await go('POST', '/api/compare', { body: { groups: ['studio', 'care'] } })).status, 200);
  assert.equal((await go('POST', '/api/query', { token: null, body: {} })).status, 401);
  assert.equal((await go('POST', '/api/query', { token: 'bad', body: {} })).status, 401);
  assert.equal((await go('GET', '/api/query')).status, 405);
  assert.equal((await go('POST', '/api/query', { body: '{' })).status, 400);
  assert.equal((await go('POST', '/api/query', { body: 'null' })).status, 400);
  assert.equal((await go('POST', '/api/query', { body: 'x'.repeat(70000) })).status, 413);
  for (const url of ['//', '/api/objects', '/api/objects/goal/demo-goal-spring', '/api/inboxes']) assert.deepEqual(await go('GET', url), { status: 404, json: null }, 'left to the host: ' + url);
  assert.equal((await go('GET', '/api/objects/%E0%A4%A/x/panel')).status, 400);
});
test('http: each endpoint needs every bit of the faces it reads', async t => {
  const needs = { 'POST /api/query': [['ai', 'object'], { question: '玻璃' }], 'POST /api/briefing': [['ai', 'overview'], {}], 'POST /api/compare': [['ai', 'group'], { groups: ['studio', 'care'] }], 'POST /api/actions/propose': [['actions', 'object'], req()], 'GET /api/objects/goal/demo-goal-spring/panel': [['object']], 'GET /api/actions/audit': [['actions']], 'GET /api/inbox': [['object']] };
  for (const [k, [faces, body]] of Object.entries(needs)) {
    const [method, url] = k.split(' ');
    assert.equal((await (await serve(t, faces))(method, url, { body })).status, 200, k);
    for (const f of faces) assert.equal((await (await serve(t, P.FACES.filter(x => x !== f)))(method, url, { body })).status, 403, k + ' without ' + f);
  }
  assert.equal((await (await serve(t, null))('POST', '/api/briefing')).status, 401, 'no resolver means no access');
  assert.deepEqual((await (await serve(t, ['object']))('GET', '/api/objects/goal/demo-goal-spring/panel')).json.actions_status, 'no_actions_face');
});
test('http: open, instruct, dry-run, receipt back on the same object; case-line closed throughout', async t => {
  const go = await serve(t, P.FACES), panel = '/api/objects/goal/demo-goal-spring/panel';
  assert.equal((await go('GET', panel)).json.actions.find(a => a.kind === 'instruct').available, true);
  const a = (await go('POST', '/api/actions/propose', { body: req() })).json, at = '/api/actions/' + a.action_id;
  const d = (await go('POST', at + '/dry-run', { body: { content_hash: a.content_hash } })).json;
  const r = (await go('GET', d.receipt_url)).json, o = (await go('GET', panel)).json;
  assert.deepEqual([d.sent, r.delivered, o.thread[0].receipt_url, o.timeline.at(-1).action, o.timeline.at(-1).audit_seq], ['simulated', false, d.receipt_url, 'instruct.dry_run', r.audit.seq]);
  assert.equal((await go('POST', at + '/arm')).status, 403);
  const log = (await go('GET', '/api/actions/audit')).json;
  assert.deepEqual([log.ok, log.records, log.withheld], [true, 3, 0]);
  const c = (await go('GET', '/api/objects/case/demo-case-1/panel')).json;
  assert.deepEqual([Object.keys(c.object), c.actions_status, c.actions.length], [P.CASE_FIELDS, 'case_line_excluded', 0]);
  assert.equal((await go('POST', '/api/actions/propose', { body: req({ target: CASE }) })).json.error, 'CASE_TARGET');
  assert.equal((await go('GET', '/api/objects/goal/demo-goal-cash/panel')).status, 404);
  assert.equal((await (await serve(t, P.FACES, ['demo-finance']))('GET', '/api/objects/goal/demo-goal-cash/panel')).status, 200);
});
