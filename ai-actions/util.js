'use strict';
const crypto = require('crypto');

class HelmError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

/* Same canonical form as hub/envelope-intake.js: sorted keys, no whitespace. */
function canonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v === undefined ? null : v);
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
}
function sha256(text) { return 'sha256:' + crypto.createHash('sha256').update(text, 'utf8').digest('hex'); }

/* Milliseconds, or null. An ISO time without a zone is refused: its age would depend on the host. So is a day that
 * does not exist, which Date.parse would move into the next month. */
function parseTime(s) {
  const m = typeof s === 'string' && /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.exec(s);
  if (!m || +m[3] > new Date(Date.UTC(+m[1], +m[2], 0)).getUTCDate()) return null;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t;
}
function isPlain(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
function isId(v, max = 128) { return typeof v === 'string' && v.trim() !== '' && v.length <= max; }
function round1(n) { return Math.round(n * 10) / 10; }
/* Closed input: an unknown field is refused, never ignored, so no switch can be smuggled in unseen. */
function onlyKeys(obj, allowed, where) {
  if (!isPlain(obj)) throw new HelmError(400, 'BAD_INPUT', where + ' must be an object');
  for (const k of Object.keys(obj)) if (!allowed.includes(k)) throw new HelmError(400, 'UNKNOWN_FIELD', where + ' does not accept field "' + k + '"');
}
function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); Object.values(o).forEach(deepFreeze); }
  return o;
}

module.exports = { HelmError, canonical, sha256, parseTime, isPlain, isId, round1, onlyKeys, deepFreeze };
