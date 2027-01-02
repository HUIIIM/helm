// Local self-test server for the object endpoints over DEMO data. Loopback only, no authentication; not for deployment.
// Run: node ontology/demo-server.js [port]   (default 8793; 0 picks a free port)
'use strict';
const http = require('http');
const { createHandler } = require('./routes');
const { createDemoAdapter } = require('./demo-adapter');

const handle = createHandler({ adapter: createDemoAdapter(), onError: e => console.error(e.message) });
const server = http.createServer(async (req, res) => {
  if (await handle(req, res)) return;
  res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end('{"ok":false,"error":"not_found"}');
});
server.listen(process.argv[2] === undefined ? 8793 : Number(process.argv[2]), '127.0.0.1', () =>
  console.log('DEMO object endpoints on http://127.0.0.1:' + server.address().port));
