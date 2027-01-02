// File-backed adapter: one source, read from a JSON file on every request (replacing the file is enough to update it).
// The default file holds one real reading of muse.db; its read_at says when that was. It does not move by itself,
// so the app shows these figures as stale once read_at is past the age limit of their class.
'use strict';
const fs = require('fs/promises');
const path = require('path');
const SEED = path.join(__dirname, '..', 'data', 'fleet-overview.seed.json');

module.exports = function fileAdapter({ file = SEED } = {}) {
  return {
    name: 'file',
    sources: [{
      name: 'fleet-file',
      surfaces: ['active_chats', 'enabled_jobs', 'personal_goals', 'tracked_active', 'anomalies'],
      // a file that parses was read to its end: the reading is complete. A missing or cut-off file throws.
      async read() { return { ...JSON.parse(await fs.readFile(file, 'utf8')), complete: true }; },
    }],
  };
};
