/* Exposure validator for the object set. Pure functions, zero dependencies.
 *
 * Every check returns { ok, value, errors, warnings }. A record with one violation is rejected whole: `value` is
 * null, and no field is stripped to make it pass. Errors name the field and the rule, never the offending value,
 * so a report can be logged without repeating what it kept out.
 */
'use strict';
const { TYPES, STATES, CASE_STATES, EVENT_KINDS, THREAD_KINDS, THREAD_STATES, ACTIONS, SOURCES, SCHEMA } = require('./model');

const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const SUPPORTED = new Set(['$ref', 'type', 'const', 'enum', 'required', 'properties', 'additionalProperties', 'items', 'contains',
  'description', 'minimum', 'minLength', 'pattern', 'format', 'if', 'then', 'else']);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isRecord = v => v !== null && typeof v === 'object' && !Array.isArray(v);

function isDateTime(v) {
  const m = typeof v === 'string' && DATE_TIME.exec(v);
  return !!m && !Number.isNaN(Date.parse(v)) && +m[3] <= new Date(Date.UTC(+m[1], +m[2], 0)).getUTCDate();
}
function typeMatches(v, type) {
  if (Array.isArray(type)) return type.some(t => typeMatches(v, t));
  if (type === 'null') return v === null;
  if (type === 'object') return isRecord(v);
  if (type === 'array') return Array.isArray(v);
  if (type === 'integer') return Number.isSafeInteger(v);
  return typeof v === type;
}

/* Validates against the keywords the model uses. An unsupported keyword throws, so the model cannot outgrow it. */
function check(schema, v, at, errors) {
  const fail = (code, where) => errors.push({ code, path: where || at || '(record)' });
  if (schema === false) return fail('FIELD_NOT_ALLOWED');
  for (const k of Object.keys(schema)) if (!SUPPORTED.has(k)) throw new Error('unsupported schema keyword: ' + k);
  if (schema.$ref) return check(SCHEMA.$defs[schema.$ref.replace('#/$defs/', '')], v, at, errors);
  if (schema.type && !typeMatches(v, schema.type)) return fail('TYPE_MISMATCH');
  if (has(schema, 'const') && v !== schema.const) fail('VALUE_NOT_ALLOWED');
  if (schema.enum && !schema.enum.includes(v)) fail('VALUE_NOT_ALLOWED');
  if (typeof v === 'string') {
    if (schema.minLength && !v.trim()) fail('EMPTY');
    if (schema.pattern && !new RegExp(schema.pattern).test(v)) fail('PATTERN_MISMATCH');
    if (schema.format === 'date-time' && !isDateTime(v)) fail('NOT_A_DATE_TIME');
  }
  if (typeof v === 'number' && has(schema, 'minimum') && v < schema.minimum) fail('BELOW_MINIMUM');
  if (Array.isArray(v) && schema.items) v.forEach((x, i) => check(schema.items, x, at + '[' + i + ']', errors));
  if (Array.isArray(v) && schema.contains && !v.some(x => { const e = []; check(schema.contains, x, at, e); return !e.length; })) fail('ITEM_MISSING');
  if (isRecord(v)) {
    const sub = k => (at ? at + '.' : '') + k;
    const props = schema.properties || {};
    for (const k of schema.required || []) if (!has(v, k)) fail('FIELD_MISSING', sub(k));
    for (const k of Object.keys(v)) {
      if (has(props, k)) check(props[k], v[k], sub(k), errors);
      else if (schema.additionalProperties === false) fail('FIELD_NOT_ALLOWED', sub(k));
    }
  }
  if (schema.if) {
    const probe = [];
    check(schema.if, v, at, probe);
    const branch = probe.length ? schema.else : schema.then;
    if (branch) check(branch, v, at, errors);
  }
}

/* Closed sets that fall back to `unknown`. A missing field stays missing and is reported as such. */
function normalize(record, sets) {
  // Spread, not Object.assign: assigning an own `__proto__` key would drop it before the whitelist sees it.
  const value = { ...record }, warnings = [];
  for (const [field, set] of Object.entries(sets)) {
    if (!has(value, field) || set.includes(value[field])) continue;
    value[field] = 'unknown';
    warnings.push({ code: 'READ_AS_UNKNOWN', path: field });
  }
  return { value, warnings };
}
function run(def, record, sets) {
  if (!isRecord(record)) return { ok: false, value: null, errors: [{ code: 'TYPE_MISMATCH', path: '(record)' }], warnings: [] };
  const { value, warnings } = normalize(record, sets);
  const errors = [];
  check(SCHEMA.$defs[def], value, '', errors);
  return { ok: !errors.length, value: errors.length ? null : value, errors, warnings };
}

function validateObject(record) {
  if (isRecord(record) && !TYPES.includes(record.type)) {
    return { ok: false, value: null, errors: [{ code: 'TYPE_NOT_ALLOWED', path: 'type' }], warnings: [] };
  }
  return run(isRecord(record) ? record.type : '', record, isRecord(record) ? { state: STATES[record.type], source: SOURCES } : {});
}
const validateEvent = record => run('event_record', record, { kind: EVENT_KINDS });
/* Kind is an act (an approval is not a question), so a kind outside the set is rejected, not read as unknown. */
function validateThread(record) {
  if (isRecord(record) && typeof record.object_ref === 'string' && record.object_ref.trim().toLowerCase().startsWith('case:')) {
    return { ok: false, value: null, errors: [{ code: 'CASE_ACTION_EXCLUDED', path: 'object_ref' }], warnings: [] };
  }
  const r = run('thread_record', record, { status: THREAD_STATES });
  if (r.ok && !ACTIONS[r.value.object_ref.split(':')[0]].includes(r.value.kind)) {
    return { ok: false, value: null, errors: [{ code: 'ACTION_NOT_AVAILABLE', path: 'kind' }], warnings: [] };
  }
  return r;
}
/* Checks an action table {type: [kind]}: every type is listed, kinds stay in the closed set, a case offers nothing. */
function validateActions(table) {
  const errors = [], keys = [...TYPES, 'case'];
  if (!isRecord(table)) return { ok: false, errors: [{ code: 'TYPE_MISMATCH', path: '(record)' }] };
  for (const k of Object.keys(table)) if (!keys.includes(k)) errors.push({ code: 'TYPE_NOT_ALLOWED', path: k });
  for (const k of keys) {
    if (!has(table, k) || !Array.isArray(table[k])) errors.push({ code: 'FIELD_MISSING', path: k });
    else if (k === 'case' && table[k].length) errors.push({ code: 'CASE_ACTION_EXCLUDED', path: k });
    else if (!table[k].every(a => THREAD_KINDS.includes(a))) errors.push({ code: 'VALUE_NOT_ALLOWED', path: k });
  }
  return { ok: !errors.length, errors };
}
const validateCase = record => run('case_line', record, { state: CASE_STATES });

/* Spelling variants of an id read alike: full-width forms, letter case, invisible characters, outer blanks. */
const fold = s => s.normalize('NFKC').replace(/\p{Cf}/gu, '').toLowerCase().trim();
const isCaseRef = v => typeof v === 'string' && fold(v).startsWith('case:');
const ID_IN_TEXT = /(?<![a-z0-9._-])(case|event):[a-z0-9][a-z0-9._-]*/g;
/* Drops trailing punctuation. A loop, because /[._-]+$/ takes quadratic time on a long run inside the id. */
const bare = id => {
  let end = id.length;
  while (end && '._-'.includes(id[end - 1])) end--;
  return id.slice(0, end);
};

/* True when any string of the record names a case (listed or not) or the event of a case. */
function mentions(v, refs, caseEvents) {
  if (typeof v === 'string') {
    const s = fold(v);
    return refs.some(r => s.includes(r)) || (s.match(ID_IN_TEXT) || []).some(id => id.startsWith('case:') || caseEvents.has(bare(id)));
  }
  return v !== null && typeof v === 'object' && Object.values(v).some(x => mentions(x, refs, caseEvents));
}

/* The event of a case is case material: it offers no communication, just as the case itself. */
function availableActions(record) {
  if (!record.type || (record.type === 'event' && record.edges.some(e => isCaseRef(e.to)))) return ACTIONS.case;
  return ACTIONS[record.type];
}

/* Validates a whole set. Accepted records are served; each rejected one is listed with its section and index.
 * Rules across records: an id is used once, and nothing outside case_line mentions a case ref, except the
 * object_refs of a bare state change, which must name a case that was itself accepted. The event of a case is
 * closed in the same way: no thread, edge, event or text may name it, or the case would be one hop away. */
function validateSet(set) {
  if (!isRecord(set)) throw new TypeError('object set must be an object');
  const sections = { case_line: validateCase, objects: validateObject, events: validateEvent, threads: validateThread };
  for (const k of Object.keys(set)) {
    if (!has(SCHEMA.properties, k)) throw new TypeError('object set has a section outside the contract: ' + k);
  }
  if (!SOURCES.includes(set.source)) throw new TypeError('object set source is missing or outside the closed set');
  if (has(set, 'generated_at') && !isDateTime(set.generated_at)) throw new TypeError('generated_at is not a date-time');
  const out = { source: set.source, generated_at: set.generated_at || null, objects: [], events: [], case_line: [], threads: [], rejected: [], warnings: [] };
  // Refs are collected before validation: a rejected case must not surface through another record either.
  const caseRefs = (Array.isArray(set.case_line) ? set.case_line : [])
    .map(c => isRecord(c) && c.ref).filter(r => typeof r === 'string').map(fold).filter(Boolean);
  const caseEvents = new Set((Array.isArray(set.events) ? set.events : [])
    .filter(e => isRecord(e) && typeof e.event_id === 'string' && Array.isArray(e.object_refs) && e.object_refs.some(isCaseRef))
    .map(e => bare(fold(e.event_id))));
  const seen = new Set();
  for (const [section, validate] of Object.entries(sections)) {
    if (section === 'threads' && !has(set, section)) continue;
    if (!Array.isArray(set[section])) throw new TypeError(section + ' must be an array');
    set[section].forEach((record, index) => {
      const r = validate(record);
      const errors = r.errors.slice();
      if (r.ok) {
        const id = r.value.id || r.value.event_id || r.value.thread_id || r.value.ref;
        if (section === 'objects' && r.value.type === 'event') errors.push({ code: 'EVENT_OUTSIDE_EVENTS', path: 'type' });
        // An event may carry its own id, and the schema has already held its case refs to a bare state change.
        const open = section === 'events' ? { ...r.value, event_id: '', object_refs: r.value.object_refs.filter(ref => !isCaseRef(ref)) } : r.value;
        const strayRef = section === 'events' && r.value.object_refs.some(ref => ref.startsWith('case:') && !seen.has(ref));
        if (section === 'threads' && caseEvents.has(bare(fold(r.value.object_ref)))) errors.push({ code: 'CASE_ACTION_EXCLUDED', path: 'object_ref' });
        else if (section !== 'case_line' && (strayRef || mentions(open, caseRefs, caseEvents))) errors.push({ code: 'CASE_REFERENCE', path: '(record)' });
        if (seen.has(id)) errors.push({ code: 'ID_DUPLICATE', path: 'id' });
        if (!errors.length) seen.add(id);
      }
      if (errors.length) return out.rejected.push({ section, index, errors });
      out[section].push(r.value);
      r.warnings.forEach(w => out.warnings.push(Object.assign({ section, index }, w)));
    });
  }
  return out;
}

/* The chairman segment. validateObject already guarantees that each member carries one of the two gates. */
const awaitingChairman = objects => objects.filter(o => o.state === 'awaiting_chairman');

module.exports = { validateObject, validateEvent, validateCase, validateThread, validateActions, validateSet, availableActions, awaitingChairman, isDateTime };
