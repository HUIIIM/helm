// Unit tests for the live data client. Run: node tests/live-client.test.js   (exit 0 = pass)
// Runs the code between the live-client markers of index.html, as shipped, with a fake request and a fake clock.
'use strict';
const fs = require('fs');
const path = require('path');
const createReconciler = require('../server/reconcile.js');
const createAdapter = require('../server/adapters/index.js');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const src = (html.match(/\/\*live-client-begin\*\/([\s\S]*?)\/\*live-client-end\*\//) || [])[1];
if (!src) { console.error('live-client markers not found'); process.exit(2); }
const { liveClient, liveRank, LIVE_TTL_S, LIVE_ENDPOINTS } = new Function('"use strict";' + src + ';return {liveClient,liveRank,LIVE_TTL_S,LIVE_ENDPOINTS};')();

let pass = 0, fail = 0;
function ok(cond, name, extra) { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? ' :: ' + JSON.stringify(extra) : '')); } }
const T0 = Date.parse('2027-01-02T06:04:00Z');
// the real server's response shape, from the shipped seed
let SEED;
const body = () => JSON.parse(JSON.stringify(SEED));
function rig(answer) {
  const r = { now: T0, urls: [], answer };
  r.c = liveClient({ base: 'https://api.example', now: () => r.now, fetchJson: u => { r.urls.push(u); return r.answer(); } });
  return r;
}

(async () => {
  SEED = await createReconciler({ adapter: createAdapter({}), now: () => T0 }).overview();
  ok(LIVE_TTL_S.status === 3600 && LIVE_TTL_S.tracking === 21600 && LIVE_TTL_S.catalog === 86400, 'age limits 3600 / 21600 / 86400 s');
  ok(Object.values(LIVE_ENDPOINTS).every(e => Object.values(e.surfaces).every(c => c in LIVE_TTL_S)), 'every surface has a known class');

  let r = rig(async () => body());
  ok(r.c.state('overview') === 'loading' && r.c.count('overview', 'active_chats', 'total') === null, 'loading before the first answer, without figures');
  const first = r.c.get('overview'), second = r.c.get('overview');
  ok(first === second && await first === 'ok' && r.urls.join() === 'https://api.example/api/fleet/overview', 'the endpoint is read once, parallel calls share the request', r.urls);
  ok(r.c.count('overview', 'active_chats', 'total') === 158 && r.c.count('overview', 'enabled_jobs', 'cf_ge2') === 12, 'figures of the response');
  ok(r.c.count('overview', 'anomalies', 'overdue') === null, 'a count without a source stays null');

  const st = k => r.c.surface('overview', k).state;
  r.now = T0 + 3600e3; ok(st('active_chats') === 'ok', 'status class: exactly 3600 s is still fresh');
  r.now += 1; ok(st('active_chats') === 'stale' && st('tracked_active') === 'ok' && r.c.state('overview') === 'stale', 'past 3600 s status is stale, tracking is not, the endpoint takes the worst');
  r.now = T0 + 21600e3; ok(st('personal_goals') === 'ok', 'tracking class: exactly 21600 s is still fresh');
  r.now += 1; ok(st('personal_goals') === 'stale', 'past 21600 s tracking is stale');
  LIVE_ENDPOINTS.cat = { path: '/x', surfaces: { active_chats: 'catalog' } }; r.now = T0; await r.c.get('cat');
  r.now = T0 + 86400e3; const at = r.c.state('cat'); r.now += 1; ok(at === 'ok' && r.c.state('cat') === 'stale', 'catalog class: 86400 s'); delete LIVE_ENDPOINTS.cat;
  r.now = T0 - 6 * 60e3; ok(st('active_chats') === 'stale', 'a time in the future is never fresh');
  for (const g of [undefined, 'yesterday']) { const b = body(); b.surfaces.active_chats.generated_at = g; const x = rig(async () => b); await x.c.get('overview'); ok(x.c.surface('overview', 'active_chats').state === 'stale', 'generated_at ' + g + ': never fresh'); }

  r = rig(async () => { throw new Error('HTTP 503'); });
  ok(await r.c.get('overview') === 'error' && r.c.error('overview') === 'HTTP 503' && r.c.data('overview') === null, 'error without earlier data');
  r.answer = async () => body(); ok(await r.c.get('overview') === 'ok' && r.c.error('overview') === '', 'the next answer clears the error');
  r.answer = async () => { throw new Error('offline'); };
  ok(await r.c.get('overview') === 'error' && r.c.count('overview', 'active_chats', 'total') === 158, 'error after data: marked as error, the last figures are kept');
  for (const bad of [null, {}, { ok: false, error: 'x' }, { ok: true }]) { const x = rig(async () => bad); ok(await x.c.get('overview') === 'error', 'refused response ' + JSON.stringify(bad)); }
  const gone = body(); delete gone.surfaces.enabled_jobs; r = rig(async () => gone); await r.c.get('overview');
  ok(r.c.surface('overview', 'enabled_jobs').state === 'error' && r.c.surface('overview', 'active_chats').state === 'ok', 'a missing surface is an error of that surface only');

  const un = body(); un.surfaces.active_chats.read_ok = false; un.sources[0].read_ok = false; r = rig(async () => un); await r.c.get('overview');
  ok(r.c.surface('overview', 'active_chats').state === 'stale' && r.c.count('overview', 'active_chats', 'total') === 158 && r.c.surface('overview', 'enabled_jobs').state === 'ok' && r.c.unread('overview').join() === 'fleet-file' && !r.c.removed('overview').length, 'an unread source: stale at any age, last figures kept, nothing removed');
  const rem = body(); rem.diff = { removed_count: 1, removed: [{ object: 'enabled_jobs.cf_ge2' }] }; r = rig(async () => rem); await r.c.get('overview');
  ok(r.c.removed('overview').join() === 'enabled_jobs.cf_ge2', 'removed objects are taken only from the diff of the server');

  const order = liveRank([{ k: 'done', n: 144, weight: 0 }, { k: 'run', n: 3, weight: 2 }, { k: 'unknown', n: null, weight: 3 }, { k: 'err', n: 11, weight: 3 }, { k: 'zero', n: 0, weight: 4 }]).map(x => x.k).join();
  ok(order === 'err,run,unknown,done,zero', 'attention order: errors, running, unknown, quiet', order);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('HARNESS ERROR', e); process.exit(2); });
