/* Local search index over the object set. Pure functions.
 *
 * The index holds folded text per object and a query scans it. Substring matching needs no word segmentation, so
 * Chinese and Latin names work alike, and a set of this size (hundreds to thousands) does not need postings.
 */
'use strict';
const fold = s => s.normalize('NFKC').toLowerCase().trim();

const WEIGHT = { number: 4, name: 3, id: 2, keyword: 1 };

/* Accepts the seven object types and case lines; a case is indexed by its ref and name only. */
function buildIndex(records) {
  return records.map(o => {
    const id = o.id || o.ref;
    const name = o.display_name || o.summary;
    const fields = [['id', id]];
    if (o.number) fields.push(['number', o.number]);
    if (name) fields.push(['name', name]);
    (o.keywords || []).forEach(k => fields.push(['keyword', k]));
    return {
      ref: { id, type: o.type || 'case', label: name || o.number || id, state: o.state },
      fields: fields.map(([field, v]) => ({ field, text: fold(v) })),
    };
  });
}

/* Every whitespace-separated term must match some field. Whole-field matches rank over prefixes, prefixes over the rest. */
function search(index, query) {
  const terms = [...new Set(fold(String(query)).split(/\s+/).filter(Boolean))];
  if (!terms.length) return [];
  const hits = [];
  for (const { ref, fields } of index) {
    const matched = new Set();
    let score = 0;
    const all = terms.every(term => {
      let best = 0;
      for (const f of fields) {
        if (!f.text.includes(term)) continue;
        matched.add(f.field);
        best = Math.max(best, WEIGHT[f.field] * (f.text === term ? 4 : f.text.startsWith(term) ? 2 : 1));
      }
      score += best;
      return best > 0;
    });
    if (all) hits.push({ object: ref, matched: [...matched], score });
  }
  return hits.sort((a, b) => b.score - a.score || (a.object.id < b.object.id ? -1 : 1));
}

module.exports = { buildIndex, search };
