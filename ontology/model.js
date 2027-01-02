/* Helm object model v1: closed sets, ids and the schema of every object type. Zero dependencies, no I/O.
 *
 * This module is the source of docs/contract/ontology.v1.schema.json. After an edit run
 *   node ontology/write-schema.js
 * ontology/ontology.test.js fails when the two copies differ.
 */
'use strict';
const crypto = require('crypto');

const TYPES = ['group', 'person', 'goal', 'tracked_item', 'deliverable', 'task', 'event'];

/* Closed state sets. A value outside its set is read as `unknown`, never shown as received. */
const STATES = {
  group: ['active', 'idle', 'blocked', 'offline', 'unknown'],
  person: ['active', 'away', 'inactive', 'unknown'],
  goal: ['proposed', 'active', 'paused', 'achieved', 'abandoned', 'unknown'],
  tracked_item: ['open', 'watching', 'blocked', 'awaiting_chairman', 'closed', 'unknown'],
  deliverable: ['draft', 'in_review', 'delivered', 'rejected', 'unknown'],
  task: ['queued', 'dispatched', 'in_progress', 'blocked', 'awaiting_chairman', 'done', 'cancelled', 'unknown'],
  event: ['recorded', 'unknown'],
};
const CASE_STATES = ['active', 'paused', 'closed', 'unknown'];

/* belongs_to 隶属 · assigned_to 派工 · blocks 阻塞 · references 引用 · produces 产出.
 * An edge reads "the object that carries it <rel> <to>". Outside the set the object is rejected. */
const RELATIONS = ['belongs_to', 'assigned_to', 'blocks', 'references', 'produces'];
const EVENT_KINDS = ['dispatch', 'reply', 'naming', 'deployment', 'decision', 'state_change', 'communication', 'unknown'];

/* Communication on an object. Thread statuses follow docs/contract/envelope.v1.md §3, plus `submitted` (sent, no receipt yet). */
const THREAD_KINDS = ['annotate', 'question', 'instruct', 'approve', 'reject'];
const THREAD_STATES = ['submitted', 'received', 'dispatched', 'in_progress', 'done', 'rejected', 'conflict', 'unknown'];

/* Which communication actions each kind of object offers. A case offers none; validate.validateActions enforces it. */
const ACTIONS = Object.freeze(Object.assign(
  Object.fromEntries(TYPES.map(t => [t, Object.freeze(THREAD_KINDS.slice())])), { case: Object.freeze([]) }));

const SOURCES = ['demo', 'snapshot', 'realtime', 'hub', 'unknown'];

/* The only two reasons an object may wait for the chairman: a payment tap, or a real physical gate. */
const CHAIRMAN_GATES = ['payment_click', 'physical_gate'];
const COUNT_KEYS = ['members', 'goals', 'tasks_open', 'tasks_blocked', 'tasks_done', 'deliverables', 'events_24h'];

const KEY = '[A-Za-z0-9][A-Za-z0-9._-]{0,127}';
const ID_PATTERN = '^(' + TYPES.join('|') + '):' + KEY + '$';
const CASE_PATTERN = '^case:' + KEY + '$';
const REF_PATTERN = '^(' + TYPES.join('|') + '|case):' + KEY + '$';

/* The id comes from the type and the source's own key only. Names, states and generation numbers never enter it,
 * so the same object keeps its id across generations. A key that is not id-safe is replaced by its hash. */
function makeId(type, sourceKey) {
  if (!TYPES.includes(type)) throw new TypeError('unknown object type');
  if (typeof sourceKey !== 'string' || !sourceKey) throw new TypeError('source key must be a non-empty string');
  const key = new RegExp('^' + KEY + '$').test(sourceKey)
    ? sourceKey
    : 'h-' + crypto.createHash('sha256').update(sourceKey, 'utf8').digest('hex').slice(0, 24);
  return type + ':' + key;
}

const text = { type: 'string', minLength: 1 };
const dateTime = { type: 'string', format: 'date-time' };
const count = { type: 'integer', minimum: 0 };
const closed = (required, properties, extra) =>
  Object.assign({ type: 'object', required, additionalProperties: false, properties }, extra);

function objectSchema(type, fields, extra) {
  return closed(['id', 'type', 'state', 'source', 'edges'], Object.assign({
    id: { type: 'string', pattern: '^' + type + ':' + KEY + '$' },
    type: { const: type },
    state: { enum: STATES[type] },
    source: { enum: SOURCES },
    edges: { type: 'array', items: { $ref: '#/$defs/edge' } },
  }, fields), extra);
}
const named = { display_name: text, keywords: { type: 'array', items: text }, last_activity_at: dateTime };
const numbered = Object.assign({ number: text }, named);
const gated = {
  if: { required: ['state'], properties: { state: { const: 'awaiting_chairman' } } },
  then: { required: ['gate'] },
  else: { properties: { gate: false } },
};

/* An event that touches a case is a bare state change: no summary, and no other object beside the case,
 * because a shared event would tie the two together. `field` holds the refs; `item` wraps the pattern. */
const caseEvent = (field, item) => ({
  if: { required: [field], properties: { [field]: { contains: item({ type: 'string', pattern: '^case:' }) } } },
  then: { properties: { kind: { const: 'state_change' }, summary: false, [field]: { items: item({ pattern: CASE_PATTERN }) } } },
});

const DEFS = {
  edge: closed(['rel', 'to'], { rel: { enum: RELATIONS }, to: { type: 'string', pattern: ID_PATTERN } }),
  // Exposure rule: identity plus state, age and counts. No name, text or keyword may appear on a group.
  group: objectSchema('group', {
    age_days: count,
    counts: closed([], Object.fromEntries(COUNT_KEYS.map(k => [k, count]))),
  }),
  person: objectSchema('person', named),
  goal: objectSchema('goal', Object.assign({ due_at: dateTime }, numbered)),
  tracked_item: objectSchema('tracked_item', Object.assign({ gate: { enum: CHAIRMAN_GATES } }, numbered), gated),
  deliverable: objectSchema('deliverable', numbered),
  task: objectSchema('task', Object.assign({ gate: { enum: CHAIRMAN_GATES } }, numbered), gated),
  // Object view of an event record; see events.toObject.
  event: objectSchema('event', {
    at: dateTime, kind: { enum: EVENT_KINDS }, summary: text,
    edges: { type: 'array', items: closed(['rel', 'to'], { rel: { const: 'references' }, to: { type: 'string', pattern: REF_PATTERN } }) },
  }, caseEvent('edges', to => ({ type: 'object', required: ['to'], properties: { to } }))),
  event_record: closed(['event_id', 'at', 'kind', 'object_refs'], {
    event_id: { type: 'string', pattern: '^event:' + KEY + '$' },
    at: dateTime,
    kind: { enum: EVENT_KINDS },
    object_refs: { type: 'array', items: { type: 'string', pattern: REF_PATTERN } },
    summary: text,
  }, caseEvent('object_refs', ref => ref)),
  // One message of the thread on `object_ref`. A case cannot be the object: communication is closed on cases.
  thread_record: closed(['thread_id', 'object_ref', 'author', 'kind', 'body', 'created_at', 'status', 'receipt_ref'], {
    thread_id: { type: 'string', pattern: '^thread:' + KEY + '$' },
    object_ref: { type: 'string', pattern: ID_PATTERN },
    author: text,
    kind: { enum: THREAD_KINDS },
    body: text,
    created_at: dateTime,
    status: { enum: THREAD_STATES },
    receipt_ref: { type: ['string', 'null'], minLength: 1, description: 'null until the receiving side has issued a receipt.' },
  }),
  // Exposure rule: these four fields and nothing else, so a case carries no type, source or edges.
  case_line: closed(['ref', 'display_name', 'state'], {
    ref: { type: 'string', pattern: CASE_PATTERN },
    display_name: text,
    state: { enum: CASE_STATES },
    last_activity_at: dateTime,
  }),
};

const SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://github.com/HUIIIM/helm/docs/contract/ontology.v1.schema.json',
  title: 'Helm object set, contract v1',
  description: 'Generated from ontology/model.js by ontology/write-schema.js; do not edit by hand. Describes an object set after closed-set normalization (out-of-set states, event kinds, thread statuses and sources become "unknown"). Unknown fields are violations. Rules across records (unique ids, no case mentioned outside case_line and bare state changes) are checked by ontology/validate.js.',
  type: 'object',
  required: ['source', 'objects', 'events', 'case_line'],
  additionalProperties: false,
  properties: {
    source: { enum: SOURCES },
    generated_at: dateTime,
    objects: { type: 'array', items: { oneOf: TYPES.filter(t => t !== 'event').map(t => ({ $ref: '#/$defs/' + t })) } },
    events: { type: 'array', items: { $ref: '#/$defs/event_record' } },
    case_line: { type: 'array', items: { $ref: '#/$defs/case_line' } },
    threads: { type: 'array', items: { $ref: '#/$defs/thread_record' } },
  },
  $defs: DEFS,
};

module.exports = { TYPES, STATES, CASE_STATES, RELATIONS, EVENT_KINDS, THREAD_KINDS, THREAD_STATES, ACTIONS, SOURCES, CHAIRMAN_GATES, COUNT_KEYS, SCHEMA, makeId };
