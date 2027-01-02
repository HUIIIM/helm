#!/usr/bin/env node
'use strict';
/* HTTP face. createHandler() returns (req, res) => Promise<boolean>; false means "not my path", so the main server
 * can mount it in front of its own routes. Run directly, this file serves the fictional demo data on 127.0.0.1.
 *
 *   HELM_AI_DEMO_TOKEN=<token> HELM_AI_DIR=<data dir> node ai-actions/server.js
 *   HELM_AI_PORT   default 8792
 *   HELM_AI_FACES  comma list of faces the demo token holds; default all five */
const http = require('http');
const crypto = require('crypto');
const P = require('./policy');
const { HelmError, refKey } = require('./util');
const { requireFaces, assertCaseSafe } = require('./acl');
const { openGateway } = require('./gateway');
const { verifyCitations } = require('./citations');
const { runQuery } = require('./query');
const { runBriefing } = require('./briefing');
const { runCompare } = require('./compare');
const { describe } = require('./actions-catalog');

const MAX_BODY_BYTES = 64 * 1024;
const AI = {
  '/api/query': { faces: ['ai', 'object'], run: runQuery },
  '/api/briefing': { faces: ['ai', 'overview'], run: runBriefing },
  '/api/compare': { faces: ['ai', 'group'], run: runCompare }
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > MAX_BODY_BYTES) { chunks.length = 0; reject(new HelmError(413, 'TOO_LARGE', 'body too large')); } else chunks.push(c); });
    req.on('error', reject);
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      try { resolve(text.trim() ? JSON.parse(text) : {}); } catch { reject(new HelmError(400, 'BAD_JSON', 'body is not JSON')); }
    });
  });
}

/* resolvePrincipal(req) -> { id, faces } | null, supplied by the host. Without one every call is refused. */
function createHandler({ adapter, resolvePrincipal, actions, objectValidator, now = () => Date.now() }) {
  async function route(req, path) {
    const need = m => { if (req.method !== m) throw new HelmError(405, 'METHOD', 'use ' + m); };
    const principal = resolvePrincipal ? await resolvePrincipal(req) : null;
    const gateway = () => openGateway(adapter, { objectValidator });
    if (Object.prototype.hasOwnProperty.call(AI, path)) {
      const ep = AI[path];
      requireFaces(principal, ep.faces); need('POST');
      const body = await readBody(req), gw = await gateway(), t = now();
      const out = { ...ep.run(body, gw, t), source: gw.source, evaluated_at: new Date(t).toISOString() };
      return assertCaseSafe(verifyCitations(out, gw), gw.caseKeys, refKey);
    }
    if (!actions) throw new HelmError(404, 'NOT_FOUND', 'not found');
    requireFaces(principal, ['actions']);
    const by = { principal: principal.id, face: 'actions' };
    if (path === '/api/actions/catalog') { need('GET'); return describe(); }
    if (path === '/api/actions/audit') { need('GET'); const v = actions.audit.verify(); return { ok: v.ok, records: v.records, head: v.head, problems: v.problems, entries: v.entries }; }
    if (path === '/api/actions/propose') {
      /* The preview shows the target's title, so the object face is needed as well. */
      requireFaces(principal, ['actions', 'object']); need('POST');
      return actions.propose(await readBody(req), by, await gateway());
    }
    const m = /^\/api\/actions\/(act-[0-9a-f-]{36})\/(dry-run|revoke|arm)$/.exec(path);
    if (!m) throw new HelmError(404, 'NOT_FOUND', 'not found');
    need('POST');
    const body = await readBody(req);
    if (m[2] === 'dry-run') return actions.dryRun(m[1], body, by);
    return m[2] === 'revoke' ? actions.revoke(m[1], by) : actions.arm(m[1], by);
  }
  return async function handle(req, res) {
    const path = String(req.url).split('?')[0];
    if (!Object.prototype.hasOwnProperty.call(AI, path) && !path.startsWith('/api/actions/')) return false;
    let status = 200, body;
    try { body = await route(req, path); } catch (e) {
      const known = e instanceof HelmError;
      if (!known) console.error(e);
      status = known ? e.status : 500;
      body = { error: known ? e.code : 'INTERNAL', message: known ? e.message : 'internal error' };
    }
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(status === 413 ? { Connection: 'close' } : {}) });
    res.end(JSON.stringify(body));
    return true;
  };
}

/* Demo identity: one token, compared by hash. */
function tokenPrincipal(token, faces) {
  const want = crypto.createHash('sha256').update(token).digest();
  return req => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    return m && crypto.timingSafeEqual(crypto.createHash('sha256').update(m[1]).digest(), want) ? { id: 'demo-user', faces: Object.fromEntries(faces.map(f => [f, true])) } : null;
  };
}

if (require.main === module) {
  const { HELM_AI_DEMO_TOKEN: token, HELM_AI_DIR: dir, HELM_AI_PORT: port = '8792', HELM_AI_FACES: faces } = process.env;
  if (!token || !dir) { console.error('set HELM_AI_DEMO_TOKEN and HELM_AI_DIR'); process.exit(2); }
  const adapter = require('./demo-adapter'), { openActions } = require('./actions');
  const handle = createHandler({ adapter, now: adapter.now, actions: openActions({ dir }), resolvePrincipal: tokenPrincipal(token, faces === undefined ? P.FACES : faces.split(',').filter(Boolean)) });
  http.createServer(async (req, res) => { if (!await handle(req, res)) { res.writeHead(404); res.end(); } })
    .listen(Number(port), '127.0.0.1', () => console.log('helm ai-actions demo on http://127.0.0.1:' + port));
}

module.exports = { createHandler, tokenPrincipal };
