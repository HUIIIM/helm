'use strict';
/* Citations: issued while an answer is assembled, checked against the source again before it leaves. Each one states
 * the markings its source needs, and the answer needs all of them: it is never more visible than what it rests on. */
const { HelmError, isPlain, refKey } = require('./util');

const union = lists => [...new Set(lists.flat())].sort();

function createLedger(gw) {
  const list = [], ids = new Map();
  function add(body) {
    const key = JSON.stringify(body);
    if (!ids.has(key)) { ids.set(key, 'c' + (list.length + 1)); list.push({ cite_id: ids.get(key), ...body }); }
    return ids.get(key);
  }
  return {
    list,
    object: o => add({ kind: 'object', object_ref: { ...o.object_ref }, as_of: o.as_of, requires: gw.markingsOf(o) }),
    event: e => add({ kind: 'event', object_ref: { ...e.object_ref }, event_id: e.event_id, as_of: e.at, requires: gw.markingsOfEvent(e) }),
    /* A count cites the segment it was counted over, so a real 0 has a source too. It rests on every object it
     * looked at, not only on those it counted. */
    segment: (segment, filter, pool, hits) => add({ kind: 'segment', segment, filter, as_of: gw.source.segments[segment].source_read_at, scanned: pool.length, object_refs: hits.map(o => ({ ...o.object_ref })), requires: union(pool.map(gw.markingsOf)) }),
    /* `searched` = what was looked through for an answer that cites nothing: "not found" is a statement about it. */
    visibility: (faces, searched = []) => ({ rule: 'all_of', faces: [...faces], markings: union([...list.map(c => c.requires), ...searched.map(gw.markingsOf)]) })
  };
}

/* Rules: every node with `cites` has at least one; every node with a non-null `value` has `cites`; every cited id
 * exists; every citation points at something in the caller's view at exactly the time it states; the answer's
 * visibility covers every citation. */
function verifyCitations(response, gw) {
  const fail = m => { throw new HelmError(500, 'CITATION_INTEGRITY', m); };
  const known = new Set(), marks = response.visibility && response.visibility.markings;
  const covers = (requires, actual) => Array.isArray(requires) && actual.every(m => requires.includes(m)) && Array.isArray(marks) && requires.every(m => marks.includes(m));
  for (const c of response.citations) {
    if (known.has(c.cite_id)) fail('duplicate citation id');
    known.add(c.cite_id);
    let actual;
    if (c.kind === 'segment') {
      if (!c.as_of || !gw.source.segments[c.segment] || c.as_of !== gw.source.segments[c.segment].source_read_at) fail('segment citation has the wrong time');
      if (!c.object_refs.every(r => gw.get(r)) || c.object_refs.length > c.scanned) fail('segment citation does not match the source');
      actual = union(c.object_refs.map(r => gw.markingsOf(gw.get(r))));
    } else if (c.kind === 'event') {
      const e = gw.events.find(x => x.event_id === c.event_id);
      if (!e || e.at !== c.as_of || refKey(e.object_ref) !== refKey(c.object_ref)) fail('event citation does not match the source');
      actual = gw.markingsOfEvent(e);
    } else if (c.kind === 'object') {
      const o = isPlain(c.object_ref) && gw.get(c.object_ref);
      if (!o || !c.as_of || o.as_of !== c.as_of) fail('object citation does not match the source');
      actual = gw.markingsOf(o);
    } else fail('unknown citation kind');
    if (!covers(c.requires, actual)) fail('the answer would be more visible than its source');
  }
  (function walk(n) {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!isPlain(n)) return;
    if ('cites' in n || (n.value !== undefined && n.value !== null)) {
      if (!Array.isArray(n.cites) || !n.cites.length) fail('a statement or number has no citation');
      if (!n.cites.every(id => known.has(id))) fail('a statement cites an unknown id');
    }
    for (const [k, v] of Object.entries(n)) if (k !== 'citations') walk(v);
  })(response);
  return response;
}

module.exports = { createLedger, verifyCitations };
