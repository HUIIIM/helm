// Object layer tests. Run: node --test ontology/ontology.test.js   (Node >= 18, zero dependencies)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const model = require('./model');
const { validateObject, validateEvent, validateCase, validateThread, validateActions, validateSet, awaitingChairman } = require('./validate');
const events = require('./events');
const { buildIndex, search } = require('./search');
const { createRoutes, createHandler } = require('./routes');
const { createDemoAdapter, DEMO_FILE } = require('./demo-adapter');

const demo = () => JSON.parse(fs.readFileSync(DEMO_FILE, 'utf8'));
const obj = (type, over) => Object.assign({ id: type + ':t1', type, state: model.STATES[type][0], source: 'demo', edges: [] }, over);
const caseLine = over => Object.assign({ ref: 'case:t1', display_name: 'Demo', state: 'active', last_activity_at: '2027-01-01T00:00:00Z' }, over);
const ev = (id, at, refs, over) => Object.assign({ event_id: 'event:' + id, at, kind: 'reply', object_refs: refs || [] }, over);
const thread = over => Object.assign({ thread_id: 'thread:t1', object_ref: 'task:t1', author: 'chairman', kind: 'question', body: 'Demo', created_at: '2027-01-01T00:00:00Z', status: 'submitted', receipt_ref: null }, over);
const codes = r => r.errors.map(e => e.code + ' ' + e.path);

/* ---- schema ---- */
test('schema: the JSON copy equals the JS model', () => {
  const file = path.resolve(__dirname, '../docs/contract/ontology.v1.schema.json');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), model.SCHEMA);
});
test('schema: each of the seven types accepts its minimal object', () => {
  assert.equal(model.TYPES.length, 7);
  for (const t of model.TYPES) assert.deepEqual(codes(validateObject(obj(t))), [], t);
});
test('schema: ids depend on type and source key only', () => {
  assert.equal(model.makeId('task', 'T-1'), 'task:T-1');
  assert.equal(model.makeId('task', '工单 一'), model.makeId('task', '工单 一'));
  assert.notEqual(model.makeId('task', '工单 一'), model.makeId('task', '工单 二'));
  assert.equal(validateObject(obj('task', { id: model.makeId('task', '工单 一') })).ok, true);
  assert.throws(() => model.makeId('robot', 'x'), TypeError);
});
test('schema: relation set is closed', () => {
  for (const rel of model.RELATIONS) assert.equal(validateObject(obj('task', { edges: [{ rel, to: 'goal:g' }] })).ok, true, rel);
  assert.deepEqual(codes(validateObject(obj('task', { edges: [{ rel: 'likes', to: 'goal:g' }] }))), ['VALUE_NOT_ALLOWED edges[0].rel']);
});

/* ---- validator ---- */
test('validator: an out-of-set state reads as unknown for every type and for cases', () => {
  for (const t of model.TYPES) {
    for (const state of ['exploded', 'constructor', null, 7]) {
      const r = validateObject(obj(t, { state }));
      assert.equal(r.value.state, 'unknown', t);
      assert.deepEqual(r.warnings, [{ code: 'READ_AS_UNKNOWN', path: 'state' }]);
    }
  }
  assert.equal(validateCase(caseLine({ state: 'exploded' })).value.state, 'unknown');
  assert.deepEqual(codes(validateObject({ id: 'task:x', type: 'task', source: 'demo', edges: [] })), ['FIELD_MISSING state']);
});
test('validator: a group carries state, age and counts only', () => {
  assert.equal(validateObject(obj('group', { age_days: 3, counts: { tasks_open: 2 } })).ok, true);
  for (const [k, v] of [['display_name', 'x'], ['summary', 'x'], ['keywords', ['x']], ['note', 'x'], ['number', 'x']]) {
    const r = validateObject(obj('group', { [k]: v }));
    assert.deepEqual(codes(r), ['FIELD_NOT_ALLOWED ' + k]);
    assert.equal(r.value, null);
  }
  assert.deepEqual(codes(validateObject(obj('group', { counts: { secret_plan: 1 } }))), ['FIELD_NOT_ALLOWED counts.secret_plan']);
  assert.deepEqual(codes(validateObject(obj('group', { counts: { members: 'five' } }))), ['TYPE_MISMATCH counts.members']);
  assert.deepEqual(codes(validateObject(obj('group', { age_days: -1 }))), ['BELOW_MINIMUM age_days']);
});
test('validator: a case line carries the four fields only and is rejected whole', () => {
  assert.equal(validateCase(caseLine()).ok, true);
  for (const k of ['id', 'type', 'source', 'edges', 'summary', 'court', 'constructor']) {
    const r = validateCase(caseLine({ [k]: 'SECRET' }));
    assert.deepEqual(codes(r), ['FIELD_NOT_ALLOWED ' + k]);
    assert.equal(r.value, null);
    assert.ok(!JSON.stringify(r).includes('SECRET'), 'the report must not repeat the value');
  }
  const proto = JSON.parse('{"ref":"case:t1","display_name":"Demo","state":"active","__proto__":{"x":1}}');
  assert.deepEqual(codes(validateCase(proto)), ['FIELD_NOT_ALLOWED __proto__']);
});
test('validator: awaiting_chairman admits only a payment tap or a physical gate', () => {
  assert.deepEqual(model.CHAIRMAN_GATES, ['payment_click', 'physical_gate']);
  for (const type of ['task', 'tracked_item']) {
    for (const gate of ['payment_click', 'physical_gate']) assert.equal(validateObject(obj(type, { state: 'awaiting_chairman', gate })).ok, true);
    assert.deepEqual(codes(validateObject(obj(type, { state: 'awaiting_chairman' }))), ['FIELD_MISSING gate']);
    for (const gate of ['approval', 'review', 'unknown', null]) {
      assert.deepEqual(codes(validateObject(obj(type, { state: 'awaiting_chairman', gate }))), ['VALUE_NOT_ALLOWED gate']);
    }
    assert.deepEqual(codes(validateObject(obj(type, { gate: 'payment_click' }))), ['FIELD_NOT_ALLOWED gate']);
  }
  assert.equal(validateObject(obj('deliverable', { state: 'awaiting_chairman' })).value.state, 'unknown');
  assert.deepEqual(awaitingChairman(validateSet(demo()).objects).map(o => o.id), ['task:demo-pay']);
});
test('validator: malformed records and dates are rejected', () => {
  for (const bad of [null, 'x', [], 3]) assert.equal(validateObject(bad).ok, false);
  assert.deepEqual(codes(validateObject({ type: 'constructor' })), ['TYPE_NOT_ALLOWED type']);
  for (const at of ['2027-01-01', '2027-02-30T00:00:00Z', '2027-01-01T00:00:00', 'soon']) {
    assert.deepEqual(codes(validateEvent(ev('a', at))), ['NOT_A_DATE_TIME at'], at);
  }
});
test('validator: set-level rules isolate duplicates and any mention of a case', () => {
  const set = { source: 'demo', objects: [
    obj('task'), obj('task'),
    obj('goal', { display_name: 'about case:t1' }),
    obj('person', { edges: [{ rel: 'references', to: 'case:t1' }] }),
    obj('event'),
  ], events: [ev('e1', '2027-01-01T00:00:00Z', [], { summary: 'see case:t2' })],
  case_line: [caseLine(), caseLine({ ref: 'case:t2', court: 'x' })] };
  const r = validateSet(set);
  assert.deepEqual([r.objects.length, r.events.length, r.case_line.length], [1, 0, 1]);
  assert.deepEqual(r.rejected.map(x => x.section + x.index + ' ' + x.errors[0].code), [
    'case_line1 FIELD_NOT_ALLOWED', 'objects1 ID_DUPLICATE', 'objects2 CASE_REFERENCE', 'objects3 PATTERN_MISMATCH',
    'objects4 EVENT_OUTSIDE_EVENTS', 'events0 CASE_REFERENCE']);
  assert.throws(() => validateSet(Object.assign(demo(), { notes: [] })), /outside the contract/);
});

/* ---- communication ---- */
test('thread: every field is required, kind is closed, status falls back to unknown', () => {
  for (const kind of ['annotate', 'question', 'instruct', 'approve', 'reject']) assert.deepEqual(codes(validateThread(thread({ kind }))), [], kind);
  for (const kind of ['shout', 'unknown', null]) assert.deepEqual(codes(validateThread(thread({ kind }))), ['VALUE_NOT_ALLOWED kind']);
  for (const k of Object.keys(thread())) { const r = thread(); delete r[k]; assert.deepEqual(codes(validateThread(r)), ['FIELD_MISSING ' + k]); }
  assert.equal(validateThread(thread({ status: 'lost' })).value.status, 'unknown');
  assert.deepEqual(codes(validateThread(thread({ body: '  ' }))), ['EMPTY body']);
  assert.deepEqual(codes(validateThread(thread({ quote: 'x' }))), ['FIELD_NOT_ALLOWED quote']);
  assert.equal(validateThread(thread({ receipt_ref: 'r-1', status: 'received' })).ok, true);
});
test('case lines: communication is excluded in the action table, in threads and in set text', () => {
  assert.deepEqual(validateActions(model.ACTIONS), { ok: true, errors: [] });
  assert.deepEqual(model.ACTIONS.case, []);
  for (const a of model.THREAD_KINDS) {
    assert.deepEqual(codes(validateActions({ ...model.ACTIONS, case: [a] })), ['CASE_ACTION_EXCLUDED case']);
    assert.deepEqual(codes(validateThread(thread({ object_ref: 'case:t1', kind: a }))), ['CASE_ACTION_EXCLUDED object_ref']);
  }
  const { case: _, ...missing } = model.ACTIONS;
  assert.deepEqual(codes(validateActions(missing)), ['FIELD_MISSING case']);
  assert.deepEqual(codes(validateActions({ ...model.ACTIONS, task: ['pay'] })), ['VALUE_NOT_ALLOWED task']);
  const r = validateSet({ source: 'demo', objects: [], events: [], case_line: [caseLine()], threads: [thread({ body: 'on case:t1' }), thread()] });
  assert.deepEqual(r.rejected, [{ section: 'threads', index: 0, errors: [{ code: 'CASE_REFERENCE', path: '(record)' }] }]);
});
test('case events: only a bare state_change on accepted cases alone', () => {
  const at = '2027-01-01T00:00:00Z', on = (refs, over) => validateEvent(ev('a', at, refs, { kind: 'state_change', ...over }));
  assert.deepEqual(codes(on(['case:t1'])), []);
  for (const kind of model.EVENT_KINDS.filter(k => k !== 'state_change')) assert.deepEqual(codes(on(['case:t1'], { kind })), ['VALUE_NOT_ALLOWED kind']);
  assert.deepEqual(codes(on(['case:t1'], { summary: 'x' })), ['FIELD_NOT_ALLOWED summary']);
  assert.deepEqual(codes(on(['task:t1', 'case:t1'])), ['PATTERN_MISMATCH object_refs[0]']);
  assert.equal(on(['task:t1'], { kind: 'communication', summary: 'x' }).ok, true);
  const view = events.toObject(ev('a', at, ['case:t1'], { kind: 'state_change' }), 'demo');
  assert.equal(validateObject(view).ok, true);
  assert.deepEqual(codes(validateObject({ ...view, summary: 'x' })), ['FIELD_NOT_ALLOWED summary']);
  const r = validateSet({ source: 'demo', objects: [], case_line: [caseLine()], events: [
    ev('a', at, ['case:t1'], { kind: 'state_change' }), ev('b', at, ['case:t9'], { kind: 'state_change' })] });
  assert.deepEqual([r.events.length, r.rejected.map(x => x.section + x.index + x.errors[0].code)], [1, ['events1CASE_REFERENCE']]);
});
test('case events: no other record reaches a case through the event of that case', async t => {
  const at = '2027-01-01T00:00:00Z', caseEvent = ev('ce', at, ['case:t1'], { kind: 'state_change' });
  const extra = {
    'thread on the event': ['threads', thread({ object_ref: 'event:ce' }), 'CASE_ACTION_EXCLUDED'],
    'event with a summary': ['events', ev('x', at, ['event:ce', 'task:t1'], { kind: 'decision', summary: 'moved' }), 'CASE_REFERENCE'],
    'edge from an object': ['objects', obj('task', { edges: [{ rel: 'references', to: 'event:ce' }] }), 'CASE_REFERENCE'],
    'name in a text': ['objects', obj('task', { display_name: 'see event:ce.' }), 'CASE_REFERENCE'],
  };
  for (const [name, [section, record, code]] of Object.entries(extra)) {
    // the extra event comes first, so the rule cannot depend on record order; a rejected case event counts as well
    for (const first of [caseEvent, { ...caseEvent, summary: 'x' }]) {
      const set = { source: 'demo', objects: [], case_line: [caseLine()], threads: [], events: [first] };
      set[section].unshift(record);
      const hit = validateSet(set).rejected.find(r => r.section === section && r.index === 0);
      assert.deepEqual(hit && hit.errors.map(e => e.code), [code], name);
    }
  }
  const near = validateSet({ source: 'demo', objects: [obj('task', { edges: [{ rel: 'references', to: 'event:ce2' }] })], case_line: [caseLine()], events: [caseEvent, ev('ce2', at)] });
  assert.deepEqual(near.rejected, [], 'an id that only starts like the case event is free');
  const get = await serve(t, createDemoAdapter());
  assert.deepEqual((await get('/api/objects/event:demo-0004')).body.actions, []);
  assert.deepEqual((await get('/api/objects/event:demo-0003')).body.actions, model.THREAD_KINDS);
});
test('case mentions: spelling variants and unlisted cases are caught, ordinary words are not', () => {
  const name = display_name => validateSet({ source: 'demo', objects: [obj('task', { display_name })], events: [], case_line: [caseLine()] }).rejected.length;
  for (const s of ['re CASE:T1', 're case\uff1at1', 're ca\u200bse:t1', '关于case:t1。', 'case:unlisted']) assert.equal(name(s), 1, s);
  for (const s of ['edge case: rounding', 'showcase:x9', 'Demo']) assert.equal(name(s), 0, s);
});
test('thread to event: stable id, kind communication, no body, no double entry', () => {
  const t = thread({ body: 'SECRET' }), e = events.fromThread(t);
  assert.deepEqual(e, { event_id: 'event:thread-t1', at: t.created_at, kind: 'communication', object_refs: ['task:t1'] });
  assert.deepEqual(codes(validateEvent(e)), []);
  assert.equal(validateEvent(events.fromThread(thread({ thread_id: 'thread:' + 'x'.repeat(128) }))).ok, true);
  assert.equal(events.withThreads([], [t]).length, 1);
  assert.deepEqual(events.withThreads([{ ...e, summary: 'sent by source' }], [t]), [{ ...e, summary: 'sent by source' }]);
});

/* ---- timeline ---- */
test('events: kind is a closed set and only the five fields are allowed', () => {
  assert.equal(validateEvent(ev('a', '2027-01-01T00:00:00Z', [], { kind: 'gossip' })).value.kind, 'unknown');
  assert.deepEqual(codes(validateEvent(ev('a', '2027-01-01T00:00:00Z', [], { body: 'x' }))), ['FIELD_NOT_ALLOWED body']);
});
test('events: filter by object and by half-open period, without mutating the input', () => {
  const list = [ev('a', '2027-01-01T00:00:00Z', ['task:1']), ev('b', '2027-01-02T08:00:00+08:00', ['task:1', 'goal:1']), ev('c', '2027-01-03T00:00:00Z', ['goal:1'])];
  const before = JSON.stringify(list), ids = l => l.map(e => e.event_id.slice(6)).join('');
  assert.equal(ids(events.byObject(list, 'task:1')), 'ab');
  assert.equal(ids(events.byObject(list, 'task:')), '');
  assert.equal(ids(events.byPeriod(list, { from: '2027-01-02T00:00:00Z', to: '2027-01-03T00:00:00Z' })), 'b');
  assert.equal(ids(events.byPeriod(list, { from: '2027-01-02T00:00:00Z' })), 'bc');
  assert.equal(ids(events.byPeriod(list)), 'abc');
  assert.equal(ids(events.timeline(list)), 'cba');
  assert.equal(JSON.stringify(list), before);
  assert.throws(() => events.byPeriod(list, { from: 'yesterday' }), RangeError);
  assert.throws(() => events.byPeriod(list, { from: '2027-01-03T00:00:00Z', to: '2027-01-01T00:00:00Z' }), RangeError);
});
test('events: the object view of an event passes the object schema', () => {
  const o = events.toObject(ev('a', '2027-01-01T00:00:00Z', ['task:1', 'task:1']), 'demo');
  assert.deepEqual(codes(validateObject(o)), []);
  assert.deepEqual(o.edges, [{ rel: 'references', to: 'task:1' }]);
});

/* ---- search ---- */
test('search: finds by name, number and keyword and returns object references', () => {
  const s = demo(), index = buildIndex([...s.objects, ...s.case_line]);
  const ids = q => search(index, q).map(h => h.object.id);
  assert.equal(ids('灯塔')[0], 'deliverable:demo-drawing');
  assert.deepEqual(ids('灯塔').sort(), ['deliverable:demo-drawing', 'goal:demo-lighthouse']);
  assert.deepEqual(search(index, 'demo-t-02'), [{ object: { id: 'task:demo-assemble', type: 'task', label: 'Demo 组装底座', state: 'blocked' }, matched: ['number'], score: 16 }]);
  assert.deepEqual(ids('ＬＩＧＨＴＨＯＵＳＥ 模型'), ['goal:demo-lighthouse']);
  assert.deepEqual(ids('灯塔 支付'), []);
  assert.deepEqual(ids('   '), []);
  assert.deepEqual(search(index, '虚构事项')[0].object, { id: 'case:demo-c1', type: 'case', label: 'Demo 虚构事项', state: 'active' });
});
test('oversized input: a long run of punctuation in an id costs linear time', () => {
  // Quadratic trimming took about 5 s here; linear takes a few milliseconds, so the limit is far from both.
  const long = 'event:a' + '-'.repeat(100000) + 'x', start = process.hrtime.bigint();
  const r = validateSet({ source: 'demo', objects: [obj('task', { display_name: long })], events: [], case_line: [] });
  assert.equal(r.objects.length, 1);
  assert.ok(Number(process.hrtime.bigint() - start) / 1e6 < 1000);
});
test('oversized input: repeating a search term adds neither work nor score', () => {
  let reads = 0;
  const index = [{ ref: { id: 'task:a' }, fields: [{ field: 'name', get text() { reads++; return 'demo'; } }] }];
  const once = search(index, 'demo'), cost = reads;
  assert.deepEqual(search(index, 'demo '.repeat(3000)), once);
  assert.equal(reads, cost * 2);
});
test('search: an exact number outranks a longer one', () => {
  const index = buildIndex([obj('task', { id: 'task:b', number: 'T-10' }), obj('task', { id: 'task:z', number: 'T-1' })]);
  assert.deepEqual(search(index, 't-1').map(h => h.object.id), ['task:z', 'task:b']);
});

/* ---- demo data and endpoints ---- */
test('demo data: marked demo throughout, nothing rejected, every edge resolves', async () => {
  const r = validateSet(await createDemoAdapter().load());
  assert.deepEqual([r.rejected, r.warnings], [[], []]);
  const ids = new Set([...r.objects.map(o => o.id), ...r.case_line.map(c => c.ref)]);
  for (const o of r.objects) for (const e of o.edges) assert.ok(ids.has(e.to), e.to);
  for (const e of r.events) for (const ref of e.object_refs) assert.ok(ids.has(ref), ref);
  for (const o of [...r.objects, ...r.case_line]) assert.match(o.id || o.ref, /:demo-/);
});
test('demo adapter: refuses a file with a record not marked demo', async t => {
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'helm-ontology-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const s = demo(); s.objects[0].source = 'snapshot';
  fs.writeFileSync(path.join(dir, 'x.json'), JSON.stringify(s));
  await assert.rejects(createDemoAdapter(path.join(dir, 'x.json')).load(), /source "demo"/);
});

async function serve(t, adapter) {
  const handle = createHandler({ adapter });
  const srv = http.createServer(async (q, s) => { if (!await handle(q, s)) { s.writeHead(418); s.end('{}'); } });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  return (url, method = 'GET') => new Promise((resolve, reject) => {
    http.request({ host: '127.0.0.1', port: srv.address().port, path: url, method, agent: false }, res => {
      let b = ''; res.setEncoding('utf8'); res.on('data', c => b += c);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(b) }));
    }).on('error', reject).end();
  });
}
test('endpoints: list, detail with jump list, events, search', async t => {
  const get = await serve(t, createDemoAdapter());
  const all = await get('/api/objects');
  assert.deepEqual([all.status, all.body.ok, all.body.source, all.body.total, all.body.rejected], [200, true, 'demo', 16, 0]);
  assert.ok((await get('/api/objects?type=task')).body.items.every(o => o.type === 'task'));
  assert.equal((await get('/api/objects?type=event')).body.total, 6);
  const cases = (await get('/api/objects?type=case')).body.items;
  assert.deepEqual(Object.keys(cases[0]).sort(), ['display_name', 'last_activity_at', 'ref', 'state']);

  const d = (await get('/api/objects/' + encodeURIComponent('deliverable:demo-drawing'))).body;
  assert.equal(d.object.number, 'DEMO-D-01');
  assert.deepEqual(d.links.map(l => l.direction + ' ' + l.rel + ' ' + l.id), [
    'out belongs_to goal:demo-lighthouse', 'in produces task:demo-draw', 'in references task:demo-assemble', 'in references event:demo-0002']);
  for (const l of d.links) assert.equal((await get(l.href)).body.object.id, l.id);
  const c = (await get('/api/objects/case:demo-c1')).body;
  assert.deepEqual([c.actions, c.thread, c.links.map(l => l.id)], [[], [], ['event:demo-0004']]);
  const talk = await get('/api/objects/task:demo-assemble');
  assert.deepEqual(talk.body.thread.map(m => [m.thread_id, m.kind, m.status, m.receipt_ref]), [
    ['thread:demo-m1', 'question', 'received', 'demo-receipt-1'], ['thread:demo-m2', 'instruct', 'submitted', null]]);
  assert.deepEqual(talk.body.actions, model.THREAD_KINDS);
  assert.deepEqual((await get('/api/events?object=task:demo-assemble')).body.items.map(x => x.kind), ['communication', 'communication', 'state_change']);
  for (const u of ['/api/objects', '/api/objects/task:demo-assemble', '/api/events', '/api/search?q=demo']) {
    assert.ok(!JSON.stringify((await get(u)).body).includes('原话'), 'no thread body in ' + u);
  }

  const e = (await get('/api/events?object=task:demo-draw&from=2026-12-31T00:00:00Z')).body;
  assert.deepEqual(e.items.map(x => x.event_id), ['event:demo-0002']);
  const lim = (await get('/api/events?limit=1')).body;
  assert.deepEqual([lim.total, lim.items.length, lim.items[0].event_id], [6, 1, 'event:thread-demo-m2']);
  const s = (await get('/api/search?q=' + encodeURIComponent('图纸'))).body;
  assert.ok(s.total >= 2 && s.items.every(h => h.object.id && h.href));
});
test('endpoints: bad input, unknown ids and writes are refused; other paths fall through', async t => {
  const get = await serve(t, createDemoAdapter());
  for (const u of ['/api/objects?type=robot', '/api/objects?type=', '/api/events?from=x', '/api/events?limit=0', '/api/search', '/api/search?q=%20', '/api/objects/%zz']) {
    assert.equal((await get(u)).status, 400, u);
  }
  const gone = await get('/api/objects/task:none');
  assert.deepEqual([gone.status, gone.body], [404, { ok: false, error: 'not_found' }]);
  for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const r = await get('/api/objects', m);
    assert.deepEqual([r.status, r.headers.allow], [405, 'GET']);
  }
  assert.equal((await get('/api/other')).status, 418);
  assert.equal((await get('/constructor')).status, 418);
});
test('endpoints: rejected records are unreachable and only counted; a failing source gives 503', async t => {
  const s = demo();
  s.case_line.push({ ref: 'case:demo-leak', display_name: 'Demo', state: 'active', note: 'SECRET' });
  s.objects.push(obj('group', { id: 'group:demo-leak', display_name: 'SECRET' }));
  s.objects[2].edges.push({ rel: 'references', to: 'group:demo-leak' });
  const get = await serve(t, { load: async () => s });
  for (const u of ['/api/objects', '/api/objects?type=case', '/api/objects?type=group', '/api/search?q=secret', '/api/events']) {
    const r = await get(u);
    assert.deepEqual([r.status, r.body.rejected, JSON.stringify(r.body).includes('SECRET')], [200, 2, false], u);
  }
  assert.equal((await get('/api/objects/case:demo-leak')).status, 404);
  assert.deepEqual((await get('/api/objects/person:demo-ada')).body.links.at(-1), { direction: 'out', rel: 'references', id: 'group:demo-leak', resolved: false });
  const down = await serve(t, { load: async () => { throw new Error('SECRET path'); } });
  assert.deepEqual([(await down('/api/events')).status, (await down('/api/events')).body], [503, { ok: false, error: 'source_unavailable' }]);
});
test('endpoints: the route table can be mounted without node:http', async () => {
  const routes = createRoutes({ adapter: createDemoAdapter() });
  assert.deepEqual(routes.map(r => r.method + ' ' + r.path), ['GET /api/objects', 'GET /api/objects/:id', 'GET /api/events', 'GET /api/search']);
  assert.equal((await routes[1].handler({ params: { id: 'task:demo-pay' } })).body.object.gate, 'payment_click');
});
