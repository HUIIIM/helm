'use strict';
/* Citations: issued while an answer is assembled, checked against the source again before it leaves. */
const { HelmError, isPlain, refKey } = require('./util');

function createLedger(gw) {
  const list = [], ids = new Map();
  function add(body) {
    const key = JSON.stringify(body);
    if (!ids.has(key)) { ids.set(key, 'c' + (list.length + 1)); list.push({ cite_id: ids.get(key), ...body }); }
    return ids.get(key);
  }
  return {
    list,
    object: o => add({ kind: 'object', object_ref: { ...o.object_ref }, as_of: o.as_of }),
    event: e => add({ kind: 'event', object_ref: { ...e.object_ref }, event_id: e.event_id, as_of: e.at }),
    /* A count cites the segment it was counted over, so a real 0 has a source too. */
    segment: (segment, filter, scanned, hits) => add({ kind: 'segment', segment, filter, as_of: gw.source.as_of, scanned, object_refs: hits.map(o => ({ ...o.object_ref })) })
  };
}

/* Rules: every node with `cites` has at least one; every node with a non-null `value` has `cites`; every cited id
 * exists; every citation points at something in the source at exactly the time it states. */
function verifyCitations(response, gw) {
  const fail = m => { throw new HelmError(500, 'CITATION_INTEGRITY', m); };
  const known = new Map();
  for (const c of response.citations) {
    if (known.has(c.cite_id)) fail('duplicate citation id');
    known.set(c.cite_id, c);
    if (c.kind === 'segment') {
      if (c.as_of !== gw.source.as_of) fail('segment citation has the wrong time');
      if (!c.object_refs.every(r => gw.get(r)) || c.object_refs.length > c.scanned) fail('segment citation does not match the source');
    } else if (c.kind === 'event') {
      const e = gw.events.find(x => x.event_id === c.event_id);
      if (!e || e.at !== c.as_of || refKey(e.object_ref) !== refKey(c.object_ref)) fail('event citation does not match the source');
    } else if (c.kind === 'object') {
      const o = isPlain(c.object_ref) && gw.get(c.object_ref);
      if (!o || !c.as_of || o.as_of !== c.as_of) fail('object citation does not match the source');
    } else fail('unknown citation kind');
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
