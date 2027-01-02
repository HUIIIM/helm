#!/usr/bin/env node
'use strict';
/* HTTP face. createHandler() returns (req, res) => Promise<boolean>; false means "not my path", so the main server
 * can mount it in front of its own routes. Run directly, this file serves the fictional demo data on 127.0.0.1.
 *
 *   HELM_AI_DEMO_TOKEN=<token> HELM_AI_DIR=<data dir> node ai-actions/server.js
 *   HELM_AI_PORT   default 8792
 *   HELM_AI_FACES     comma list of faces the demo token holds; default all five
 *   HELM_AI_MARKINGS  comma list of markings it holds; default none */
const http = require('http');
const crypto = require('crypto');
const P = require('./policy');
const { HelmError, refKey } = require('./util');
const { can, requireFaces, assertCaseSafe, assertNoCase } = require('./acl');
const { openGateway, freshness } = require('./gateway');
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

/* Only these two object paths are taken; the rest of /api/objects belongs to the object layer. */
const PANEL = /^\/api\/objects\/([^/]+)\/([^/]+)\/(panel|timeline)$/;
const INBOX = /^\/api\/(?:subscriptions|subscriptions\/(sub-[0-9a-f-]{36})\/remove|inbox|inbox\/refresh|inbox\/(ntf-[0-9a-f-]{36})\/archive)$/;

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

/* resolvePrincipal(req) -> { id, faces, markings? } | null, supplied by the host. Without one every call is refused. */
function createHandler({ adapter, resolvePrincipal, actions, inbox, objectValidator, now = () => Date.now() }) {
  /* ctx.gw is the source a response was made from; its reading time goes on the response next to served_at. */
  async function route(req, path, ctx) {
    const need = m => { if (req.method !== m) throw new HelmError(405, 'METHOD', 'use ' + m); };
    const principal = resolvePrincipal ? await resolvePrincipal(req) : null;
    if (actions) actions.sweep();
    const gateway = async () => ctx.gw = await openGateway(adapter, { objectValidator, communications: actions ? actions.communications() : [] });
    let m;
    if (Object.prototype.hasOwnProperty.call(AI, path)) {
      const ep = AI[path];
      requireFaces(principal, ep.faces); need('POST');
      const body = await readBody(req), gw = await gateway(), view = gw.aiView(principal);
      /* Counts and "not found" are about what this caller may see, and say so. */
      const out = { ...ep.run(body, view, ctx.now), scope: 'visible_to_caller' };
      return assertNoCase(verifyCitations(out, view), gw.caseKeys, refKey);
    }
    if (actions && (m = PANEL.exec(path))) {
      requireFaces(principal, ['object']); need('GET');
      let ref; try { ref = { type: decodeURIComponent(m[1]), id: decodeURIComponent(m[2]) }; } catch { throw new HelmError(400, 'BAD_INPUT', 'bad object path'); }
      const gw = await gateway(), out = actions.openObject(gw.view(principal), ref, can(principal, 'actions'));
      if (!out) throw new HelmError(404, 'NO_TARGET', 'object not found');
      return assertCaseSafe(m[3] === 'timeline' ? { thread: out.thread, timeline: out.timeline } : out, gw.caseKeys, refKey);
    }
    if (inbox && INBOX.test(path)) {
      requireFaces(principal, ['object']);
      const by = principal.id;
      if (path === '/api/subscriptions' && req.method === 'GET') return { subscriptions: inbox.subscriptions(by) };
      if (path === '/api/inbox') { need('GET'); return inbox.list(principal, (await gateway()).view(principal)); }
      need('POST');
      if (path === '/api/subscriptions') return inbox.subscribe(await readBody(req), by, (await gateway()).view(principal));
      if (path === '/api/inbox/refresh') { const gw = await gateway(); return inbox.refresh(principal, { view: gw.view(principal), aiView: gw.aiView(principal) }); }
      m = INBOX.exec(path);
      return m[1] ? inbox.unsubscribe(m[1], by) : inbox.archive(m[2], by);
    }
    if (!actions) throw new HelmError(404, 'NOT_FOUND', 'not found');
    requireFaces(principal, ['actions']);
    const by = { principal: principal.id, face: 'actions' };
    if (path === '/api/actions/catalog') { need('GET'); return describe(); }
    const view = (await gateway()).view(principal);
    if (path === '/api/actions/audit') {
      need('GET');
      /* The chain is checked whole; rows about objects this caller cannot see are left out and counted. */
      const v = actions.audit.verify(), entries = v.entries.filter(e => view.get(e.target));
      return { ok: v.ok, records: v.records, head: v.head, problems: v.problems, withheld: v.records - entries.length, entries };
    }
    if (path === '/api/actions/propose') {
      /* The preview shows the target's name, so the object face is needed as well. */
      requireFaces(principal, ['actions', 'object']); need('POST');
      return actions.propose(await readBody(req), by, view);
    }
    m = /^\/api\/actions\/(act-[0-9a-f-]{36})\/(dry-run|revoke|arm|receipt)$/.exec(path);
    if (!m) throw new HelmError(404, 'NOT_FOUND', 'not found');
    if (m[2] === 'receipt') { need('GET'); return actions.receipt(m[1], view); }
    need('POST');
    const body = await readBody(req);
    if (m[2] === 'dry-run') return actions.dryRun(m[1], body, by, view);
    return m[2] === 'revoke' ? actions.revoke(m[1], by, view) : actions.arm(m[1], by, view);
  }
  return async function handle(req, res) {
    const path = String(req.url).split('?')[0];
    if (!Object.prototype.hasOwnProperty.call(AI, path) && !path.startsWith('/api/actions/') && !PANEL.test(path) && !INBOX.test(path)) return false;
    let status = 200, body;
    try {
      const ctx = { now: now(), gw: null }, out = await route(req, path, ctx), s = ctx.gw && ctx.gw.source;
      body = { ...out, served_at: new Date(ctx.now).toISOString(), source_read_at: s ? s.source_read_at : null, ...(s ? { source: { ...s, segments: freshness(s.segments, ctx.now) } } : {}) };
    } catch (e) {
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
function tokenPrincipal(token, faces, markings = []) {
  const want = crypto.createHash('sha256').update(token).digest();
  return req => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    return m && crypto.timingSafeEqual(crypto.createHash('sha256').update(m[1]).digest(), want) ? { id: 'demo-user', faces: Object.fromEntries(faces.map(f => [f, true])), markings } : null;
  };
}

if (require.main === module) {
  const { HELM_AI_DEMO_TOKEN: token, HELM_AI_DIR: dir, HELM_AI_PORT: port = '8792', HELM_AI_FACES: faces, HELM_AI_MARKINGS: markings = '' } = process.env;
  if (!token || !dir) { console.error('set HELM_AI_DEMO_TOKEN and HELM_AI_DIR'); process.exit(2); }
  const adapter = require('./demo-adapter'), { openActions } = require('./actions'), { openInbox } = require('./inbox');
  /* The demo clock starts at the fictional data's own time and runs from there. */
  const started = Date.now(), now = () => adapter.now() + Date.now() - started, split = v => v.split(',').filter(Boolean);
  const handle = createHandler({ adapter, now, actions: openActions({ dir, now }), inbox: openInbox({ dir, now }), resolvePrincipal: tokenPrincipal(token, faces === undefined ? P.FACES : split(faces), split(markings)) });
  http.createServer(async (req, res) => { if (!await handle(req, res)) { res.writeHead(404); res.end(); } })
    .listen(Number(port), '127.0.0.1', () => console.log('helm ai-actions demo on http://127.0.0.1:' + port));
}

module.exports = { createHandler, tokenPrincipal };
