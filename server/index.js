// Helm live data service (skeleton). Node >= 18, standard library only, read only.
//   GET /health              {"ok":true}
//   GET /api/fleet/overview  fleet counts, read through a data source adapter (see adapters/index.js)
// Run: node server/index.js     Settings: see server/README.md
'use strict';
const http = require('http');
const createAdapter = require('./adapters/index.js');
const createReconciler = require('./reconcile.js');

function createHandler({ adapter, origins = [], now = Date.now, log = console.error, timeoutMs }) {
  const fleet = createReconciler({ adapter, now, log, timeoutMs });
  const routes = {
    '/health': async () => ({ ok: true }),
    '/api/fleet/overview': () => fleet.overview(),
  };
  return async function handler(req, res) {
    const send = (status, body, extra) => {
      const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', Vary: 'Origin', ...extra };
      if (origins.includes(req.headers.origin)) headers['Access-Control-Allow-Origin'] = req.headers.origin;
      res.writeHead(status, headers);
      res.end(JSON.stringify(body));
    };
    const path = req.url.split('?')[0];
    if (!Object.hasOwn(routes, path)) return send(404, { ok: false, error: 'not_found' });
    if (req.method !== 'GET') return send(405, { ok: false, error: 'method_not_allowed' }, { Allow: 'GET' });
    try { return send(200, await routes[path]()); }
    // the cause stays in the server log; the client learns only that the source is unavailable
    catch (e) { log(path + ': ' + e.message); return send(503, { ok: false, error: 'source_unavailable' }); }
  };
}

module.exports = { createHandler };

if (require.main === module) {
  const host = process.env.HELM_API_HOST || '127.0.0.1';
  const port = Number(process.env.HELM_API_PORT || 8792);
  const origins = (process.env.HELM_API_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const server = http.createServer(createHandler({ adapter: createAdapter(), origins }));
  server.listen(port, host, () => console.log('helm live data service on http://' + host + ':' + server.address().port));
}
