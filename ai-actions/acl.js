'use strict';
/* Face-level ACL, markings, and the rules for case lines. */
const P = require('./policy');
const M = require('./object-model');
const { HelmError, isPlain, isId } = require('./util');

const CASE_EVENT_FIELDS = M.EVENT_FIELDS.filter(k => k !== 'summary');

/* Bits are independent: none implies another, anything but a literal true is a no, an unknown face is an error. */
function can(principal, face) {
  if (!P.FACES.includes(face)) throw new Error('unknown face: ' + face);
  return !!(principal && isId(principal.id) && isPlain(principal.faces)
    && Object.prototype.hasOwnProperty.call(principal.faces, face) && principal.faces[face] === true);
}
/* All of the faces are needed: the AI face never lends access to a face the caller does not hold. */
function requireFaces(principal, faces) {
  if (!principal || !isId(principal.id)) throw new HelmError(401, 'UNAUTHENTICATED', 'no principal');
  const missing = faces.filter(f => !can(principal, f));
  if (missing.length) throw new HelmError(403, 'FACE_DENIED', 'missing face grant: ' + missing.join(', '));
}

/* A marking on a source is needed to see it; several markings are all needed. */
function holds(principal, markings) {
  const have = principal && Array.isArray(principal.markings) ? principal.markings : [];
  return markings.every(m => have.includes(m));
}
/* May this principal see an answer that carries this derived visibility? For handing an existing answer to anyone
 * other than the caller it was made for. */
function canView(principal, visibility) {
  return isPlain(visibility) && Array.isArray(visibility.faces) && visibility.faces.length > 0 && Array.isArray(visibility.markings)
    && visibility.faces.every(f => can(principal, f)) && holds(principal, visibility.markings);
}

/* Built from the whitelist, field by field. A case is known by its section and its `case:` ref, nothing else. */
function projectCase(c) {
  return { ref: c.ref, display_name: c.display_name, state: M.CASE_STATES.includes(c.state) ? c.state : 'unknown', ...(c.last_activity_at === undefined ? {} : { last_activity_at: c.last_activity_at }) };
}

/* Exit checks. They throw rather than repair: reaching one means a bug upstream.
 * Object face: a case may be named only by its four-field record, or by a bare state change. */
function assertCaseSafe(response) {
  const fail = () => { throw new HelmError(500, 'CASE_FILTER', 'a case carried fields outside the whitelist'); };
  const only = (n, allowed) => Object.keys(n).every(k => allowed.includes(k));
  (function walk(n) {
    if (typeof n === 'string') { if (M.mentionsCase(n)) fail(); return; }
    if (Array.isArray(n)) return n.forEach(walk);
    if (!isPlain(n)) return;
    if (M.isCaseId(n.ref)) { if (!only(n, M.CASE_FIELDS)) fail(); return; }
    if (Array.isArray(n.object_refs) && n.object_refs.some(r => M.mentionsCase(r))) { if (!only(n, CASE_EVENT_FIELDS) || n.kind !== P.CASE_EVENT_KIND || !n.object_refs.every(M.isCaseId)) fail(); return; }
    Object.values(n).forEach(walk);
  })(response);
  return response;
}
/* AI output: a case may not be there at all, not even by reference. The caller's own question is repeated as asked. */
function assertNoCase({ question: _q, ...response }, view) {
  if (view.namesCase(response)) throw new HelmError(500, 'CASE_IN_AI', 'a case reached an AI answer');
}

module.exports = { can, requireFaces, holds, canView, projectCase, assertCaseSafe, assertNoCase };
