// Black-box test for the envelope intake reference implementation (docs/contract/envelope.v1.md).
// Run: node hub/envelope-intake.test.js   (exit 0 = pass). Spawns the real server on a free localhost port
// with a throwaway data dir; asserts auth, validation, idempotency, baseline conflict, the state machine
// via the process CLI, and the projection red line (the envelope body never reaches the status output).
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const SERVER = path.join(__dirname, 'envelope-intake.js');
const TOKEN = 'test-token-envelope-1';
const SECRET_BODY = 'CHAIRMAN-ORIGINAL-WORDS-7f3c9a';
let pass = 0, fail = 0;
function ok(cond, name, extra) { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra !== undefined ? ' :: ' + JSON.stringify(extra) : '')); } }
function freePort() { return new Promise(res => { const s = http.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); }); }
function req(port, method, body, token) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : (typeof body === 'string' ? body : JSON.stringify(body));
    const r = http.request({ host: '127.0.0.1', port, path: '/envelope', method, headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}, data ? { 'Content-Length': Buffer.byteLength(data) } : {}) }, resp => {
      let b = ''; resp.on('data', c => b += c); resp.on('end', () => resolve({ status: resp.statusCode, body: b, json: (() => { try { return JSON.parse(b); } catch (e) { return null; } })() }));
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}
function envelope(id, over) {
  return Object.assign({
    schema: 'helm.envelope.v1', envelope_id: id,
    object_ref: { type: 'queue', id: 'q-test-1' }, kind: 'question', action: null,
    body: SECRET_BODY, quote: 'effect summary text',
    baseline: { content_hash: 'sha256:aaa', generation_seq: 46 },
    route: 'hub', actor: 'chairman', created_at: new Date().toISOString()
  }, over || {});
}
async function waitUp(port) { for (let i = 0; i < 50; i++) { try { await req(port, 'GET', undefined, TOKEN); return; } catch (e) { await new Promise(r => setTimeout(r, 100)); } } throw new Error('server did not come up'); }

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helm-hub-test-'));
  const port = await freePort();
  const env = Object.assign({}, process.env, { HELM_HUB_DIR: dir, HELM_HUB_PORT: String(port), HELM_HUB_TOKEN_SHA256: crypto.createHash('sha256').update(TOKEN).digest('hex'), HELM_HUB_ORIGIN: 'http://127.0.0.1' });
  const srv = spawn(process.execPath, [SERVER, 'serve'], { env, stdio: 'pipe' });
  try {
    await waitUp(port);
    let r = await req(port, 'GET', undefined, null);
    ok(r.status === 401, 'GET without a token is 401', r.status);
    r = await req(port, 'POST', envelope('env-1'), 'wrong-token');
    ok(r.status === 401, 'POST with a wrong token is 401', r.status);
    const env1 = envelope('env-1');
    r = await req(port, 'POST', env1, TOKEN);
    ok(r.status === 200 && r.json && r.json.status === 'received', 'valid envelope accepted as received', r.body);
    ok(fs.existsSync(path.join(dir, 'queue', 'env-1.json')), 'queue file landed');
    r = await req(port, 'POST', env1, TOKEN);
    ok(r.status === 200 && r.json.duplicate === true, 'same id + same content is an idempotent duplicate', r.body);
    ok(fs.readdirSync(path.join(dir, 'queue')).filter(f => f.endsWith('.json')).length === 1, 'still exactly one queue file');
    r = await req(port, 'POST', envelope('env-1', { body: 'different words' }), TOKEN);
    ok(r.status === 409, 'same id + different content is 409', r.status);
    r = await req(port, 'POST', envelope('env-2', { kind: 'directive', action: null }), TOKEN);
    ok(r.status === 422, 'directive kind is refused in v1 (422)', r.status);
    r = await req(port, 'POST', envelope('env-3', { body: '   ' }), TOKEN);
    ok(r.status === 400, 'blank body is refused (400)', r.status);
    r = await req(port, 'POST', envelope('env-4', { kind: 'verdict', action: 'approve' }), TOKEN);
    ok(r.status === 400, 'verdict with action != reject is refused (400)', r.status);
    // baseline conflict: the hub's current-state names a different hash for the object
    fs.writeFileSync(path.join(dir, 'current-state.json'), JSON.stringify({ 'q-test-1': 'sha256:bbb' }));
    r = await req(port, 'POST', envelope('env-5'), TOKEN);
    ok(r.status === 200 && r.json.status === 'conflict', 'baseline mismatch lands as conflict, not received', r.body);
    // state machine through the process CLI
    const cli = (args) => execFileSync(process.execPath, [SERVER].concat(args), { env, encoding: 'utf8' });
    cli(['process', 'env-1', 'dispatched']);
    cli(['process', 'env-1', 'in_progress']);
    cli(['process', 'env-1', 'done', '--summary', '答复已回：见中枢面（脱敏摘要）。']);
    let threw = false; try { cli(['process', 'env-1', 'dispatched']); } catch (e) { threw = true; }
    ok(threw, 'a backwards transition is refused by the CLI');
    // projection: status + summary present, body absent — over HTTP and in the file on disk
    r = await req(port, 'GET', undefined, TOKEN);
    const thread = r.json && r.json.threads && r.json.threads['q-test-1'];
    ok(Array.isArray(thread) && thread.some(x => x.envelope_id === 'env-1' && x.status === 'done'), 'projection shows env-1 as done', r.body.slice(0, 200));
    ok(thread.some(x => x.envelope_id === 'env-1' && /脱敏摘要/.test(x.summary)), 'projection carries the redacted summary');
    ok(!r.body.includes(SECRET_BODY), 'projection over HTTP never carries the envelope body');
    const statusFile = fs.readFileSync(path.join(dir, 'envelope-status.json'), 'utf8');
    ok(!statusFile.includes(SECRET_BODY) && !statusFile.includes('"body"'), 'envelope-status.json on disk has no body field and no body text');
    const ledger = fs.readFileSync(path.join(dir, 'ledger.jsonl'), 'utf8');
    ok(!ledger.includes(SECRET_BODY), 'ledger carries no body text either');
    ok(fs.readdirSync(path.join(dir, 'queue')).filter(f => f.endsWith('.json')).length === 2, 'two queue files in total (env-1, env-5)', fs.readdirSync(path.join(dir, 'queue')));
  } finally {
    srv.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
