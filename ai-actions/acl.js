'use strict';
/* Face-level ACL, markings, and the case-line rules. */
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

/* Hard-coded, not configurable. Both case lines match by prefix ("case", "case-a", "case_b", "案件一线"), so neither
 * line's name has to be written here. Fails closed: an object that does not name its line is case-line. */
function isCaseLine(obj) {
  const norm = v => typeof v === 'string' ? v.normalize('NFKC').trim().toLowerCase() : '';
  const isCase = v => /^(case(?![a-z])|案件)/.test(v);
  const line = norm(obj && obj.line);
  return line === '' || isCase(line) || isCase(norm(obj.object_ref && obj.object_ref.type));
}
/* Built from the whitelist, field by field: nothing else of the record is read. */
function projectCase(obj) {
  return {
    ref: { type: String(obj.object_ref.type), id: String(obj.object_ref.id) },
    display_name: typeof obj.display_name === 'string' ? obj.display_name : null,
    state: P.STATES.includes(obj.state) ? obj.state : 'unknown',
    last_activity_at: typeof obj.last_activity_at === 'string' ? obj.last_activity_at : null
  };
}

/* Exit checks. They throw rather than repair: reaching one means a bug upstream.
 * Object face: a node about a case-line object is exactly the four fields, or a state_change event without summary. */
function assertCaseSafe(response, caseKeys, refKey) {
  const isRef = r => isPlain(r) && isId(r.type) && isId(r.id);
  (function walk(node) {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!isPlain(node)) return;
    for (const ref of [node.ref, node.object_ref, node.target]) if (isRef(ref) && caseKeys.has(refKey(ref))) {
      const allowed = node.kind === P.CASE_EVENT_KIND ? P.CASE_EVENT_FIELDS : P.CASE_FIELDS;
      if (Object.keys(node).some(k => !allowed.includes(k)) || Object.keys(ref).some(k => k !== 'type' && k !== 'id')) throw new HelmError(500, 'CASE_FILTER', 'case-line object carried fields outside the whitelist');
    }
    Object.values(node).forEach(walk);
  })(response);
  return response;
}
/* AI output: a case-line object may not be there at all, not even by reference. */
function assertNoCase(response, caseKeys, refKey) {
  (function walk(node) {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!isPlain(node)) return;
    if (isId(node.type) && isId(node.id) && caseKeys.has(refKey(node))) throw new HelmError(500, 'CASE_IN_AI', 'a case-line source reached an AI answer');
    Object.values(node).forEach(walk);
  })(response);
  return response;
}

module.exports = { can, requireFaces, holds, canView, isCaseLine, projectCase, assertCaseSafe, assertNoCase };
