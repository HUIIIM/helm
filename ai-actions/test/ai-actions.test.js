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
const M = require('../object-model');
const { canonical, sha256 } = require('../util');
const { can, canView, requireFaces, assertCaseSafe, assertNoCase } = require('../acl');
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
/* edit(set, signals, byId) */
const edited = edit => { const s = demo.load(), g = demo.loadSignals(); edit(s, g, id => s.objects.find(o => o.id === id)); return { name: 'edited', load: () => s, loadSignals: () => g }; };
const ME = { id: 'demo-user', faces: Object.fromEntries(P.FACES.map(f => [f, true])), person_ref: 'person:demo-lin' };
const FIN = { ...ME, id: 'finance-user', markings: ['demo-finance'] };
const CASE = 'case:demo-1', CASH = 'goal:demo-cash';
const ai = async (who = ME, a = demo) => (await openGateway(a)).aiView(who);
const face = async (who = ME, a = demo) => (await openGateway(a)).view(who);
const walk = (n, f) => { if (n && typeof n === 'object') { f(n); Object.values(n).forEach(v => walk(v, f)); } };

// ---- citations and answers
test('citations: every claim of an answer cites an object_ref and the exact time in the source', async () => {
  const gw = await ai(), r = runQuery({ question: '玻璃供应商认证进展如何？' }, gw, NOW);
  assert.equal(r.grounded, true);
  assert.match(r.claims[0].text, /玻璃供应商/);
  for (const c of r.citations) assert.ok((c.object_ref ? [c.object_ref] : c.object_refs).every(id => gw.get(id)) && c.as_of);
  verifyCitations(r, gw);
  assert.ok(r.citations.some(c => c.kind === 'event' && c.event_id === 'event:demo-1' && c.as_of === '2027-01-02T04:30:00Z'));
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
  const edits = [r => { r.claims[0].cites = []; }, r => { delete r.claims[0].cites; r.claims[0].value = 3; }, r => { r.claims[0].cites = ['c99']; }, r => { r.citations[0].as_of = '2020-01-01T00:00:00Z'; }, r => { r.citations[0].object_ref = 'goal:invented'; }, r => { r.citations[0].requires = []; }, r => { r.visibility.markings = []; }, r => { delete r.visibility; }];
  for (const edit of edits) { const r = fresh(); edit(r); assert.throws(() => verifyCitations(r, gw), code('CITATION_INTEGRITY'), String(edit)); }
});
test('a reading without a usable time is not evidence; a set without one is refused', async () => {
  const g = await openGateway(edited((s, g) => { g.segments = { tracked: { source_read_at: 'yesterday' } }; }));
  assert.equal(runQuery({ question: '产品目录重拍' }, g.aiView(ME), NOW).answer, '无据');
  assert.ok(g.view(ME).get('task:demo-photos'), 'the object face still shows it');
  await assert.rejects(openGateway(edited(s => { s.generated_at = null; })), code('BAD_SOURCE'));
});

// ---- permission propagation
test('visibility: an unmarked caller does not get, find or count a marked source', async () => {
  const mine = await ai(), fin = await ai(FIN), q = { question: '六个月运营现金' };
  assert.equal(runQuery(q, mine, NOW).answer, '无据');
  assert.equal(runQuery(q, fin, NOW).grounded, true);
  const domains = v => runBriefing({}, v, NOW).domains.map(d => d.domain);
  assert.deepEqual([domains(mine).includes(null), domains(fin).includes(null)], [false, true]);
});
test('visibility: an answer carries the sum of what its sources need, also when it only counts or finds nothing', async () => {
  const fin = await ai(FIN);
  assert.deepEqual(runQuery({ question: '六个月运营现金' }, fin, NOW).visibility, { rule: 'all_of', faces: ['ai', 'object'], markings: ['demo-finance'] });
  assert.deepEqual(runQuery({ question: '产品目录重拍' }, fin, NOW).visibility.markings, [], 'unmarked sources alone add nothing');
  assert.deepEqual(runQuery({ question: '火星基地' }, fin, NOW).visibility.markings, ['demo-finance'], '无据 rests on everything searched');
  assert.deepEqual(runBriefing({}, fin, NOW).visibility.markings, ['demo-finance']);
  const b = runBriefing({}, fin, NOW), v = b.visibility, zero = b.citations.find(c => c.filter === 'group=none,ended');
  assert.deepEqual([zero.object_refs, zero.requires], [[], ['demo-finance']], 'a zero needs what it looked at');
  assert.deepEqual([canView(FIN, v), canView(ME, v), canView({ ...FIN, faces: { ai: true } }, v), canView(FIN, undefined)], [true, false, false, false]);
});
test('visibility: several markings are all needed; unreadable markings hide the source', async () => {
  const two = edited((s, g) => { g.objects[CASH].markings.push('second'); }), bad = edited((s, g) => { g.objects[CASH].markings = 'demo-finance'; });
  assert.equal((await face(FIN, two)).get(CASH), null);
  assert.ok((await face({ ...FIN, markings: ['demo-finance', 'second'] }, two)).get(CASH));
  assert.equal((await face(FIN, bad)).get(CASH), null);
});
test('visibility: a hidden object is not named by an edge or an event of a visible one', async () => {
  const a = edited(s => s.events.push({ event_id: 'event:both', at: iso(NOW), kind: 'decision', object_refs: ['goal:demo-spring', CASH], summary: '合并说明' }, { event_id: 'event:lost', at: iso(NOW), kind: 'decision', object_refs: ['goal:demo-spring', 'goal:nowhere'], summary: '指向缺失对象' }));
  const mine = await face(ME, a), fin = await face(FIN, a);
  assert.deepEqual([mine, fin].map(v => v.get('task:demo-sizeguide').edges.map(e => e.to)), [['group:care'], ['group:care', CASH]]);
  assert.deepEqual([mine, fin].map(v => v.events.some(e => e.event_id === 'event:both')), [false, true]);
  assert.deepEqual(mine.events.find(e => e.event_id === 'event:lost').object_refs, ['goal:demo-spring']);
  const answer = runQuery({ question: '合并说明' }, await ai(FIN, a), NOW);
  assert.deepEqual([answer.citations.map(c => c.event_id), answer.visibility.markings], [['event:both'], ['demo-finance']], 'an event needs the markings of every object it names');
});
test('visibility: answers can be built from an AI view only', async () => {
  const v = await face();
  for (const f of [() => runQuery({ question: 'x' }, v, NOW), () => runBriefing({}, v, NOW), () => runCompare({ groups: ['a', 'b'] }, v, NOW)]) assert.throws(f, /AI view/);
});

// ---- the object set
test('object set: one field outside the whitelist rejects the record whole; closed sets read as unknown', async () => {
  const gone = async edit => { const g = await openGateway(edited(edit)); return [g.view(ME).get('group:studio'), g.view(ME).get('task:demo-photos')].map(x => x === null); };
  assert.deepEqual(await gone((s, g, at) => { at('group:studio').display_name = '设计组'; }), [true, false], 'a group carries no name');
  for (const edit of [o => { o.summary = 'x'; }, o => { o.due_at = iso(NOW); }, o => { o.edges.push({ rel: 'knows', to: 'goal:demo-spring' }); }, o => { o.state = 'awaiting_chairman'; }, o => { o.gate = 'payment_click'; }, o => { o.keywords = ['见 case:demo-1']; }, o => { o.last_activity_at = 'Friday'; }, o => { o.last_activity_at = '2027-02-30T00:00:00Z'; }, o => { o.edges.push({ rel: 'blocks', to: 'nowhere' }); }, o => { delete o.edges; }, o => { o.type = 'decision'; }]) assert.deepEqual(await gone((s, g, at) => edit(at('task:demo-photos'))), [false, true], String(edit));
  const g = await openGateway(edited((s, g, at) => { at('task:demo-photos').state = 'pending'; at('goal:demo-spring').summary = 'x'; }));
  assert.deepEqual([g.view(ME).get('task:demo-photos').state, g.source.dropped.objects, g.source.validated_by], ['unknown', 1, 'built_in']);
});
test('object set: the supplied validator runs first and its refusals hold; a refused case is not counted', async () => {
  const validateSet = s => ({ ...s, objects: s.objects.slice(1), case_line: [], rejected: [{ section: 'objects', index: 0 }, { section: 'case_line', index: 0 }, { section: 'events', index: 4 }] });
  const g = await openGateway(demo, { validateSet });
  assert.deepEqual([g.view(ME).get('group:studio'), g.view(ME).getCase(CASE), g.source.dropped, g.source.validated_by], [null, null, { objects: 1, events: 0, threads: 0 }, 'object_layer']);
  await assert.rejects(openGateway(demo, { validateSet: () => { throw new TypeError('no'); } }), code('BAD_SOURCE'));
});

// ---- case lines
test('case line: nothing of it reaches any AI answer, not even its ref or a count', async () => {
  const gw = (await openGateway(demo)).aiView(FIN);
  assert.deepEqual([gw.getCase(CASE), gw.get(CASE), gw.caseEvents], [null, null, []]);
  for (const question of ['case:demo-1', '虚构案件一']) { const r = runQuery({ question }, gw, NOW); assert.equal(r.answer, '无据', question); assertNoCase(r, gw); }
  for (const r of [runBriefing({}, gw, NOW), runCompare({ groups: ['group:studio', 'group:supply'] }, gw, NOW)]) {
    assert.doesNotMatch(JSON.stringify(r), /case|案件/i);
    assertNoCase(r, gw);
  }
  for (const bad of [{ object_refs: [CASE] }, { deep: [{ object_ref: CASE }] }, { text: '见 CASE:demo-1' }, { event_id: 'event:demo-5' }]) assert.throws(() => assertNoCase(bad, gw), code('CASE_IN_AI'));
});
test('case line: the object face gives exactly four fields and bare state changes, and no action', async t => {
  const g = await openGateway(demo), q = openActions({ dir: tmp(t), now: () => NOW }), out = q.openObject(g.view(ME), CASE, true);
  assert.deepEqual(out.object, { ref: CASE, display_name: '虚构案件一', state: 'active', last_activity_at: '2027-01-01T10:00:00Z' });
  assert.deepEqual(out.timeline, [{ event_id: 'event:demo-5', at: '2027-01-01T10:00:00Z', kind: 'state_change', object_refs: [CASE] }]);
  assert.deepEqual([out.actions_status, out.actions, out.thread], ['case_line_excluded', [], []]);
  assertCaseSafe(out);
  for (const bad of [{ ref: CASE, summary: 'x' }, { object_ref: CASE, state: 'active' }, { object_refs: [CASE], kind: 'state_change', summary: 'x' }, { object_refs: [CASE], kind: 'decision' }, { object_refs: [CASE, 'task:x'], kind: 'state_change' }, { target: CASE }]) assert.throws(() => assertCaseSafe({ items: [bad] }), code('CASE_FILTER'), JSON.stringify(bad));
});
test('case line: an over-filled case, event or mention is refused whole and not counted', async () => {
  const g = await openGateway(edited((s, x, at) => {
    s.case_line.push({ ref: 'case:demo-2', display_name: '虚构案件二', state: 'active', court: 'CANARY' });
    s.events.push({ event_id: 'event:c1', at: iso(NOW), kind: 'state_change', object_refs: [CASE], summary: 'CANARY' }, { event_id: 'event:c2', at: iso(NOW), kind: 'reply', object_refs: [CASE] }, { event_id: 'event:c3', at: iso(NOW), kind: 'state_change', object_refs: [CASE, 'goal:demo-spring'] }, { event_id: 'event:c4', at: iso(NOW), kind: 'reply', object_refs: ['goal:demo-spring'], summary: '依 case:demo-2 CANARY' });
    at('task:demo-photos').display_name = 'case:demo-2 CANARY';
    s.objects.push({ ...at('goal:demo-spring'), id: 'case:demo-3' });
  })), v = g.view(ME);
  assert.deepEqual([v.getCase('case:demo-2'), v.get('case:demo-3'), v.getCase('case:demo-3'), v.caseEvents.length, v.get('task:demo-photos')], [null, null, null, 1, null]);
  assert.doesNotMatch(JSON.stringify([v.objects, v.events]), /CANARY|case:/);
  assert.deepEqual(g.source.dropped, { objects: 0, events: 0, threads: 0 });
});
test('case line: its event is closed too, in every spelling; ordinary text with the word is not', async () => {
  const say = async text => { const g = await openGateway(edited((s, x, at) => { at('task:demo-photos').display_name = text; })); return [g.view(ME).get('task:demo-photos') === null, g.source.dropped.objects]; };
  for (const text of ['见 event:demo-5。', 'See event:demo-5.', 'EVENT：demo-5', 'ev\u200bent:demo-5', 'ca\u00adse:demo-9', 'use case:login']) assert.deepEqual(await say(text), [true, 0], text);
  for (const text of ['见 event:demo-4', 'event:demo-55', 'edge case: x', 'showcase:x']) assert.deepEqual(await say(text), [false, 0], text);
  const g = await openGateway(edited(s => { s.case_line.push({ ref: 'CASE-7', display_name: 'x', state: 'active' }); s.events.push({ event_id: 'event:hop', at: iso(NOW), kind: 'reply', object_refs: ['goal:demo-spring'], summary: '承 event:demo-5' }, { event_id: 'event:hop2', at: iso(NOW), kind: 'reply', object_refs: ['goal:demo-spring'], summary: '承 case-7' }); }));
  assert.deepEqual([g.view(ME).events.filter(e => e.event_id.startsWith('event:hop')), g.source.dropped.events], [[], 0]);
});
test('case line: markings still apply to it', async () => {
  const marked = edited((s, g) => { g.objects[CASE] = { markings: ['m'] }; });
  assert.deepEqual([(await face(ME, marked)).getCase(CASE), (await face(ME, marked)).caseEvents], [null, []]);
  assert.ok((await face({ ...ME, markings: ['m'] }, marked)).getCase(CASE));
});

// ---- briefing, compare, freshness
test('briefing: the four contract classes in index form; every number comes from a cited node', async () => {
  const gw = await ai(), r = verifyCitations(runBriefing({}, gw, NOW), gw);
  assert.deepEqual(r.anomalies.map(a => [a.class, a.items]), [
    ['awaiting_chairman', [{ object_ref: 'tracked_item:demo-kiln', since: '2027-01-01T06:00:00Z', age_hours: 24 }]],
    ['overdue', [{ object_ref: 'deliverable:demo-hinges', since: '2027-01-01T06:00:00Z', age_hours: 24 }]],
    ['errored', [{ object_ref: 'goal:demo-supplier', since: '2027-01-01T04:30:00Z', age_hours: 25.5 }]],
    ['stalled', [{ object_ref: 'task:demo-photos', since: '2026-12-17T06:00:00Z', age_hours: 384 }]]
  ]);
  assert.equal(r.fleet.text, '舰队共 3 组：活跃 2、空闲 0、受阻 1、离线 0、未知 0');
  assert.deepEqual(r.domains.map(d => d.text), ['group:care：共 4 件，推进中 1、受阻 0、待决 2、已结 1、未知 0', 'group:studio：共 2 件，推进中 1、受阻 1、待决 0、已结 0、未知 0', 'group:supply：共 2 件，推进中 1、受阻 0、待决 1、已结 0、未知 0']);
  walk(r, n => { if (n.numbers) assert.deepEqual(n.text.match(/\d+(\.\d+)?/g) || [], n.numbers.map(x => String(x.value))); });
});
test('briefing: no fleet reading is 无据, not zero', async () => {
  const r = runBriefing({}, await ai(ME, edited(s => { s.objects = s.objects.filter(o => o.type !== 'group'); })), NOW);
  assert.equal(r.fleet.status, '无据');
});
test('compare: one definition per row, missing cells are named and hold null', async () => {
  const gw = await ai(), r = verifyCitations(runCompare({ groups: ['group:studio', 'group:supply', 'group:care', 'group:ghost'] }, gw, NOW), gw);
  const row = m => r.rows.find(x => x.metric === m).cells;
  assert.deepEqual(row('closed_7d').map(c => [c.value, c.status, c.reason]), [[6, 'ok', undefined], [null, '缺失', 'different_basis'], [null, '缺失', 'not_reported'], [null, '缺失', 'not_reported']]);
  assert.deepEqual(row('cf_max').map(c => c.value), [0, 3, null, null]);
  assert.deepEqual(row('reported_tasks_done').map(c => [c.value, c.reason]), [[4, undefined], [null, 'not_reported'], [null, 'not_reported'], [null, 'not_reported']]);
  assert.deepEqual(row('oldest_pending_hours').map(c => [c.value, c.status, c.skipped]), [[null, '缺失', undefined], [120, 'ok', 0], [24, 'partial', 1], [null, '缺失', undefined]]);
  assert.deepEqual(row('stalled_count').map(c => c.value), [1, 0, 0, null]);
  assert.deepEqual(row('object_count').map(c => c.value), [2, 2, 4, null]);
  assert.equal(r.rows.length, Object.keys(METRICS).length);
  assert.throws(() => runCompare({ groups: ['group:a', 'group:b'], metrics: ['toString'] }, gw, NOW), code('UNKNOWN_METRIC'));
  assert.throws(() => runCompare({ groups: ['group:a'] }, gw, NOW), code('BAD_INPUT'));
  assert.throws(() => runCompare({ groups: ['group:a', 'group:b'], fill: 0 }, gw, NOW), code('UNKNOWN_FIELD'));
  for (const g of ['studio', 'task:x', CASE]) assert.throws(() => runCompare({ groups: ['group:studio', g] }, gw, NOW), code('BAD_INPUT'), g);
});
test('freshness: contract limits by default, the segment may state its own, age counts from source_read_at', async () => {
  const at = async (s, ms) => Object.fromEntries(Object.entries(freshness((await openGateway(edited((x, g) => { g.segments = s; }))).source.segments, NOW + ms)).map(([k, v]) => [k, v.status]));
  assert.deepEqual(await at(undefined, 3600e3), { fleet: 'fresh', tracked: 'fresh', directory: 'fresh' });
  assert.deepEqual(await at(undefined, 3601e3), { fleet: 'stale', tracked: 'fresh', directory: 'fresh' });
  assert.deepEqual(await at(undefined, 21601e3), { fleet: 'stale', tracked: 'stale', directory: 'fresh' });
  assert.deepEqual(await at(undefined, 86401e3), { fleet: 'stale', tracked: 'stale', directory: 'stale' });
  assert.deepEqual(await at({ fleet: { max_age_seconds: 9999 }, tracked: { source_read_at: 'bad' }, directory: { source_read_at: iso(NOW + 5 * H) } }, 3601e3), { fleet: 'fresh', tracked: 'unknown', directory: 'unknown' });
});

// ---- criteria
/* A view of one object with its signals. */
const one = (o = {}, sig = {}, events = []) => { const x = { id: (o.type || 'task') + ':t', type: 'task', state: 'in_progress', edges: [], as_of: iso(NOW), ...o }; return { objects: [x], events, signalsOf: () => sig, get: () => x }; };
const ev = (rule, view) => evaluateRule({ rule_id: 'r', subscriber: 's', ...rule }, view, NOW);
const hits = (criterion, o, sig, rule) => ev({ criterion, ...rule }, one(o, sig)).hits.length;
const ago = h => iso(NOW - h * H);
test('stalled: over 72 h with a rhythm, over 14 days without', () => {
  assert.deepEqual([72, 72.1].map(h => hits('stalled', {}, { rhythmic: true, last_success_at: ago(h) })), [0, 1]);
  assert.deepEqual([336, 336.1].map(h => hits('stalled', { last_activity_at: ago(h) })), [0, 1]);
  assert.deepEqual([{ state: 'done' }, { state: 'awaiting_chairman' }, { type: 'person', state: 'away' }, { type: 'goal', state: 'achieved' }, { type: 'deliverable', state: 'rejected' }].map(o => hits('stalled', { ...o, last_activity_at: ago(999) })), [0, 0, 0, 0, 1]);
  assert.equal(ev({ criterion: 'stalled' }, one({ last_activity_at: ago(1) }, { rhythmic: true })).not_evaluable[0].reason, 'no_time', 'activity is not success');
});
test('errored: failed last_status, or CF from 1; without a signal it cannot be judged', () => {
  assert.deepEqual([{ last_status: 'failed' }, { cf: 1 }].map(x => hits('errored', {}, x)), [1, 1]);
  assert.deepEqual([hits('errored', {}, { last_status: 'ok' }), hits('errored', {}, { cf: 0 }), hits('errored', { state: 'done' }, { last_status: 'failed' })], [0, 0, 0]);
  assert.equal(ev({ criterion: 'errored' }, one()).not_evaluable[0].reason, 'no_cf');
  assert.equal(ev({ criterion: 'errored' }, one({}, { cf: '5' })).not_evaluable[0].reason, 'bad_cf');
});
test('overdue: past due_at or past an open period; awaiting_chairman: only the two gates', () => {
  assert.deepEqual([NOW - 1, NOW, NOW + 1].map(t => hits('overdue', { type: 'goal', state: 'active', due_at: iso(t) })), [1, 0, 0]);
  assert.deepEqual([hits('overdue', {}, { due_at: ago(1) }), hits('overdue', {}, { period_ends_at: ago(1) }), hits('overdue', { state: 'cancelled' }, { due_at: ago(1) })], [1, 1, 0]);
  const wait = (gate, state = 'awaiting_chairman') => hits('awaiting_chairman', { state, gate }, { waiting_since: ago(1) });
  assert.deepEqual([wait('payment_click'), wait('physical_gate'), wait('opinion'), wait(undefined), wait('payment_click', 'blocked')], [1, 1, 0, 0, 0]);
});
test('waiting since: the signal, else the latest past state change of that object, else not judged', () => {
  const change = (h, over) => ({ event_id: 'event:' + h, kind: 'state_change', object_refs: ['task:t'], at: ago(h), ...over }), o = { state: 'awaiting_chairman', gate: 'payment_click' };
  const events = [change(30), change(5), change(-2), change(1, { kind: 'reply' }), change(2, { object_refs: ['task:other'] })];
  assert.deepEqual(anomalyIndex('awaiting_chairman', one(o, {}, events), NOW).entries, [{ object_ref: 'task:t', since: ago(5), age_hours: 5 }]);
  assert.equal(anomalyIndex('awaiting_chairman', one(o, { waiting_since: ago(9) }, events), NOW).entries[0].age_hours, 9);
  assert.equal(anomalyIndex('awaiting_chairman', one(o), NOW).not_evaluable[0].reason, 'no_time');
});
test('alert criteria: CF from 2, pending age only with a stated threshold, narrowing by type and event', () => {
  assert.deepEqual([1, 2, 3].map(cf => hits('cf_at_least', {}, { cf })), [0, 1, 1]);
  assert.deepEqual([10, 11].map(h => hits('pending_over_age', { type: 'deliverable', state: 'in_review' }, { waiting_since: ago(h) }, { threshold: 10 })), [0, 1]);
  const e = { event_id: 'event:e', kind: 'reply', object_refs: ['task:t'], at: ago(1) }, cf = { cf: 4 }, rule = { criterion: 'cf_at_least', event_kinds: ['reply'] };
  assert.equal(ev({ criterion: 'cf_at_least', object_types: ['goal'] }, one({}, cf)).hits.length, 0);
  assert.equal(ev(rule, one({}, cf, [e])).hits[0].event_id, 'event:e');
  assert.equal(ev(rule, one({}, cf, [{ ...e, at: ago(-1) }])).hits.length, 0);
  assert.equal(ev({ criterion: 'cf_at_least', enabled: false }, one({}, cf)).hits.length, 0);
  for (const bad of [{ criterion: 'constructor' }, { criterion: 'pending_over_age' }, { criterion: 'errored', threshold: 2 }, { criterion: 'cf_at_least', threshold: 0 }, { criterion: 'cf_at_least', threshold: 1.5 }, { criterion: 'cf_at_least', event_kinds: [] }, { criterion: 'cf_at_least', object_types: ['fleet_unit'] }, { criterion: 'cf_at_least', event_kinds: ['check_failed'] }]) assert.throws(() => validateRule({ rule_id: 'r', subscriber: 's', ...bad }), code('BAD_RULE'), JSON.stringify(bad));
});
test('anomaly index: an entry that does not agree with itself is reported, not produced', async () => {
  const gw = await ai(ME, edited((s, g) => { delete g.objects['goal:demo-supplier'].errored_since; }));
  const r = anomalyIndex('errored', gw, NOW);
  assert.deepEqual([r.entries, r.discrepancies], [[], [{ object_ref: 'goal:demo-supplier', reason: 'since_no_time' }]]);
  const a = runBriefing({}, gw, NOW).anomalies[2];
  assert.deepEqual([a.status, a.numbers.map(n => n.value)], ['discrepancy', [0, 2, 1]]);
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
const SPRING = 'goal:demo-spring', HINGES = 'deliverable:demo-hinges', SUPPLIER = 'goal:demo-supplier';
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
  assert.deepEqual(d.simulation.would_deliver.to, ['group:studio']);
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
  assert.deepEqual(await on('goal:demo-rental'), ['annotate', 'question', 'instruct', 'approve', 'reject', 'dispatch', 'nudge']);
  for (const ref of ['group:supply', 'person:demo-lin']) assert.deepEqual(await on(ref), ['annotate', 'question', 'instruct'], ref);
  assert.deepEqual(await on('task:demo-parcels'), ['annotate', 'question']);
  assert.deepEqual(await on('task:demo-deposit', FIN), ['annotate', 'question', 'reject', 'nudge'], 'a payment gate is not moved from here');
  assert.deepEqual(await on('tracked_item:demo-kiln'), ['annotate', 'question', 'instruct', 'reject', 'nudge'], 'nor is a physical act approved into having happened');
  assert.deepEqual(actionsFor(await face(), CASE), { status: 'case_line_excluded', actions: [] });
});
test('actions: every state effect starts where the action may be submitted and ends in a state of that type', () => {
  for (const [kind, d] of Object.entries(CATALOG)) {
    for (const [type, states] of Object.entries(d.states)) for (const x of states) assert.ok(M.STATES[type].includes(x), kind + ' ' + type + ' ' + x);
    for (const [type, map] of Object.entries(d.state_effect)) for (const [from, to] of Object.entries(map)) assert.ok(d.states[type].includes(from) && M.STATES[type].includes(to) && to !== 'unknown', kind + ' ' + from + '>' + to);
    assert.ok(!Object.values(d.states).flat().includes('unknown') || ['annotate', 'question'].includes(kind), kind);
  }
});
test('actions: without a group there is no recipient, and the text says so', async t => {
  const { q } = await setup(t), a = q.propose(req({ kind: 'annotate', target: CASH }), { principal: FIN.id, face: 'actions' }, await face(FIN));
  assert.deepEqual(a.content.route.to, []);
  assert.match(a.content.rendered, /送达：未定（对象未归组）/);
  assert.deepEqual(q.propose(req({ kind: 'annotate', target: 'person:demo-lin' }), BY, await face()).content.route.to, ['group:studio'], 'belongs_to names the group too');
});
test('actions: closed catalogue, typed payload, no payment, no case-line target, key and expiry required', async t => {
  const { q, v } = await setup(t);
  assert.throws(() => { CATALOG.pay = {}; }, TypeError);
  for (const bad of [{ pay: { label: 'x', effect: 'x', params: {}, target_types: [] } }, { x: { label: 'x', effect: 'x', params: { amount: {} }, target_types: [] } }]) assert.throws(() => assertNoPayment(bad), /payment/);
  const bad = [[{ kind: 'pay' }, 'NOT_IN_CATALOG'], [{ kind: 'constructor' }, 'NOT_IN_CATALOG'], [{ command: 'rm' }, 'UNKNOWN_FIELD'], [{ live: true }, 'UNKNOWN_FIELD'], [{ initiator: 'chairman' }, 'UNKNOWN_FIELD'],
    [{ payload: { body: 'x', amount: 5 } }, 'UNKNOWN_FIELD'], [{ payload: {} }, 'BAD_PAYLOAD'], [{ payload: { body: ' ' } }, 'BAD_PAYLOAD'], [{ payload: { body: 'x', due_at: 'Friday' } }, 'BAD_PAYLOAD'], [{ kind: 'nudge', payload: { reason: 'toString' } }, 'BAD_PAYLOAD'],
    [{ target: CASE }, 'CASE_TARGET'], [{ target: 'Case:demo-1' }, 'CASE_TARGET'], [{ target: { type: 'goal', id: 'demo-spring' } }, 'BAD_INPUT'], [{ target: 'event:demo-1' }, 'BAD_INPUT'], [{ payload: { body: '参照 case：demo-1 办理' } }, 'CASE_REFERENCE'], [{ payload: { body: '参照 event:demo-5 办理' } }, 'CASE_REFERENCE'], [{ target: 'goal:none' }, 'NO_TARGET'], [{ target: CASH }, 'NO_TARGET'], [{ kind: 'approve', payload: {} }, 'CONDITION'], [{ kind: 'dispatch', target: HINGES, payload: { assignee_group: 'group:care', brief: 'b' } }, 'CONDITION'], [{ kind: 'dispatch', payload: { assignee_group: 'group:ghost', brief: 'b' } }, 'BAD_PAYLOAD'], [{ kind: 'dispatch', payload: { assignee_group: 'person:demo-lin', brief: 'b' } }, 'BAD_PAYLOAD'],
    [{ idempotency_key: undefined }, 'BAD_INPUT'], [{ idempotency_key: 'case:demo-1' }, 'BAD_INPUT'], [{ expires_at: undefined }, 'BAD_INPUT'], [{ expires_at: iso(NOW) }, 'BAD_INPUT'], [{ expires_at: '2027-02-01' }, 'BAD_INPUT']];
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
  const last = (await open(SPRING)).timeline.filter(e => e.audit && e.audit.action === 'instruct.expired');
  assert.deepEqual([last.length, last[0].audit.actor, last[0].audit.label, last[0].audit.reason], [2, 'helm-server', '指令：已过期作废', 'EXPIRED']);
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
  assert.throws(() => applyRecord(null, { ...same, target: { type: 'goal', id: 'x' }, at: iso(NOW), event: 'proposed', initiator: BY, from: null, to: 'proposed', sent: null }), /not an object id/);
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
  const b = q.propose(req({ kind: 'approve', target: HINGES, payload: {} }), BY, v), moved = await face(ME, edited((s, g, at) => { at(HINGES).state = 'draft'; }));
  const c = q.propose(req({ kind: 'annotate' }), BY, v), blocked = await face(ME, edited((s, g, at) => { at(SPRING).state = 'paused'; }));
  assert.throws(() => q.dryRun(c.action_id, { content_hash: c.content_hash }, BY, blocked), code('OBJECT_CHANGED'), 'also where the action would still be allowed');
  assert.match(b.content.rendered, /不构成任何付款授权/);
  assert.throws(() => q.dryRun(b.action_id, { content_hash: b.content_hash }, BY, moved), code('OBJECT_CHANGED'));
  assert.equal(q.audit.verify().ok, true);
});
test('actions: an action on an object the caller cannot see does not exist for them, nor after it turned into a case', async t => {
  const { q, v } = await setup(t), fin = await face(FIN), a = q.propose(req({ target: CASH }), { principal: FIN.id, face: 'actions' }, fin);
  for (const f of [() => q.dryRun(a.action_id, { content_hash: a.content_hash }, BY, v), () => q.revoke(a.action_id, BY, v), () => q.arm(a.action_id, BY, v), () => q.receipt(a.action_id, v)]) assert.throws(f, code('NO_ACTION'));
  assert.equal(q.audit.verify().records, 1);
  const b = q.propose(req(), BY, v), later = await face(ME, edited(s => { s.objects = s.objects.filter(o => o.id !== SPRING); s.case_line.push({ ref: 'case:demo-spring', display_name: 'x', state: 'active' }); }));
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
test('thread: what was said, run and receipted is on the object, read out of the audit log alone; no words leave', async t => {
  const { dir, q, v, run, open } = await setup(t), a = q.propose(req({ kind: 'approve', target: HINGES, payload: { body: '按二百件办' } }), BY, v);
  let o = await open(HINGES);
  assert.deepEqual(o.thread, [{ thread_id: 'thread:' + a.action_id, object_ref: HINGES, author: 'demo-user', kind: 'approve', created_at: iso(NOW), status: 'unknown', receipt_ref: null, action_status: 'proposed', receipt_url: null, content_hash: a.content_hash }]);
  run(a); assert.throws(() => q.arm(a.action_id, BY, v));
  o = await open(HINGES);
  assert.deepEqual([o.thread[0].action_status, o.thread[0].receipt_url], ['simulated', '/api/actions/' + a.action_id + '/receipt']);
  const log = o.timeline.filter(e => e.audit);
  assert.deepEqual(log.map(e => [e.event_id, e.kind, e.audit.action, e.audit.seq]), [['event:thread-' + a.action_id, 'communication', 'approve.proposed', 1], ['event:audit-2', 'communication', 'approve.dry_run', 2], ['event:audit-3', 'communication', 'approve.refused', 3]]);
  assert.ok(log.every(e => !('summary' in e)) && !JSON.stringify(o).includes('二百'));
  assert.deepEqual([o.object.state, o.simulated_state], ['in_review', { state: 'delivered', applied: false, action_id: a.action_id }], 'the real state is untouched');
  const r = q.receipt(a.action_id, v), line = q.audit.entries()[1];
  assert.deepEqual([r.delivered, r.sent, r.state_change, r.audit], [false, 'simulated', { state_from: 'in_review', state_to: 'delivered', applied: false }, { seq: 2, hash: line.hash }]);
  q.revoke(a.action_id, BY, v);
  o = await open(HINGES);
  assert.deepEqual([o.thread[0].action_status, o.simulated_state], ['revoked', null]);
  const f = path.join(dir, 'content', a.action_id + '.json');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replaceAll('二百', '二千'));
  assert.equal((await open(HINGES)).thread[0].action_status, 'content_changed');
});
test('thread: communications join the event stream without words, inherit markings, and never belong to a case', async t => {
  const { q } = await setup(t), a = q.propose(req({ kind: 'annotate', target: CASH, payload: { body: '霜降储备备注' } }), { principal: FIN.id, face: 'actions' }, await face(FIN));
  const g = await openGateway(demo, { communications: q.communications() }), ask = (who, question) => runQuery({ question }, g.aiView(who), NOW);
  assert.equal(ask(FIN, '霜降储备备注').answer, '无据', 'the words are nowhere to be found');
  const r = verifyCitations(ask(FIN, '六个月运营现金的沟通'), g.aiView(FIN));
  assert.ok(r.citations.some(c => c.event_id === 'event:thread-' + a.action_id && c.object_refs[0] === CASH));
  assert.deepEqual(ask(FIN, '六个月运营现金').citations.map(c => c.kind), ['object', 'event'], 'the object comes before talk about it');
  assert.deepEqual(r.visibility.markings, ['demo-finance']);
  assert.deepEqual(Object.keys(g.view(FIN).events.find(e => e.event_id === 'event:thread-' + a.action_id)), ['event_id', 'at', 'kind', 'object_refs']);
  assert.ok(!g.view(ME).events.some(e => e.object_refs.includes(CASH)));
  const became = await openGateway(edited(s => { s.objects = s.objects.filter(o => o.id !== CASH); }), { communications: q.communications() });
  assert.equal(q.openObject(became.view(FIN), CASH, true), null);
});
test('thread: a source communication loses its words and cannot take a log event\'s id; source threads show without body', async t => {
  const { q, v } = await setup(t), a = q.propose(req(), BY, v), id = 'event:thread-' + a.action_id;
  const rec = (k, over) => ({ thread_id: 'thread:' + k, object_ref: SPRING, author: 'x', kind: 'question', body: 'WORDS', created_at: iso(NOW), status: 'received', receipt_ref: 'r1', ...over });
  const g = await openGateway(edited(s => { s.events.push({ event_id: id, at: iso(NOW), kind: 'decision', object_refs: [SPRING], summary: 'forged' }, { event_id: 'event:talk', at: iso(NOW), kind: 'communication', object_refs: [SPRING], summary: 'WORDS' }); s.threads = [rec('s1'), rec('s2', { kind: 'pay' }), rec('s3', { body: 'case:demo-1' })]; }), { communications: q.communications() });
  const o = q.openObject(g.view(ME), SPRING, true);
  assert.doesNotMatch(JSON.stringify(o), /forged|WORDS/);
  assert.deepEqual([g.source.dropped, o.timeline.filter(e => e.event_id === id).length, o.timeline.some(e => e.event_id === 'event:talk'), o.timeline.some(e => e.event_id === 'event:thread-s1')], [{ objects: 0, events: 1, threads: 1 }, 1, true, true]);
  assert.ok(!o.thread.some(x => x.thread_id === 'thread:s3'), 'a thread that names a case is refused whole');
  assert.deepEqual(o.thread.find(x => x.thread_id === 'thread:s1'), { thread_id: 'thread:s1', object_ref: SPRING, author: 'x', kind: 'question', created_at: iso(NOW), status: 'received', receipt_ref: 'r1' });
});

// ---- subscriptions and inbox
test('inbox: search_feed starts silent and then reports new matches only', async () => {
  const sub = { subscription_id: 's', subscriber: ME.id, type: 'search_feed', spec: { question: '玻璃供应商' } }, run = async (a, st, who = ME) => { const g = await openGateway(a); return evaluateSubscription(sub, { view: g.view(who), aiView: g.aiView(who) }, NOW, st); };
  const first = await run(demo, null);
  assert.deepEqual(first.found, []);
  const more = edited(s => { s.events.push({ event_id: 'event:new-1', kind: 'reply', object_refs: [SUPPLIER], at: iso(NOW), summary: '玻璃供应商复测通过' }, { event_id: 'event:new-2', kind: 'communication', object_refs: [SUPPLIER], at: iso(NOW) }); s.case_line.push({ ref: 'case:c9', display_name: '玻璃供应商', state: 'active' }); });
  const second = await run(more, first.state);
  assert.deepEqual(second.found, [{ object_ref: SUPPLIER, reason: 'new_match', event_id: 'event:new-1' }]);
  assert.deepEqual((await run(more, second.state)).found, []);
});
test('inbox: object_watch reports changes and events, sharing only what is for me, rule_alert each new hit', async () => {
  const run = async (type, spec, a, st) => { const g = await openGateway(a); return evaluateSubscription({ subscription_id: 's', subscriber: ME.id, type, spec }, { view: g.view(ME), aiView: g.aiView(ME), person: ME.person_ref }, NOW, st); };
  const w0 = await run('object_watch', { object_ref: SPRING }, demo, null), state = v => edited((s, g, at) => { at(SPRING).state = v; });
  assert.deepEqual((await run('object_watch', { object_ref: SPRING }, edited(s => { s.generated_at = iso(NOW + H); }), w0.state)).found, [], 'a later reading of the same object is no change');
  assert.deepEqual(w0.found, []);
  const w1 = await run('object_watch', { object_ref: SPRING }, state('paused'), w0.state), w2 = await run('object_watch', { object_ref: SPRING }, demo, w1.state);
  assert.deepEqual([w1, w2].map(w => w.found.map(f => f.reason)), [['object_changed'], ['object_changed']], 'a change back is a change');
  const s0 = await run('sharing', {}, demo, null), un = edited((s, g, at) => { at('task:demo-photos').edges.pop(); }), s1 = await run('sharing', {}, un, s0.state);
  assert.deepEqual([s0.found, (await run('sharing', {}, demo, s0.state)).found, s1.found, (await run('sharing', {}, demo, s1.state)).found.length], [[{ object_ref: 'task:demo-photos', reason: 'assigned', event_id: null }], [], [], 1], 'belongs_to a person is not assigned');
  const ref = edited((s, g, at) => { at('task:demo-parcels').edges.push({ rel: 'references', to: ME.person_ref }); });
  assert.equal((await run('sharing', {}, ref, s0.state)).found.length, 0, 'to be mentioned is not to be assigned');
  const cf = k => edited((s, g) => { g.objects[SUPPLIER].cf = k; }), rule = { criterion: 'cf_at_least' };
  const r1 = await run('rule_alert', rule, cf(3), null), r2 = await run('rule_alert', rule, cf(4), r1.state), r3 = await run('rule_alert', rule, cf(0), r2.state), r4 = await run('rule_alert', rule, cf(2), r3.state);
  assert.deepEqual([r1, r2, r3, r4].map(r => r.found.length), [1, 0, 0, 1]);
});
test('inbox: a watcher hears of what others do on the object, not of their own actions', async t => {
  const { q, v } = await setup(t), watch = async (who, st) => { const g = await openGateway(demo, { communications: q.communications() }); return evaluateSubscription({ subscription_id: 's', subscriber: who.id, type: 'object_watch', spec: { object_ref: SPRING } }, { view: g.view(who), aiView: g.aiView(who) }, NOW, st); };
  const [a, b] = [await watch(ME, null), await watch(FIN, null)];
  q.propose(req(), BY, v);
  assert.deepEqual([(await watch(ME, a.state)).found.length, (await watch(FIN, b.state)).found.length], [0, 1]);
});
test('inbox: kept until archived, by channel, private to its owner, text read with current permissions', async t => {
  const dir = tmp(t), g = await openGateway(demo), views = who => ({ view: g.view(who), aiView: g.aiView(who) });
  let box = openInbox({ dir, now: () => NOW });
  for (const [type, spec] of [['geofence', {}], ['toString', {}]]) assert.throws(() => box.subscribe({ type, spec }, ME.id, g.view(ME)), code('BAD_TYPE'));
  for (const ref of [CASE, CASH]) assert.throws(() => box.subscribe({ type: 'object_watch', spec: { object_ref: ref } }, ME.id, g.view(ME)), code('NO_TARGET'));
  box.subscribe({ type: 'rule_alert', spec: { criterion: 'overdue' } }, ME.id, g.view(ME)); box.subscribe({ type: 'sharing' }, ME.id, g.view(ME));
  box.subscribe({ type: 'search_feed', spec: { question: '玻璃' } }, ME.id, g.view(ME));
  assert.deepEqual(box.refresh(ME, views(ME)), { added: 2, skipped: [] });
  assert.equal(box.refresh(ME, views(ME)).added, 0);
  assert.equal(box.refresh({ ...ME, faces: { object: true } }, views(ME)).skipped.length, 1, 'a saved search needs the AI face');
  assert.equal(box.refresh({ ...ME, person_ref: undefined }, views(ME)).skipped.length, 1, 'an assignment needs a person object');
  box = openInbox({ dir, now: () => NOW });
  const c = box.list(ME, g.view(ME)).channels, row = c.rule_alert[0];
  assert.deepEqual([Object.keys(c), c.rule_alert.length, c.sharing.length], [['search_feed', 'object_watch', 'sharing', 'rule_alert'], 1, 1]);
  assert.deepEqual([row.reason, row.open_url, row.actions.includes('approve')], ['overdue', '/api/objects/deliverable%3Ademo-hinges/panel', true]);
  const hidden = (await openGateway(edited((s, g) => { g.objects[HINGES].markings = ['m']; }))).view(ME);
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
  assert.equal((await go('POST', '/api/compare', { body: { groups: ['group:studio', 'group:care'] } })).status, 200);
  assert.equal((await go('POST', '/api/query', { token: null, body: {} })).status, 401);
  assert.equal((await go('POST', '/api/query', { token: 'bad', body: {} })).status, 401);
  const wrong = await go('GET', '/api/query');
  assert.deepEqual([r.ok, wrong.status, wrong.json.ok], [true, 405, false]);
  assert.equal((await go('POST', '/api/query', { body: '{' })).status, 400);
  assert.equal((await go('POST', '/api/query', { body: 'null' })).status, 400);
  assert.equal((await go('POST', '/api/query', { body: 'x'.repeat(70000) })).status, 413);
  for (const url of ['//', '/api/objects', '/api/objects/goal:demo-spring', '/api/objects/goal/demo-spring/panel', '/api/inboxes']) assert.deepEqual(await go('GET', url), { status: 404, json: null }, 'left to the host: ' + url);
  assert.equal((await go('GET', '/api/objects/%E0%A4%A/panel')).status, 400);
});
test('http: each endpoint needs every bit of the faces it reads', async t => {
  const needs = { 'POST /api/query': [['ai', 'object'], { question: '玻璃' }], 'POST /api/briefing': [['ai', 'overview'], {}], 'POST /api/compare': [['ai', 'group'], { groups: ['group:studio', 'group:care'] }], 'POST /api/actions/propose': [['actions', 'object'], req()], 'GET /api/objects/goal:demo-spring/panel': [['object']], 'GET /api/actions/audit': [['actions']], 'GET /api/inbox': [['object']] };
  for (const [k, [faces, body]] of Object.entries(needs)) {
    const [method, url] = k.split(' ');
    assert.equal((await (await serve(t, faces))(method, url, { body })).status, 200, k);
    for (const f of faces) assert.equal((await (await serve(t, P.FACES.filter(x => x !== f)))(method, url, { body })).status, 403, k + ' without ' + f);
  }
  assert.equal((await (await serve(t, null))('POST', '/api/briefing')).status, 401, 'no resolver means no access');
  assert.deepEqual((await (await serve(t, ['object']))('GET', '/api/objects/goal:demo-spring/panel')).json.actions_status, 'no_actions_face');
});
test('http: open, instruct, dry-run, receipt back on the same object; case-line closed throughout', async t => {
  const go = await serve(t, P.FACES), panel = '/api/objects/goal:demo-spring/panel';
  assert.equal((await go('GET', panel)).json.actions.find(a => a.kind === 'instruct').available, true);
  const a = (await go('POST', '/api/actions/propose', { body: req() })).json, at = '/api/actions/' + a.action_id;
  const d = (await go('POST', at + '/dry-run', { body: { content_hash: a.content_hash } })).json;
  const r = (await go('GET', d.receipt_url)).json, o = (await go('GET', panel)).json;
  assert.deepEqual([d.sent, r.delivered, o.thread[0].receipt_url, o.timeline.at(-1).audit.action, o.timeline.at(-1).audit.seq], ['simulated', false, d.receipt_url, 'instruct.dry_run', r.audit.seq]);
  assert.equal((await go('POST', at + '/arm')).status, 403);
  const log = (await go('GET', '/api/actions/audit')).json;
  assert.deepEqual([log.ok, log.chain_ok, log.records, log.withheld], [true, true, 3, 0]);
  const c = (await go('GET', '/api/objects/case:demo-1/panel')).json;
  assert.deepEqual([Object.keys(c.object), c.actions_status, c.actions.length], [M.CASE_FIELDS, 'case_line_excluded', 0]);
  assert.equal((await go('POST', '/api/actions/propose', { body: req({ target: CASE }) })).json.error, 'CASE_TARGET');
  assert.equal((await go('GET', '/api/objects/goal:demo-cash/panel')).status, 404);
  assert.equal((await (await serve(t, P.FACES, ['demo-finance']))('GET', '/api/objects/goal:demo-cash/panel')).status, 200);
});
