/* File-backed DEMO adapter: fictional data for self-tests only.
 *
 * Adapter interface used by ontology/routes.js:
 *   load() -> Promise<set>   the raw object set {source, generated_at?, objects[], events[], case_line[], threads[]?}.
 * The routes validate what load() returns; an adapter does not need to, and its output is never trusted.
 *
 * This adapter refuses a file that is not marked `demo` throughout, so it cannot become a path for real data.
 */
'use strict';
const fs = require('fs');
const path = require('path');

const DEMO_FILE = path.join(__dirname, 'fixtures', 'demo-objects.json');

function createDemoAdapter(file = DEMO_FILE) {
  return {
    name: 'demo-file',
    async load() {
      const set = JSON.parse(await fs.promises.readFile(file, 'utf8'));
      if (set.source !== 'demo' || !set.objects.every(o => o.source === 'demo')) {
        throw new Error('demo adapter: every record must carry source "demo"');
      }
      return set;
    },
  };
}

module.exports = { createDemoAdapter, DEMO_FILE };
