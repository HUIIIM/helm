'use strict';
/* The object layer's model v1 as this module uses it. The object layer (ontology/model.js) decides; this is a copy,
 * because the two lines are merged separately. test/object-layer.test.js fails when the copies differ.
 * Everything below the line marked LOCAL is this module's own reading of that model. */

const TYPES = ['group', 'person', 'goal', 'tracked_item', 'deliverable', 'task', 'event'];
const STATES = {
  group: ['active', 'idle', 'blocked', 'offline', 'unknown'],
  person: ['active', 'away', 'inactive', 'unknown'],
  goal: ['proposed', 'active', 'paused', 'achieved', 'abandoned', 'unknown'],
  tracked_item: ['open', 'watching', 'blocked', 'awaiting_chairman', 'closed', 'unknown'],
  deliverable: ['draft', 'in_review', 'delivered', 'rejected', 'unknown'],
  task: ['queued', 'dispatched', 'in_progress', 'blocked', 'awaiting_chairman', 'done', 'cancelled', 'unknown'],
  event: ['recorded', 'unknown']
};
const CASE_STATES = ['active', 'paused', 'closed', 'unknown'];
const RELATIONS = ['belongs_to', 'assigned_to', 'blocks', 'references', 'produces'];
const EVENT_KINDS = ['dispatch', 'reply', 'naming', 'deployment', 'decision', 'state_change', 'communication', 'unknown'];
const THREAD_KINDS = ['annotate', 'question', 'instruct', 'approve', 'reject'];
const THREAD_STATES = ['submitted', 'received', 'dispatched', 'in_progress', 'done', 'rejected', 'conflict', 'unknown'];
const SOURCES = ['demo', 'snapshot', 'realtime', 'hub', 'unknown'];
/* The only two reasons to wait for the chairman (HELM-SUP-006 section 3). */
const CHAIRMAN_GATES = ['payment_click', 'physical_gate'];
const COUNT_KEYS = ['members', 'goals', 'tasks_open', 'tasks_blocked', 'tasks_done', 'deliverables', 'events_24h'];

/* Whitelists. A record with a field outside its list is rejected whole. */
const BASE = ['id', 'type', 'state', 'source', 'edges'], NAMED = ['display_name', 'keywords', 'last_activity_at'];
const FIELDS = {
  group: [...BASE, 'age_days', 'counts'],
  person: [...BASE, ...NAMED],
  goal: [...BASE, 'due_at', 'number', ...NAMED],
  tracked_item: [...BASE, 'gate', 'number', ...NAMED],
  deliverable: [...BASE, 'number', ...NAMED],
  task: [...BASE, 'gate', 'number', ...NAMED]
};
const EVENT_FIELDS = ['event_id', 'at', 'kind', 'object_refs', 'summary'];
const THREAD_FIELDS = ['thread_id', 'object_ref', 'author', 'kind', 'body', 'created_at', 'status', 'receipt_ref'];
/* HELM-SUP-006 section 5. */
const CASE_FIELDS = ['ref', 'display_name', 'state', 'last_activity_at'];
const KEY = '[A-Za-z0-9][A-Za-z0-9._-]{0,127}';

/* ---- LOCAL ---- */
/* Events are records here, not targets: they are cited and listed, and carry no action. */
const TARGET_TYPES = TYPES.filter(t => t !== 'event');
const WORK_TYPES = ['goal', 'tracked_item', 'deliverable', 'task'];
const ENDED = { goal: ['achieved', 'abandoned'], tracked_item: ['closed'], deliverable: ['delivered'], task: ['done', 'cancelled'] };
/* States in which an object waits for someone's decision. */
const PENDING = { goal: ['proposed'], tracked_item: ['awaiting_chairman'], deliverable: ['in_review'], task: ['awaiting_chairman'] };
const isIn = (table, o) => (table[o.type] || []).includes(o.state);

const TARGET = new RegExp('^(' + TARGET_TYPES.join('|') + '):' + KEY + '$'), CASE = new RegExp('^case:' + KEY + '$'), CASE_IN_TEXT = new RegExp('(^|[^a-z0-9])case:[a-z0-9]', 'i');
const isObjectId = v => typeof v === 'string' && TARGET.test(v);
const LINK = new RegExp('^(' + TYPES.join('|') + '):' + KEY + '$'), isLinkId = v => typeof v === 'string' && LINK.test(v);
const isCaseId = v => typeof v === 'string' && CASE.test(v);
/* Any string anywhere in the value that names a case. */
function mentionsCase(v) {
  if (typeof v === 'string') return CASE_IN_TEXT.test(v.normalize('NFKC'));
  return v !== null && typeof v === 'object' && Object.values(v).some(mentionsCase);
}
/* The groups an object belongs to or is assigned to. The object layer has no group field; only edges say so. */
const groupsOf = o => [...new Set(o.edges.filter(e => (e.rel === 'assigned_to' || e.rel === 'belongs_to') && e.to.startsWith('group:')).map(e => e.to))];
/* A group carries no name there, so its id stands for it. */
const nameOf = o => o.display_name || o.id;

const deepFreeze = o => { if (o && typeof o === 'object') { Object.freeze(o); Object.values(o).forEach(deepFreeze); } return o; };
module.exports = {
  ...deepFreeze({ TYPES, STATES, CASE_STATES, RELATIONS, EVENT_KINDS, THREAD_KINDS, THREAD_STATES, SOURCES, CHAIRMAN_GATES, COUNT_KEYS, FIELDS, EVENT_FIELDS, THREAD_FIELDS, CASE_FIELDS, KEY, TARGET_TYPES, WORK_TYPES }),
  isWork: o => WORK_TYPES.includes(o.type), isEnded: o => isIn(ENDED, o), isPending: o => isIn(PENDING, o), isObjectId, isLinkId, isCaseId, mentionsCase, groupsOf, nameOf
};
