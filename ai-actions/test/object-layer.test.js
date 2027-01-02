'use strict';
// Joint test with the object layer: its real model, validator, fixture and routes.
// Run: node --test ai-actions/test/object-layer.test.js
// The object layer is taken from ../../ontology, or from HELM_ONTOLOGY_DIR while it is on another branch.
// Without either, every test here is SKIPPED, which proves nothing about the fit.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const M = require('../object-model');
const P = require('../policy');
const demo = require('../demo-adapter');
const { openGateway } = require('../gateway');
const { openActions } = require('../actions');
const { CATALOG } = require('../actions-catalog');
const { createHandler, tokenPrincipal } = require('../server');

const DIR = path.resolve(process.env.HELM_ONTOLOGY_DIR || path.join(__dirname, '..', '..', 'ontology'));
const found = fs.existsSync(path.join(DIR, 'model.js'));
if (process.env.HELM_ONTOLOGY_DIR && !found) throw new Error('HELM_ONTOLOGY_DIR holds no model.js: ' + DIR);
const opts = found ? {} : { skip: 'object layer not found; set HELM_ONTOLOGY_DIR' };
const its = name => require(path.join(DIR, name));
const ME = { id: 'demo-user', faces: Object.fromEntries(P.FACES.map(f => [f, true])) };
const BY = { principal: ME.id, face: 'actions' };
const tmp = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'helm-joint-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test('model: closed sets and field whitelists equal the object layer\'s', opts, () => {
  const o = its('model.js'), defs = o.SCHEMA.$defs, keys = d => Object.keys(defs[d].properties).sort(), same = (a, b) => assert.deepEqual([...a].sort(), b);
  for (const k of ['TYPES', 'STATES', 'CASE_STATES', 'RELATIONS', 'EVENT_KINDS', 'THREAD_KINDS', 'THREAD_STATES', 'SOURCES', 'CHAIRMAN_GATES', 'COUNT_KEYS']) assert.deepEqual(M[k], o[k], k);
  for (const t of M.TARGET_TYPES) same(M.FIELDS[t], keys(t));
  same(M.EVENT_FIELDS, keys('event_record')); same(M.THREAD_FIELDS, keys('thread_record')); same(M.CASE_FIELDS, keys('case_line'));
});
test('actions: what an object type offers here is within what the object layer offers', opts, () => {
  const { availableActions } = its('validate.js');
  for (const [kind, d] of Object.entries(CATALOG)) if (d.communication) for (const t of d.target_types) assert.ok(availableActions({ type: t, edges: [] }).includes(kind), kind + ' on ' + t);
  assert.deepEqual(availableActions({ ref: 'case:demo-1' }), []);
});
test('validator: this module\'s demo set passes whole, and both readers keep and refuse the same records', opts, async () => {
  const { validateSet } = its('validate.js'), r = validateSet(demo.load());
  assert.deepEqual([r.rejected, r.warnings], [[], []]);
  const edits = [o => o, o => ({ ...o, summary: 'x' }), o => ({ ...o, state: 'pending' }), o => ({ ...o, state: 'awaiting_chairman' }), o => ({ ...o, gate: 'payment_click' }), o => ({ ...o, state: 'awaiting_chairman', gate: 'physical' }), o => ({ ...o, display_name: ' ' }), o => ({ ...o, display_name: 'case:demo-1' }), o => ({ ...o, keywords: 'x' }), ...['见 event:demo-5。', 'EVENT：demo-5', 'event:demo-4', 'event:demo-55', 'ev\u200bent:demo-5', 'ca\u00adse:x', 'use case:login', 'edge case: x', 'showcase:x', 'a.case:x', 'a-case:x'].map(display_name => o => ({ ...o, display_name })), o => ({ ...o, last_activity_at: '2027-01-01' }), o => ({ ...o, last_activity_at: '2027-02-30T00:00:00Z' }), o => ({ ...o, edges: [{ rel: 'knows', to: 'goal:a' }] }), o => ({ ...o, edges: [{ rel: 'blocks', to: 'nowhere' }] }), o => ({ ...o, id: 'goal:x' }), o => ({ ...o, source: 'else' }), ({ edges: _e, ...o }) => o];
  for (const edit of edits) {
    const load = () => { const s = demo.load(), i = s.objects.findIndex(o => o.id === 'task:demo-photos'); s.objects[i] = edit(s.objects[i]); return s; };
    const [a, b] = await Promise.all([undefined, validateSet].map(async v => (await openGateway({ load }, { validateSet: v })).view(ME).get('task:demo-photos')));
    assert.deepEqual(a, b, String(edit) + JSON.stringify(edit(load().objects[0]).display_name));
  }
});
test('object layer fixture: counted, queried and compared through its own validator', opts, async t => {
  const { createDemoAdapter } = its('demo-adapter.js'), { go } = await serve(t, createDemoAdapter());
  const b = (await go('POST', '/api/briefing', {})).json;
  assert.deepEqual([b.source.validated_by, b.source.dropped, b.source_read_at], ['object_layer', { objects: 0, events: 0, threads: 0 }, '2027-01-01T08:00:00Z']);
  assert.equal(b.fleet.text, '舰队共 2 组：活跃 1、空闲 1、受阻 0、离线 0、未知 0');
  assert.deepEqual(b.anomalies.map(a => [a.class, a.items.length, a.numbers[1].value]), [['awaiting_chairman', 0, 1], ['overdue', 0, 0], ['errored', 0, 6], ['stalled', 0, 5]], 'no signals: reported as not judged, not as fine');
  const q = (await go('POST', '/api/query', { question: '灯塔图纸交了吗' })).json;
  assert.deepEqual([q.grounded, q.citations[0].object_ref], [true, 'deliverable:demo-drawing']);
  const c = (await go('POST', '/api/compare', { groups: ['group:demo-north', 'group:demo-south'], metrics: ['object_count', 'reported_tasks_open', 'cf_max'] })).json;
  assert.deepEqual(c.rows.map(r => r.cells.map(x => x.value)), [[2, null], [2, 1], [null, null]]);
  const p = (await go('GET', '/api/objects/task:demo-assemble/panel')).json;
  assert.deepEqual(p.thread.map(x => [x.thread_id, x.status]), [['thread:demo-m1', 'received'], ['thread:demo-m2', 'submitted']]);
  assert.ok(![b, q, c].some(x => M.mentionsCase(x)) && !JSON.stringify(p).includes('Demo 原话'));
});
test('chain on its fixture: open, instruct, dry-run, receipt; each event passes its validator and its read path', opts, async t => {
  const V = its('validate.js'), E = its('events.js'), { createDemoAdapter } = its('demo-adapter.js'), { go, actions } = await serve(t, createDemoAdapter());
  const id = 'task:demo-assemble', before = (await go('GET', '/api/objects/' + id)).json;
  const a = (await go('POST', '/api/actions/propose', { kind: 'instruct', target: id, payload: { body: '先装底座' }, idempotency_key: 'j1', expires_at: '2027-01-02T00:00:00Z' })).json;
  assert.deepEqual(a.content.route.to, ['group:demo-north']);
  const d = (await go('POST', '/api/actions/' + a.action_id + '/dry-run', { content_hash: a.content_hash })).json;
  assert.deepEqual([d.sent, (await go('GET', d.receipt_url)).json.delivered, (await go('POST', '/api/actions/' + a.action_id + '/arm', {})).status], ['simulated', false, 403]);
  const { events } = actions.communications(), set = V.validateSet(await createDemoAdapter().load());
  assert.equal(events.length, 3);
  for (const e of events) assert.deepEqual(V.validateEvent(e), { ok: true, value: e, errors: [], warnings: [] });
  const entry = (await go('GET', '/api/objects/' + id + '/panel')).json.thread.find(x => x.thread_id === 'thread:' + a.action_id);
  const record = { ...Object.fromEntries(M.THREAD_FIELDS.filter(k => k !== 'body').map(k => [k, entry[k]])), body: '先装底座' };
  assert.equal(V.validateThread(record).ok, true);
  assert.deepEqual(E.fromThread(record), events[0], 'one utterance has one event id on both sides');
  const merged = V.validateSet({ ...(await createDemoAdapter().load()), events: [...set.events, ...events] });
  assert.deepEqual([merged.rejected, E.byObject(merged.events, id).filter(e => e.kind === 'communication').length], [[], 3]);
  assert.deepEqual((await go('GET', '/api/objects/' + id)).json, before, 'the object layer still shows the object as it was');
});
test('one host: both lines answer on one port, and the case shows the same four fields and no action on both', opts, async t => {
  const { go } = await serve(t, its('demo-adapter.js').createDemoAdapter()), ref = 'case:demo-c1';
  const [theirs, ours] = [(await go('GET', '/api/objects/' + ref)).json, (await go('GET', '/api/objects/' + ref + '/panel')).json];
  assert.deepEqual([ours.object, ours.actions, ours.actions_status], [theirs.object, theirs.actions, 'case_line_excluded']);
  const x = (await go('POST', '/api/actions/propose', { kind: 'annotate', target: ref, payload: { body: 'x' }, idempotency_key: 'j2', expires_at: '2027-01-02T00:00:00Z' }));
  assert.deepEqual([x.status, x.json.error], [403, 'CASE_TARGET']);
  const [list, panel] = [(await go('GET', '/api/objects/goal:demo-lighthouse')).json.object, (await go('GET', '/api/objects/goal:demo-lighthouse/panel')).json.object];
  assert.deepEqual(panel, list);
});

async function serve(t, adapter) {
  const now = () => Date.parse('2027-01-01T08:30:00Z'), actions = openActions({ dir: tmp(t), now });
  const mine = createHandler({ adapter, now, actions, validateSet: its('validate.js').validateSet, resolvePrincipal: tokenPrincipal('tok', P.FACES) }), theirs = its('routes.js').createHandler({ adapter });
  const s = http.createServer(async (q, r) => { if (!await mine(q, r) && !await theirs(q, r)) { r.writeHead(404); r.end(); } });
  await new Promise(r => s.listen(0, '127.0.0.1', r)); t.after(() => s.close());
  const go = (method, url, body) => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: s.address().port, method, path: url, headers: { Authorization: 'Bearer tok' } }, res => { let b = ''; res.on('data', c => b += c); res.on('end', () => resolve({ status: res.statusCode, json: b ? JSON.parse(b) : null })); });
    r.on('error', reject); r.end(body && JSON.stringify(body));
  });
  return { go, actions };
}
