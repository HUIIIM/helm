// Tests for the live data service. Run: node server/server.test.js   (exit 0 = pass)
// The real process is spawned on a free port for the endpoint checks; failure paths use the handler with a fake adapter.
'use strict';
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { createHandler } = require('./index.js');
const createReconciler = require('./reconcile.js');
const createAdapter = require('./adapters/index.js');

let pass = 0, fail = 0;
function ok(cond, name, extra) { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? ' :: ' + JSON.stringify(extra) : '')); } }
function req(port, url, opts = {}) {
  return new Promise((resolve, reject) => {
    http.request({ host: '127.0.0.1', port, path: url, method: opts.method || 'GET', headers: opts.headers || {} }, (r) => {
      let b = ''; r.on('data', (c) => { b += c; }); r.on('end', () => resolve({ status: r.statusCode, headers: r.headers, json: JSON.parse(b) }));
    }).on('error', reject).end();
  });
}
// Port 0: the system picks a free port and the process prints it.
function start(env) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [path.join(__dirname, 'index.js')], { env: { ...process.env, HELM_API_PORT: '0', ...env } });
    let out = '', err = '';
    p.stderr.on('data', (c) => { err += c; });
    p.stdout.on('data', (c) => { out += c; const m = out.match(/:(\d+)\s/); if (m) resolve({ p, port: Number(m[1]) }); });
    p.on('exit', (code) => reject(new Error('exit ' + code + ' ' + err)));
  });
}
const throws = (f) => { try { f(); return false; } catch (e) { return true; } };

(async () => {
  const s = await start({ HELM_API_ORIGINS: 'https://helm.example' });
  const h = await req(s.port, '/health');
  ok(h.status === 200 && JSON.stringify(h.json) === '{"ok":true}', 'GET /health is {"ok":true}', h.json);

  const o = await req(s.port, '/api/fleet/overview', { headers: { Origin: 'https://helm.example' } }), f = o.json.surfaces;
  ok(o.status === 200 && o.json.ok === true && o.json.source.adapter === 'file', 'GET /api/fleet/overview answers through the file adapter', o.json);
  ok(f.active_chats.total === 158 && f.active_chats.completed === 144 && f.active_chats.errored === 11 && f.active_chats.running === 3, 'active_chats 158 = 144 / 11 / 3', f.active_chats);
  ok(f.enabled_jobs.total === 601 && f.enabled_jobs.cf_ge1 === 56 && f.enabled_jobs.cf_ge2 === 12, 'enabled_jobs 601, cf_ge1 56, cf_ge2 12', f.enabled_jobs);
  ok(f.personal_goals.total === 18 && f.tracked_active.total === 113, 'personal_goals 18, tracked_active 113');
  ok(o.json.read_at === '2027-01-02T01:04:00-05:00' && Object.values(f).every((x) => x.generated_at === '2027-01-02T06:04:00.000Z') && o.json.generated_at === '2027-01-02T06:04:00.000Z', 'read_at is returned, and every surface is dated by the reading, not by the request', o.json);
  ok(f.anomalies.awaiting_tap === null && f.anomalies.overdue === null && f.anomalies.stalled === null, 'anomalies without a source are null, not 0', f.anomalies);
  ok(o.headers['cache-control'] === 'no-store' && o.headers['access-control-allow-origin'] === 'https://helm.example', 'no-store, and the listed origin may read');
  ok(!(await req(s.port, '/api/fleet/overview', { headers: { Origin: 'https://other.example' } })).headers['access-control-allow-origin'], 'another origin may not');
  ok((await req(s.port, '/nope')).status === 404 && (await req(s.port, '/__proto__')).status === 404, 'unknown path 404');
  ok((await req(s.port, '/health', { method: 'POST' })).status === 405, 'only GET');
  s.p.removeAllListeners('exit'); s.p.kill();

  const b = await start({ HELM_API_FILE: path.join(__dirname, 'no-such-file.json') }), br = await req(b.port, '/api/fleet/overview');
  ok(br.status === 503 && JSON.stringify(br.json) === '{"ok":false,"error":"source_unavailable"}', 'unreadable source: 503 without the cause', br.json);
  ok((await req(b.port, '/health')).status === 200, 'and /health still answers');
  b.p.removeAllListeners('exit'); b.p.kill();

  // one or more sources whose next reading the test sets; an Error is thrown
  const T = '2027-01-02T00:00:00Z', T1 = '2027-01-02T00:10:00Z', quiet = () => {};
  const rig = (defs, opts) => { const next = {}; return { next, r: createReconciler({ adapter: { name: 'x', sources: Object.entries(defs).map(([name, surfaces]) => ({ name, surfaces, read: async () => { if (next[name] instanceof Error) throw next[name]; return next[name]; } })) }, log: quiet, now: () => 0, ...opts }) }; };
  const chats = (o) => ({ complete: true, read_at: T, active_chats: { total: 5, errored: 2, ...o } }), jobs = { complete: true, read_at: T1, enabled_jobs: { total: 9, cf_ge1: 1 } };
  const two = () => rig({ a: ['active_chats'], b: ['enabled_jobs'] });

  let x = two(); x.next.a = chats({ secret: 'x' }); x.next.b = jobs; let v = await x.r.overview();
  ok(v.generated_at === '2027-01-02T00:00:00.000Z' && v.surfaces.enabled_jobs.generated_at === '2027-01-02T00:10:00.000Z', 'each surface has the time of its source; the response takes the oldest');
  ok(!('secret' in v.surfaces.active_chats) && v.surfaces.active_chats.running === null && v.diff.removed_count === 0, 'fields outside the contract are dropped; a count never seen is null, not removed');

  // the rule: a failed reading is not a disappearance
  const bad = { 'read error': new Error('down'), 'empty result not declared complete': { read_at: T1 }, 'partial page': { complete: false, read_at: T1, active_chats: { total: 1 } }, 'malformed count': chats({ total: -1 }), 'text count': chats({ total: '5' }), 'time without zone': { ...chats(), read_at: '2027-01-02T00:00:00' }, 'no time': { complete: true, active_chats: { total: 1 } }, 'null surface': { ...chats(), active_chats: null }, 'no object': null };
  for (const [name, reading] of Object.entries(bad)) {
    x = two(); x.next.a = chats(); x.next.b = jobs; await x.r.overview(); x.next.a = reading; v = await x.r.overview();
    const s1 = v.surfaces.active_chats;
    ok(s1.read_ok === false && s1.total === 5 && s1.errored === 2 && s1.generated_at === '2027-01-02T00:00:00.000Z' && v.diff.removed_count === 0 && !v.diff.removed.length && v.surfaces.enabled_jobs.read_ok === true, name + ': last values kept and marked unread, nothing removed, the other source unaffected', v);
  }
  x = two(); x.next.a = new Error('down'); x.next.b = jobs; v = await x.r.overview();
  ok(v.surfaces.active_chats.read_ok === false && v.surfaces.active_chats.total === null && v.surfaces.active_chats.generated_at === null && v.diff.removed_count === 0 && v.generated_at === '2027-01-02T00:10:00.000Z', 'a source never read: unknown, not removed', v);

  // only a complete reading can remove, and it names what is gone
  x = two(); x.next.a = chats(); x.next.b = jobs; await x.r.overview(); x.next.a = new Error('down'); await x.r.overview();
  x.next.a = { complete: true, read_at: T1, active_chats: { total: 5 } }; v = await x.r.overview();
  const gone = [{ object: 'active_chats.errored', source: 'a', since: '2027-01-02T00:10:00.000Z' }];
  ok(v.diff.removed_count === 1 && JSON.stringify(v.diff.removed) === JSON.stringify(gone) && v.surfaces.active_chats.errored === null, 'absent from a complete reading: removed, by name, also after a failure in between', v.diff);
  x.next.a = new Error('down'); v = await x.r.overview(); ok(JSON.stringify(v.diff.removed) === JSON.stringify(gone), 'a later failure adds nothing to the record');
  x.next.a = chats(); v = await x.r.overview(); ok(v.diff.removed_count === 0 && v.surfaces.active_chats.errored === 2, 'back again: the record goes');
  x.next.a = chats({ errored: null }); v = await x.r.overview(); ok(v.diff.removed_count === 0 && v.surfaces.active_chats.errored === null, 'an explicit null is "not known", not a removal');
  x.next.a = { complete: true, read_at: T1 }; v = await x.r.overview(); ok(v.diff.removed.map((d) => d.object).sort().join() === 'active_chats.errored,active_chats.total', 'a whole surface gone: every object named', v.diff);

  const hang = createReconciler({ adapter: { name: 'x', sources: [{ name: 'a', surfaces: ['active_chats'], read: () => new Promise(() => {}) }, { name: 'b', surfaces: ['enabled_jobs'], read: async () => jobs }] }, log: quiet, timeoutMs: 50 });
  v = await hang.overview(); ok(v.surfaces.active_chats.read_ok === false && v.surfaces.enabled_jobs.total === 9, 'a source that hangs counts as failed and does not hold up the others');
  ok(throws(() => rig({ a: ['active_chats'], b: ['active_chats'] })) && throws(() => rig({ a: ['nope'] })), 'a surface has exactly one source');

  // the file adapter itself: cut off mid-write, then whole again
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helm-api-')), file = path.join(dir, 'f.json'), seed = fs.readFileSync(path.join(__dirname, 'data', 'fleet-overview.seed.json'), 'utf8');
  const fa = createReconciler({ adapter: createAdapter({ HELM_API_FILE: file }), log: quiet });
  fs.writeFileSync(file, seed); await fa.overview(); fs.writeFileSync(file, seed.slice(0, 200)); v = await fa.overview();
  ok(v.surfaces.enabled_jobs.total === 601 && !v.surfaces.enabled_jobs.read_ok && v.diff.removed_count === 0, 'file adapter: a cut-off file removes nothing');
  const less = JSON.parse(seed); delete less.personal_goals; fs.writeFileSync(file, JSON.stringify(less)); v = await fa.overview();
  ok(v.diff.removed.map((d) => d.object).join() === 'personal_goals.total', 'file adapter: absent from a whole file is removed, by name', v.diff);
  fs.rmSync(dir, { recursive: true });

  ok(throws(() => createAdapter({ HELM_API_SOURCE: 'nope' })) && createAdapter({}).name === 'file', 'the source is chosen by HELM_API_SOURCE; an unknown one is refused');

  // the switch point: another adapter, same server
  const srv = http.createServer(createHandler({ adapter: { name: 'fake', sources: [{ name: 's', surfaces: ['anomalies'], read: async () => ({ complete: true, read_at: T, anomalies: { overdue: 4 } }) }] } }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const k = (await req(srv.address().port, '/api/fleet/overview')).json;
  ok(k.source.adapter === 'fake' && k.surfaces.anomalies.overdue === 4, 'another adapter plugs in without a change to the server'); srv.close();

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('HARNESS ERROR', e); process.exit(2); });
