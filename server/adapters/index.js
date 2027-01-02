// Data source adapters. This is the switch point between the file-backed seed and a live fleet source.
//
// Interface (every adapter):
//   name      string, returned to the client as source.adapter
//   sources   [{ name, surfaces, async read() }], one entry per thing that can fail on its own; a surface has one source
//   read() -> {
//     complete:       true only when the whole source was read. A page, a partial result or a doubt is not complete.
//     read_at:        ISO 8601 time with zone, when the source was read. Never the time of the HTTP request.
//     origin:         string, what was read (for example "muse.db")
//     active_chats:   { total, completed, errored, running }
//     enabled_jobs:   { total, cf_ge1, cf_ge2 }
//     personal_goals: { total }
//     tracked_active: { total }
//     anomalies:      { awaiting_tap, overdue, stalled }
//   }  (only the surfaces the source lists; each may carry its own read_at)
//
// Rules for read():
//   - Throw when the source cannot be read. Never return an empty or shortened result instead: a failed reading is not a
//     disappearance. server/reconcile.js keeps the last values, marks them unread, and removes nothing.
//   - Only what is absent from a complete reading counts as removed; it is then named in diff.removed.
//   - A figure the source does not know is null. It must not be sent as 0: the app shows null as "not connected".
//
// To connect the live fleet source later: add ./fleet.js with this interface, register it below and start the server
// with HELM_API_SOURCE=fleet. server/index.js and the front end stay unchanged.
'use strict';
const ADAPTERS = {
  file: (env) => require('./file.js')({ file: env.HELM_API_FILE || undefined }),
  // fleet: (env) => require('./fleet.js')({ ... }),   <- live fleet source goes here
};

module.exports = function createAdapter(env = process.env) {
  const name = env.HELM_API_SOURCE || 'file';
  if (!Object.hasOwn(ADAPTERS, name)) throw new Error('unknown HELM_API_SOURCE "' + name + '"; available: ' + Object.keys(ADAPTERS).join(', '));
  return ADAPTERS[name](env);
};
