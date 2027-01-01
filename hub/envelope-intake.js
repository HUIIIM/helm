#!/usr/bin/env node
/* Helm hub-side envelope intake — reference implementation of docs/contract/envelope.v1.md (ADR-0004).
 *
 * Zero-dependency Node >= 18. This is the runnable reference for the hub receive end: it accepts envelopes
 * over HTTP, lands each one as a queue file the hub can consume, appends to a ledger, and regenerates the
 * public status projection (envelope-status.json) that Helm renders object threads from. The projection
 * NEVER carries the envelope body (contract §4 red line); a reply reaches the projection only as the
 * operator-written redacted `summary` set through the process CLI.
 *
 * Usage:
 *   HELM_HUB_TOKEN_SHA256=<sha256 hex of the bearer token> HELM_HUB_DIR=<data dir> node hub/envelope-intake.js [serve]
 *   HELM_HUB_DIR=<data dir> node hub/envelope-intake.js process <envelope_id> <dispatched|in_progress|done|rejected> [--summary "…"]
 *   HELM_HUB_DIR=<data dir> node hub/envelope-intake.js status        print the current projection
 *
 * Environment:
 *   HELM_HUB_TOKEN_SHA256  required for serve. The reference token carries both scopes (read, write:envelope);
 *                          production splits scopes per ADR-0002/0004 and stores only the hash, as here.
 *   HELM_HUB_DIR           data directory (default ./hub-data). Holds queue/, ledger.jsonl, envelope-status.json
 *                          and the optional ops-maintained current-state.json ({queue_id: content_hash}).
 *   HELM_HUB_PORT          default 8791.  HELM_HUB_HOST default 127.0.0.1.
 *   HELM_HUB_ORIGIN        CORS allow-origin, default https://huiiim.github.io (ADR-0002 §7 ruling 3).
 *
 * No rate limiting: the contract (§6) makes per-token throttling a production deployment item; this
 * reference implements validation, idempotency, baseline conflict and the state machine only.
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const KINDS = ['question', 'annotation', 'verdict'];
const TRANSITIONS = { received: ['dispatched', 'conflict'], dispatched: ['in_progress', 'rejected'], in_progress: ['done', 'rejected'], done: [], rejected: [], conflict: [] };
const MAX_BODY_BYTES = 64 * 1024;

function hubDir() { return process.env.HELM_HUB_DIR || path.join(__dirname, 'hub-data'); }
function queueDir() { return path.join(hubDir(), 'queue'); }
function recordPath(id) { return path.join(queueDir(), encodeURIComponent(id) + '.json'); }
function nowIso() { return new Date().toISOString(); }

function ensureDirs() { fs.mkdirSync(queueDir(), { recursive: true }); }
function ledger(event) {
  ensureDirs();
  fs.appendFileSync(path.join(hubDir(), 'ledger.jsonl'), JSON.stringify(Object.assign({ at: nowIso() }, event)) + '\n');
}
function readRecord(id) {
  try { return JSON.parse(fs.readFileSync(recordPath(id), 'utf8')); } catch (e) { return null; }
}
function writeRecord(rec) {
  ensureDirs();
  const tmp = recordPath(rec.envelope.envelope_id) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(rec, null, 2));
  fs.renameSync(tmp, recordPath(rec.envelope.envelope_id));
}
/* The projection is rebuilt from the queue files every time; it is never edited by hand (contract §6). */
function regenerateStatus() {
  ensureDirs();
  const threads = {};
  for (const f of fs.readdirSync(queueDir())) {
    if (!f.endsWith('.json')) continue;
    let rec; try { rec = JSON.parse(fs.readFileSync(path.join(queueDir(), f), 'utf8')); } catch (e) { continue; }
    const e = rec.envelope, oid = e.object_ref.id;
    (threads[oid] = threads[oid] || []).push({
      envelope_id: e.envelope_id, kind: e.kind, status: rec.status, route: e.route,
      created_at: e.created_at, updated_at: rec.updated_at, summary: rec.summary || ''
    });
  }
  for (const k of Object.keys(threads)) threads[k].sort((a, b) => a.created_at < b.created_at ? -1 : 1);
  const projection = { schema: 'helm.envelope-status.v1', generated_at: nowIso(), threads };
  const tmp = path.join(hubDir(), 'envelope-status.json.tmp');
  fs.writeFileSync(tmp, JSON.stringify(projection, null, 2));
  fs.renameSync(tmp, path.join(hubDir(), 'envelope-status.json'));
  return projection;
}
function currentHashFor(queueId) {
  try { const m = JSON.parse(fs.readFileSync(path.join(hubDir(), 'current-state.json'), 'utf8')); return typeof m[queueId] === 'string' ? m[queueId] : null; } catch (e) { return null; }
}
function canonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
}
function validateEnvelope(e) {
  if (!e || typeof e !== 'object') return 'envelope is not an object';
  if (e.schema !== 'helm.envelope.v1') return 'schema must be helm.envelope.v1';
  if (typeof e.envelope_id !== 'string' || !e.envelope_id || e.envelope_id.length > 128) return 'envelope_id missing or too long';
  if (!e.object_ref || e.object_ref.type !== 'queue' || typeof e.object_ref.id !== 'string' || !e.object_ref.id) return 'object_ref must be {type:"queue", id}';
  if (e.kind === 'directive') return { status: 422, error: 'kind directive is reserved for v2' };
  if (!KINDS.includes(e.kind)) return 'kind not in the v1 set';
  if (e.kind === 'verdict') { if (e.action !== 'reject') return 'verdict action must be "reject" in v1'; }
  else if (e.action !== null && e.action !== undefined) return 'action must be null for question/annotation';
  if (typeof e.body !== 'string' || !e.body.trim()) return 'body must be a non-empty string';
  if (e.body.length > 4000) return 'body over 4000 characters';
  if (e.quote !== null && e.quote !== undefined && (typeof e.quote !== 'string' || e.quote.length > 500)) return 'quote must be a string of at most 500 characters or null';
  if (!e.baseline || typeof e.baseline !== 'object') return 'baseline missing';
  if (e.baseline.content_hash !== null && typeof e.baseline.content_hash !== 'string') return 'baseline.content_hash must be a string or null';
  if (e.baseline.generation_seq !== null && typeof e.baseline.generation_seq !== 'number') return 'baseline.generation_seq must be a number or null';
  if (typeof e.route !== 'string' || !e.route) return 'route missing';
  if (typeof e.actor !== 'string' || !e.actor) return 'actor missing';
  if (typeof e.created_at !== 'string' || isNaN(Date.parse(e.created_at))) return 'created_at must be an ISO timestamp';
  return null;
}
function tokenOk(req) {
  const want = (process.env.HELM_HUB_TOKEN_SHA256 || '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(want)) return false;
  const auth = req.headers.authorization || '';
  const m = /^Bearer (.+)$/.exec(auth);
  if (!m) return false;
  const got = crypto.createHash('sha256').update(m[1], 'utf8').digest('hex');
  const a = Buffer.from(got), b = Buffer.from(want);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function intake(envelope) {
  const existing = readRecord(envelope.envelope_id);
  if (existing) {
    if (canonical(existing.envelope) === canonical(envelope)) { ledger({ event: 'duplicate', envelope_id: envelope.envelope_id, status: existing.status }); return { code: 200, body: { envelope_id: envelope.envelope_id, status: existing.status, duplicate: true } }; }
    ledger({ event: 'id_conflict', envelope_id: envelope.envelope_id });
    return { code: 409, body: { error: 'envelope_id already exists with different content' } };
  }
  const current = currentHashFor(envelope.object_ref.id);
  const base = envelope.baseline.content_hash;
  const conflict = !!(current && base && current !== base);
  const rec = {
    envelope, status: conflict ? 'conflict' : 'received', summary: '',
    received_at: nowIso(), updated_at: nowIso(),
    baseline_unbound: !(current && base)
  };
  writeRecord(rec);
  ledger({ event: conflict ? 'conflict' : 'received', envelope_id: envelope.envelope_id, queue_id: envelope.object_ref.id, kind: envelope.kind });
  regenerateStatus();
  return { code: 200, body: { envelope_id: envelope.envelope_id, status: rec.status } };
}
function processCommand(id, next, summary) {
  const rec = readRecord(id);
  if (!rec) { console.error('no such envelope: ' + id); process.exit(2); }
  const allowed = TRANSITIONS[rec.status] || [];
  if (!allowed.includes(next)) { console.error('transition ' + rec.status + ' -> ' + next + ' is not allowed (allowed: ' + (allowed.join(', ') || 'none') + ')'); process.exit(2); }
  if ((next === 'done' || next === 'rejected') && summary !== null) rec.summary = summary;
  else if (summary !== null) rec.summary = summary;
  rec.status = next; rec.updated_at = nowIso();
  writeRecord(rec);
  ledger({ event: 'status', envelope_id: id, status: next });
  regenerateStatus();
  console.log(id + ' -> ' + next);
}
function serve() {
  if (!/^[0-9a-f]{64}$/i.test(process.env.HELM_HUB_TOKEN_SHA256 || '')) { console.error('HELM_HUB_TOKEN_SHA256 must be the sha256 hex of the bearer token'); process.exit(2); }
  ensureDirs(); regenerateStatus();
  const origin = process.env.HELM_HUB_ORIGIN || 'https://huiiim.github.io';
  const port = Number(process.env.HELM_HUB_PORT || 8791), host = process.env.HELM_HUB_HOST || '127.0.0.1';
  const cors = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };
  const srv = http.createServer((req, res) => {
    const send = (code, obj) => { const body = obj === null ? '' : JSON.stringify(obj); res.writeHead(code, Object.assign({ 'Content-Type': 'application/json' }, cors)); res.end(body); };
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
    const u = new URL(req.url, 'http://x');
    if (!/^\/(envelope|envelope-status)?$/.test(u.pathname)) return send(404, { error: 'not found' });
    if (!tokenOk(req)) return send(401, { error: 'missing or invalid bearer token' });
    if (req.method === 'GET') return send(200, regenerateStatus());
    if (req.method !== 'POST') return send(405, { error: 'method not allowed' });
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > MAX_BODY_BYTES) { send(413, { error: 'body too large' }); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      let env; try { env = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { return send(400, { error: 'body is not JSON' }); }
      const bad = validateEnvelope(env);
      if (bad) return send(typeof bad === 'object' ? bad.status : 400, { error: typeof bad === 'object' ? bad.error : bad });
      const r = intake(env);
      send(r.code, r.body);
    });
  });
  srv.listen(port, host, () => console.log('helm envelope intake on http://' + host + ':' + port + ' (dir ' + hubDir() + ')'));
}

if (require.main === module) {
  const cmd = process.argv[2] || 'serve';
  if (cmd === 'serve') serve();
  else if (cmd === 'process') {
    const id = process.argv[3], next = process.argv[4];
    const si = process.argv.indexOf('--summary');
    const summary = si > -1 ? (process.argv[si + 1] || '') : null;
    if (!id || !next) { console.error('usage: process <envelope_id> <status> [--summary "…"]'); process.exit(2); }
    processCommand(id, next, summary);
  } else if (cmd === 'status') { console.log(JSON.stringify(regenerateStatus(), null, 2)); }
  else { console.error('unknown command: ' + cmd); process.exit(2); }
}
