/* Read-only object endpoints, independent of any server.
 *
 *   GET /api/objects?type=      list; type is one of the seven object types or `case`
 *   GET /api/objects/:id        one object, its jump list, its thread (without bodies) and its communication actions
 *   GET /api/events             timeline; ?object= ?from= ?to= ?limit=
 *   GET /api/search?q=          ranked object references; ?limit=
 *
 * Two ways to mount:
 *   createRoutes({ adapter })   [{ method, path, handler }], handler({ params, query }) -> Promise<{ status, body }>
 *                               `query` is a URLSearchParams; params are already decoded.
 *   createHandler({ adapter })  (req, res) -> Promise<boolean> for node:http; false means "not one of these paths".
 *
 * Authentication, CORS and rate limits belong to the host server; mount these routes behind them.
 */
'use strict';
const { TYPES } = require('./model');
const { validateSet, availableActions } = require('./validate');
const events = require('./events');
const { buildIndex, search } = require('./search');

const LIST_TYPES = [...TYPES, 'case'];
const href = id => '/api/objects/' + encodeURIComponent(id);
const reply = (status, body) => ({ status, body });
const bad = message => reply(400, { ok: false, error: 'bad_request', message });

/* One validated view per request; nothing that failed validation is reachable from it. */
async function open(adapter) {
  const set = validateSet(await adapter.load());
  set.events = events.withThreads(set.events, set.threads);
  const objects = [...set.objects, ...set.events.map(e => events.toObject(e, set.source))];
  return {
    set, objects,
    byId: new Map([...objects.map(o => [o.id, o]), ...set.case_line.map(c => [c.ref, c])]),
    // `rejected` is a count only: details would repeat what validation kept out.
    meta: { ok: true, source: set.source, generated_at: set.generated_at, rejected: set.rejected.length },
  };
}

function jumpList(view, id) {
  const link = (direction, rel, other) => {
    const o = view.byId.get(other);
    return o
      ? { direction, rel, id: other, type: o.type, label: o.display_name || o.summary || o.number || other, state: o.state, resolved: true, href: href(other) }
      : { direction, rel, id: other, resolved: false };
  };
  const out = (view.byId.get(id).edges || []).map(e => link('out', e.rel, e.to));
  const into = view.objects.flatMap(o => o.edges.filter(e => e.to === id).map(e => link('in', e.rel, o.id)));
  return [...out, ...into];
}

/* The thread on one object, oldest first. The body is never served here (envelope.v1 §4). */
const threadOf = (view, id) => view.set.threads.filter(t => t.object_ref === id)
  .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
  .map(({ body, ...rest }) => rest);

function readLimit(query, fallback) {
  const raw = query.get('limit');
  if (raw === null) return fallback;
  return /^[1-9]\d{0,2}$/.test(raw) && +raw <= 500 ? +raw : null;
}

function createRoutes({ adapter, onError = () => {} }) {
  const route = (path, handler) => ({
    method: 'GET', path,
    async handler({ params = {}, query = new URLSearchParams() } = {}) {
      let view;
      try { view = await open(adapter); }
      catch (e) { onError(e); return reply(503, { ok: false, error: 'source_unavailable' }); }
      return handler(view, query, params);
    },
  });
  return [
    route('/api/objects', (view, query) => {
      const type = query.get('type');
      if (type !== null && !LIST_TYPES.includes(type)) return bad('type must be one of: ' + LIST_TYPES.join(', '));
      // Cases have no type field, so they are listed only when asked for and never mixed into the typed list.
      const items = type === 'case' ? view.set.case_line : view.objects.filter(o => type === null || o.type === type);
      return reply(200, Object.assign({}, view.meta, { type, total: items.length, items }));
    }),
    route('/api/objects/:id', (view, query, { id }) => {
      if (!view.byId.has(id)) return reply(404, { ok: false, error: 'not_found' });
      return reply(200, Object.assign({}, view.meta, {
        object: view.byId.get(id), links: jumpList(view, id), thread: threadOf(view, id), actions: availableActions(view.byId.get(id)),
      }));
    }),
    route('/api/events', (view, query) => {
      const limit = readLimit(query, 100);
      if (!limit) return bad('limit must be an integer from 1 to 500');
      let found = view.set.events;
      try { found = events.byPeriod(found, { from: query.get('from'), to: query.get('to') }); }
      catch (e) { if (e instanceof RangeError) return bad(e.message); throw e; }
      if (query.has('object')) found = events.byObject(found, query.get('object'));
      const items = events.timeline(found).slice(0, limit);
      return reply(200, Object.assign({}, view.meta, { total: found.length, items }));
    }),
    route('/api/search', (view, query) => {
      const q = (query.get('q') || '').trim();
      const limit = readLimit(query, 20);
      if (!q) return bad('q is required');
      if (!limit) return bad('limit must be an integer from 1 to 500');
      const found = search(buildIndex([...view.objects, ...view.set.case_line]), q);
      const items = found.slice(0, limit).map(h => Object.assign({}, h, { href: href(h.object.id) }));
      return reply(200, Object.assign({}, view.meta, { q, total: found.length, items }));
    }),
  ];
}

function createHandler(options) {
  const [list, detail, stream, find] = createRoutes(options);
  const exact = { '/api/objects': list, '/api/events': stream, '/api/search': find };
  const onError = options.onError || (() => {});
  return async function handle(req, res) {
    const cut = req.url.indexOf('?');
    const pathname = cut < 0 ? req.url : req.url.slice(0, cut);
    const query = new URLSearchParams(cut < 0 ? '' : req.url.slice(cut + 1));
    const m = /^\/api\/objects\/([^/]+)$/.exec(pathname);
    const target = m ? detail : Object.prototype.hasOwnProperty.call(exact, pathname) ? exact[pathname] : null;
    if (!target) return false;
    let result;
    const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
    if (req.method !== 'GET') {
      headers.Allow = 'GET';
      result = reply(405, { ok: false, error: 'method_not_allowed' });
    } else {
      try {
        let id;
        try { id = m ? decodeURIComponent(m[1]) : undefined; } catch (e) { result = bad('malformed id'); }
        if (!result) result = await target.handler({ params: { id }, query });
      } catch (e) { onError(e); result = reply(500, { ok: false, error: 'internal' }); }
    }
    res.writeHead(result.status, headers);
    res.end(JSON.stringify(result.body));
    return true;
  };
}

module.exports = { createRoutes, createHandler };
