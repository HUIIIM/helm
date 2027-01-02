'use strict';
/* Face-level ACL and the case-line four-field filter. */
const P = require('./policy');
const { HelmError, isPlain, isId } = require('./util');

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

/* Fails closed: an object that does not name its line is handled as case-line. */
function isCaseLine(obj) {
  const norm = v => typeof v === 'string' ? v.trim().toLowerCase() : '';
  const line = norm(obj && obj.line);
  return line === '' || line === P.CASE_LINE || norm(obj.object_ref && obj.object_ref.type) === P.CASE_LINE;
}
function projectCase(obj) {
  return {
    object_ref: { type: String(obj.object_ref.type), id: String(obj.object_ref.id) },
    line: P.CASE_LINE,
    state: P.STATES.includes(obj.state) ? obj.state : 'unknown',
    as_of: typeof obj.as_of === 'string' ? obj.as_of : null
  };
}

/* Last check before a response leaves: any node that describes a case-line object must be exactly the projection.
 * Citations name a case object by ref and time only. Throws rather than repairs: reaching it means a bug upstream. */
const CASE_CITE_FIELDS = ['cite_id', 'kind', 'object_ref', 'as_of'];
function assertCaseSafe(response, caseKeys, refKey) {
  (function walk(node) {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!isPlain(node)) return;
    const ref = isPlain(node.object_ref) ? node.object_ref : null;
    if (node.line === P.CASE_LINE || (ref && caseKeys.has(refKey(ref)))) {
      const allowed = node.cite_id ? CASE_CITE_FIELDS : P.CASE_FIELDS;
      const extra = Object.keys(node).filter(k => !allowed.includes(k));
      if (extra.length || (ref && Object.keys(ref).some(k => k !== 'type' && k !== 'id'))) throw new HelmError(500, 'CASE_FILTER', 'case-line object carried fields outside the whitelist');
    }
    Object.values(node).forEach(walk);
  })(response);
  return response;
}

module.exports = { can, requireFaces, isCaseLine, projectCase, assertCaseSafe };
